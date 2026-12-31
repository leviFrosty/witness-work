import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accountProofs, accounts, accountSessions } from '../accounts/schema'
import { bytesToBase64Url } from '../crypto'
import { makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import {
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  continuityDb,
  createDraftCohort,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  putContinuityProbe,
  recordConfirmedIncident,
  recordRemediation,
  stageMigrationStart,
  sweepTimedOutAttempts,
  type ContinuityEnv,
} from './index'
import {
  CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_BYTES,
  CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_ROWS,
  CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_COLUMNS,
  CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_PARAMS,
  CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES,
  CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_PHASE1_PARAMS,
  createRecoveryClaimSnapshotGuard,
  type RecoveryClaimSnapshotHandle,
} from './recoveryClaimSnapshot'
import {
  buildRecoveryGapBatchStatements,
  validateRecoveryGapBatchResult,
} from './recoveryGap'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityIncidents,
  continuityObservations,
  continuityRecoveryEvidence,
  continuityRemediations,
  continuityRolloutState,
} from './schema'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const V2 = CONTINUITY_MIGRATION_VERSION
const UTF8_ENCODER = new TextEncoder()

const utf8Bytes = (value: string): number =>
  UTF8_ENCODER.encode(value).byteLength

const syntheticId = (prefixByte: number, seed: number): string => {
  const bytes = new Uint8Array(16)
  bytes[0] = prefixByte
  bytes[1] = (seed >> 8) & 0xff
  bytes[2] = seed & 0xff
  bytes.fill(0x52, 3)
  return bytesToBase64Url(bytes)
}

const syntheticPubKey = (seed: number): string => {
  const bytes = new Uint8Array(32)
  bytes[0] = (seed >> 8) & 0xff
  bytes[1] = seed & 0xff
  bytes.fill(0x6b, 2)
  return bytesToBase64Url(bytes)
}

const syntheticCiphertext = (length: number, seed = 1): Uint8Array => {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 37 + i * 19 + 0x21) & 0xff
  }
  return bytes
}

const seedAccountWithProof = (
  d1: MemoryD1,
  params: {
    accountId: string
    seed: number
    keyEpoch?: number
    proofGeneration?: number
  }
) => {
  const keyEpoch = params.keyEpoch ?? 1
  d1.db
    .prepare(
      `INSERT INTO accounts (id, account_pub, status, created_at, key_epoch, created_via)
       VALUES (?, ?, 'active', ?, ?, 'app')`
    )
    .run(params.accountId, syntheticPubKey(params.seed), BASE_TIME, keyEpoch)

  d1.db.exec('DROP TRIGGER IF EXISTS account_proof_commit_window')
  d1.db
    .prepare(
      `INSERT INTO account_proofs (account_id, minimum_version, public_key, generation, key_epoch, committed_at)
       VALUES (?, 2, ?, ?, ?, ?)`
    )
    .run(
      params.accountId,
      syntheticPubKey(params.seed + 10_000),
      params.proofGeneration ?? 1,
      keyEpoch,
      BASE_TIME
    )
}

const seedSession = (
  d1: MemoryD1,
  params: {
    accountId: string
    sessionId: string
    seed: number
    platform?: 'ios' | 'android' | 'web' | 'dev'
    keyEpoch?: number
    revokedAt?: number | null
    expiresAt?: number
  }
) => {
  const platform = params.platform ?? 'ios'
  const keyEpoch = params.keyEpoch ?? 1
  const expiresAt = params.expiresAt ?? BASE_TIME + 90 * 24 * 60 * 60 * 1000
  d1.db
    .prepare(
      `INSERT INTO account_sessions
        (id, account_id, platform, refresh_hash, created_at, expires_at, revoked_at, ended_reason, method, key_epoch, proof_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'attestation', ?, 2)`
    )
    .run(
      params.sessionId,
      params.accountId,
      platform,
      syntheticPubKey(params.seed + 50_000),
      BASE_TIME,
      expiresAt,
      params.revokedAt ?? null,
      keyEpoch
    )
}

const setupActiveCohort = async (
  d1: MemoryD1 & D1Database,
  accountIds: string[],
  cohortId = 'stage-1',
  now = BASE_TIME
) => {
  const db = continuityDb(d1)
  const pop = await freezeMigrationPopulation(db, {
    eligibleWithDataPopulation: 50,
    eligibleNoDataPopulation: 10,
    confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
    now,
  })
  if (!pop.ok) throw new Error(`freeze population failed: ${pop.code}`)

  const created = await createDraftCohort(db, {
    cohortId,
    plannedMemberCount: Math.max(10, accountIds.length),
    now,
  })
  if (!created.ok) throw new Error(`create cohort failed: ${created.code}`)

  const added = await addDraftCohortMembers(db, {
    cohortId,
    members: accountIds.map((accountId) => ({
      accountId,
      priorData: true,
      isCanary: true,
      platform: 'ios',
      appBuild: '1.61.0+1',
    })),
    now,
  })
  if (!added.ok) throw new Error(`add members failed: ${added.code}`)

  const frozen = await freezeCohort(db, { cohortId, now })
  if (!frozen.ok) throw new Error(`freeze cohort failed: ${frozen.code}`)

  const expanded = await expandRolloutToCohort(db, {
    cohortId,
    expectedStateVersion: 1,
    confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
    now,
  })
  if (!expanded.ok) throw new Error(`expand failed: ${expanded.code}`)
}

const readEvidence = (d1: MemoryD1, attemptId: string) =>
  d1.db
    .prepare(
      'SELECT attempt_id, probe_created, verification_started FROM continuity_recovery_evidence WHERE attempt_id = ?'
    )
    .get(attemptId) as
    | {
        attempt_id: string
        probe_created: number
        verification_started: number
      }
    | undefined

const countAllEvidence = (d1: MemoryD1): number =>
  (
    d1.db
      .prepare('SELECT COUNT(*) AS cnt FROM continuity_recovery_evidence')
      .get() as { cnt: number }
  ).cnt

/**
 * Simulates a future caller's conditional `0 -> 1` claim in Phase 2 tests.
 * `recoveryClaimSnapshot.ts` intentionally never implements the claim itself.
 */
const simulatedConditionalClaim = (
  db: ReturnType<typeof continuityDb>,
  destAttemptId: string
) =>
  db
    .update(continuityRecoveryEvidence)
    .set({ verificationStarted: 1 })
    .where(
      and(
        eq(continuityRecoveryEvidence.attemptId, destAttemptId),
        eq(continuityRecoveryEvidence.verificationStarted, 0)
      )
    )
    .returning({ attemptId: continuityRecoveryEvidence.attemptId })

const setupRecoveryFixture = async (
  d1: MemoryD1 & D1Database,
  options?: { skippedCount?: number }
) => {
  const skippedCount = options?.skippedCount ?? 0
  const accountId = syntheticId(0x11, 1)
  const sessionId = syntheticId(0x22, 1)
  seedAccountWithProof(d1, { accountId, seed: 1, keyEpoch: 1 })
  seedSession(d1, { accountId, sessionId, seed: 1, keyEpoch: 1 })
  await setupActiveCohort(d1, [accountId])

  const db = continuityDb(d1)
  const env: ContinuityEnv = { ACCOUNTS_DB: d1 }
  let now = BASE_TIME + 1_000

  const source = await stageMigrationStart(env, {
    migrationVersion: V2,
    accountId,
    idempotencyKey: 'snap-src-1',
    deviceMode: 'returning_device',
    targetKeyEpoch: 1,
    platform: 'ios',
    appBuild: '1.61.0+1',
    now,
  })
  if (!source.ok) throw new Error(`stage start failed: ${source.code}`)

  now = source.deadlineAt + 1_000
  const sweptSource = await sweepTimedOutAttempts(env, { now })
  if (!sweptSource.ok) throw new Error(`sweep failed: ${sweptSource.code}`)

  const skippedAttemptIds: string[] = []
  for (let i = 0; i < skippedCount; i++) {
    const skipped = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId,
      idempotencyKey: `snap-skip-${i + 1}`,
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      platform: 'ios',
      appBuild: '1.61.0+1',
      now,
    })
    if (!skipped.ok) throw new Error(`skipped recovery failed: ${skipped.code}`)
    skippedAttemptIds.push(skipped.attemptId)
    now = skipped.deadlineAt + 1_000
    const sweptSkipped = await sweepTimedOutAttempts(env, { now })
    if (!sweptSkipped.ok) throw new Error(`sweep failed: ${sweptSkipped.code}`)
  }

  const dest = await beginRecoveryVerificationAttempt(env, {
    migrationVersion: V2,
    accountId,
    idempotencyKey: 'snap-dest-1',
    deviceMode: 'returning_device',
    targetKeyEpoch: 1,
    platform: 'ios',
    appBuild: '1.61.0+1',
    now,
  })
  if (!dest.ok) throw new Error(`dest recovery failed: ${dest.code}`)

  return {
    db,
    env,
    accountId,
    sessionId,
    source,
    dest,
    skippedAttemptIds,
    now,
  }
}

describe('recoveryClaimSnapshot', () => {
  let d1: MemoryD1 & D1Database

  beforeEach(() => {
    d1 = makeMemoryD1()
  })

  it('allows unchanged snapshots with zero guard writes and lets a subsequent claim succeed', async () => {
    const { db, accountId, sessionId, dest } = await setupRecoveryFixture(d1)

    const sessionQuery = db
      .select({
        id: accountSessions.id,
        keyEpoch: accountSessions.keyEpoch,
        revokedAt: accountSessions.revokedAt,
        endedReason: accountSessions.endedReason,
        expiresAt: accountSessions.expiresAt,
      })
      .from(accountSessions)
      .where(
        and(
          eq(accountSessions.id, sessionId),
          eq(accountSessions.accountId, accountId)
        )
      )

    const prepared = createRecoveryClaimSnapshotGuard(db, sessionQuery)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const [sessionRows, snapshotRows] = await db.batch([
      sessionQuery,
      prepared.guard.snapshotStatement,
    ])
    expect(sessionRows).toHaveLength(1)

    const captured = prepared.guard.readSnapshot(snapshotRows)
    expect(captured.ok).toBe(true)
    if (!captured.ok) return

    const guardStmt = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    expect(guardStmt.ok).toBe(true)
    if (!guardStmt.ok) return

    const [guardResult, claimRows] = await db.batch([
      guardStmt.statement,
      simulatedConditionalClaim(db, dest.attemptId),
    ])

    expect((guardResult as { meta?: { changes?: number } }).meta?.changes).toBe(
      0
    )
    expect(claimRows).toEqual([{ attemptId: dest.attemptId }])
    expect(readEvidence(d1, dest.attemptId)).toEqual({
      attempt_id: dest.attemptId,
      probe_created: 0,
      verification_started: 1,
    })
  })

  it('supports early and late guards and rolls back ALL prior Phase 2 writes when snapshot drifts', async () => {
    const { db, accountId, sessionId, dest } = await setupRecoveryFixture(d1)

    const sessionQuery = db
      .select({
        id: accountSessions.id,
        revokedAt: accountSessions.revokedAt,
        endedReason: accountSessions.endedReason,
        keyEpoch: accountSessions.keyEpoch,
      })
      .from(accountSessions)
      .where(eq(accountSessions.id, sessionId))

    const prepared = createRecoveryClaimSnapshotGuard(db, sessionQuery)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const [, snapshotRows] = await db.batch([
      sessionQuery,
      prepared.guard.snapshotStatement,
    ])
    const captured = prepared.guard.readSnapshot(snapshotRows)
    expect(captured.ok).toBe(true)
    if (!captured.ok) return

    const earlyGuard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    const lateGuard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    expect(earlyGuard.ok && lateGuard.ok).toBe(true)
    if (!earlyGuard.ok || !lateGuard.ok) return

    // Mutate session between Phase 1 and Phase 2 (session revoked).
    d1.db
      .prepare(
        `UPDATE account_sessions SET revoked_at = ?, ended_reason = 'revoked' WHERE id = ?`
      )
      .run(BASE_TIME + 50_000, sessionId)

    // 1. Early guard aborts before prior write & claim.
    await expect(
      db.batch([
        earlyGuard.statement,
        db.insert(continuityObservations).values({
          scopeKey: `attempt:${dest.attemptId}`,
          observationKind: 'fresh_v2_login',
          dedupKey: 'early-guard-prior-write',
          outcome: 'passed',
          createdAt: new Date(BASE_TIME + 60_000),
        }),
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)

    expect(
      d1.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM continuity_observations WHERE dedup_key = 'early-guard-prior-write'`
        )
        .get()
    ).toEqual({ cnt: 0 })
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(0)

    // 2. Late guard placed AFTER prior writes rolls back ALL prior writes and prevents claim.
    await expect(
      db.batch([
        db.insert(continuityObservations).values({
          scopeKey: `attempt:${dest.attemptId}`,
          observationKind: 'fresh_v2_login',
          dedupKey: 'late-guard-prior-write',
          outcome: 'passed',
          createdAt: new Date(BASE_TIME + 60_000),
        }),
        db
          .update(accounts)
          .set({ keyEpoch: 9 })
          .where(eq(accounts.id, accountId)),
        lateGuard.statement,
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)

    expect(
      d1.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM continuity_observations WHERE dedup_key = 'late-guard-prior-write'`
        )
        .get()
    ).toEqual({ cnt: 0 })
    expect(
      d1.db
        .prepare('SELECT key_epoch FROM accounts WHERE id = ?')
        .get(accountId)
    ).toEqual({ key_epoch: 1 })
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(0)
  })

  it('late guard rolls back even when drift is caused by an earlier write in the SAME Phase 2 batch', async () => {
    const { db, accountId, dest } = await setupRecoveryFixture(d1)

    const accountQuery = db
      .select({ id: accounts.id, keyEpoch: accounts.keyEpoch })
      .from(accounts)
      .where(eq(accounts.id, accountId))

    const prepared = createRecoveryClaimSnapshotGuard(db, accountQuery)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const [, snapshotRows] = await db.batch([
      accountQuery,
      prepared.guard.snapshotStatement,
    ])
    const captured = prepared.guard.readSnapshot(snapshotRows)
    expect(captured.ok).toBe(true)
    if (!captured.ok) return

    const earlyGuard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    const lateGuard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    expect(earlyGuard.ok && lateGuard.ok).toBe(true)
    if (!earlyGuard.ok || !lateGuard.ok) return

    await expect(
      db.batch([
        earlyGuard.statement,
        db
          .update(accounts)
          .set({ keyEpoch: 2 })
          .where(eq(accounts.id, accountId)),
        lateGuard.statement,
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)

    expect(
      d1.db
        .prepare('SELECT key_epoch FROM accounts WHERE id = ?')
        .get(accountId)
    ).toEqual({ key_epoch: 1 })
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(0)
  })

  it('distinguishes NULL vs missing rows, empty string, string "null", zero, and embedded NUL bytes', async () => {
    const { db, dest } = await setupRecoveryFixture(d1)
    d1.db.exec(`CREATE TABLE snap_edge (id INTEGER PRIMARY KEY, val)`)

    const query = db
      .select({
        id: sql<unknown>`id`,
        val: sql<unknown>`val`,
      })
      .from(sql`snap_edge`)
      .orderBy(sql`id ASC`)

    const captureCurrent = async () => {
      const prepared = createRecoveryClaimSnapshotGuard(db, query)
      if (!prepared.ok) throw new Error(prepared.reason)
      const [, snapRows] = await db.batch([
        query,
        prepared.guard.snapshotStatement,
      ])
      const read = prepared.guard.readSnapshot(snapRows)
      if (!read.ok) throw new Error(read.reason)
      return { guard: prepared.guard, snapshot: read.snapshot }
    }

    // 1. Empty set (missing row) vs 1 row with NULL.
    const emptySnap = await captureCurrent()
    d1.db.exec(`INSERT INTO snap_edge (id, val) VALUES (1, NULL)`)
    const emptyGuard = emptySnap.guard.buildGuardStatement(
      emptySnap.snapshot,
      dest.attemptId
    )
    expect(emptyGuard.ok).toBe(true)
    if (!emptyGuard.ok) return
    await expect(db.batch([emptyGuard.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )

    // 2. NULL -> '' (empty string) -> 'null' -> 0 (integer) -> '0' (text)
    const transitions: { label: string; apply: () => void }[] = [
      {
        label: 'NULL -> empty string',
        apply: () =>
          d1.db.prepare(`UPDATE snap_edge SET val = '' WHERE id = 1`).run(),
      },
      {
        label: 'empty string -> "null"',
        apply: () =>
          d1.db.prepare(`UPDATE snap_edge SET val = 'null' WHERE id = 1`).run(),
      },
      {
        label: '"null" -> integer 0',
        apply: () =>
          d1.db.prepare(`UPDATE snap_edge SET val = 0 WHERE id = 1`).run(),
      },
      {
        label: 'integer 0 -> text "0"',
        apply: () =>
          d1.db.prepare(`UPDATE snap_edge SET val = '0' WHERE id = 1`).run(),
      },
      {
        label: 'text "0" -> "A\\0B"',
        apply: () =>
          d1.db
            .prepare(`UPDATE snap_edge SET val = char(65, 0, 66) WHERE id = 1`)
            .run(),
      },
      {
        label: '"A\\0B" -> "A\\0C"',
        apply: () =>
          d1.db
            .prepare(`UPDATE snap_edge SET val = char(65, 0, 67) WHERE id = 1`)
            .run(),
      },
      {
        label: '"A\\0C" -> "A"',
        apply: () =>
          d1.db.prepare(`UPDATE snap_edge SET val = 'A' WHERE id = 1`).run(),
      },
      {
        label: '"A" -> "\\0"',
        apply: () =>
          d1.db
            .prepare(`UPDATE snap_edge SET val = char(0) WHERE id = 1`)
            .run(),
      },
      {
        label: '1 row -> 0 rows (deleted)',
        apply: () => d1.db.prepare(`DELETE FROM snap_edge`).run(),
      },
    ]

    for (const step of transitions) {
      const before = await captureCurrent()
      step.apply()
      const guard = before.guard.buildGuardStatement(
        before.snapshot,
        dest.attemptId
      )
      expect(guard.ok, step.label).toBe(true)
      if (!guard.ok) return
      await expect(
        db.batch([guard.statement]),
        `drift must abort on: ${step.label}`
      ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)
    }

    // Destination was never mutated by aborted guards.
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(0)
  })

  it('preserves 64-bit integer precision and rejects unsupported REAL and BLOB storage classes in Phase 1 and Phase 2', async () => {
    const { db, dest } = await setupRecoveryFixture(d1)
    d1.db.exec(`CREATE TABLE snap_types (id INTEGER PRIMARY KEY, val)`)
    d1.db.exec(
      `INSERT INTO snap_types (id, val) VALUES (1, 9007199254740992)`
    )

    const query = db
      .select({ id: sql<unknown>`id`, val: sql<unknown>`val` })
      .from(sql`snap_types`)
      .orderBy(sql`id ASC`)

    const prepared = createRecoveryClaimSnapshotGuard(db, query)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    // Phase 1 captures exact 64-bit integer 2^53. (Run snapshotStatement alone
    // because node:sqlite's raw MemoryD1 rows() throws RangeError on ints >= 2^53,
    // whereas our SQLite snapshot encodes 64-bit ints losslessly in ASCII JSON.)
    const [snap1Rows] = await db.batch([prepared.guard.snapshotStatement])
    const snap1 = prepared.guard.readSnapshot(snap1Rows)
    expect(snap1.ok).toBe(true)
    if (!snap1.ok) return

    const guard1 = prepared.guard.buildGuardStatement(
      snap1.snapshot,
      dest.attemptId
    )
    expect(guard1.ok).toBe(true)
    if (!guard1.ok) return

    // Mutate to 2^53 + 1 (identical in IEEE-754 float64, distinct in SQLite 64-bit int).
    d1.db.exec(
      `UPDATE snap_types SET val = 9007199254740993 WHERE id = 1`
    )
    await expect(db.batch([guard1.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )

    // Mutate to REAL 1.0 -> Phase 2 must abort (SQL expression returns NULL -> NULL IS NOT ? is TRUE).
    d1.db.exec(`UPDATE snap_types SET val = 1.0 WHERE id = 1`)
    await expect(db.batch([guard1.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )

    // Phase 1 must ALSO reject REAL fail-closed.
    const [realSnapRows] = await db.batch([prepared.guard.snapshotStatement])
    expect(realSnapRows).toEqual([{ snapshot: null }])
    expect(prepared.guard.readSnapshot(realSnapRows)).toEqual({
      ok: false,
      reason: 'snapshot_rejected',
    })

    // Mutate to BLOB -> Phase 2 aborts AND Phase 1 rejects cleanly without JSON BLOB error.
    d1.db.exec(`UPDATE snap_types SET val = X'DEADBEEF' WHERE id = 1`)
    await expect(db.batch([guard1.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )
    const [blobSnapRows] = await db.batch([prepared.guard.snapshotStatement])
    expect(blobSnapRows).toEqual([{ snapshot: null }])
    expect(prepared.guard.readSnapshot(blobSnapRows)).toEqual({
      ok: false,
      reason: 'snapshot_rejected',
    })
  })

  it('detects row order changes, cardinality changes, and maxRows / maxSnapshotBytes overflow', async () => {
    const { db, dest } = await setupRecoveryFixture(d1)
    d1.db.exec(
      `CREATE TABLE snap_ord (sort_k INTEGER NOT NULL, label TEXT NOT NULL)`
    )
    d1.db.exec(
      `INSERT INTO snap_ord (sort_k, label) VALUES (1, 'alpha'), (2, 'beta')`
    )

    const orderedQuery = db
      .select({ label: sql<unknown>`label` })
      .from(sql`snap_ord`)
      .orderBy(sql`sort_k ASC`)

    const prepared = createRecoveryClaimSnapshotGuard(db, orderedQuery, {
      maxRows: 3,
      maxSnapshotBytes: 256,
    })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const [, snapRows] = await db.batch([
      orderedQuery,
      prepared.guard.snapshotStatement,
    ])
    const captured = prepared.guard.readSnapshot(snapRows)
    expect(captured.ok).toBe(true)
    if (!captured.ok) return

    const guard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    expect(guard.ok).toBe(true)
    if (!guard.ok) return

    // 1. Swap row order (same multiset of projected `label` values, different order).
    d1.db.exec(`UPDATE snap_ord SET sort_k = CASE WHEN label = 'alpha' THEN 2 ELSE 1 END`)
    await expect(db.batch([guard.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )

    // Restore exact order -> guard passes with 0 writes.
    d1.db.exec(`UPDATE snap_ord SET sort_k = CASE WHEN label = 'alpha' THEN 1 ELSE 2 END`)
    const [unchangedRes] = await db.batch([guard.statement])
    expect(
      (unchangedRes as { meta?: { changes?: number } }).meta?.changes
    ).toBe(0)

    // 2. Cardinality change (add duplicate row).
    d1.db.exec(`INSERT INTO snap_ord (sort_k, label) VALUES (3, 'beta')`)
    await expect(db.batch([guard.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )

    // 3. Exceed maxRows (4 > 3): Phase 1 rejects AND Phase 2 aborts.
    d1.db.exec(`INSERT INTO snap_ord (sort_k, label) VALUES (4, 'gamma')`)
    await expect(db.batch([guard.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )
    const [, overflowRows] = await db.batch([
      orderedQuery,
      prepared.guard.snapshotStatement,
    ])
    expect(prepared.guard.readSnapshot(overflowRows)).toEqual({
      ok: false,
      reason: 'snapshot_rejected',
    })

    // 4. Exceed maxSnapshotBytes (256 bytes): 1 row with 140-byte text -> > 280 hex chars.
    d1.db.exec(`DELETE FROM snap_ord`)
    d1.db
      .prepare(`INSERT INTO snap_ord (sort_k, label) VALUES (1, ?)`)
      .run('x'.repeat(140))
    await expect(db.batch([guard.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )
    const [, oversizeRows] = await db.batch([
      orderedQuery,
      prepared.guard.snapshotStatement,
    ])
    expect(prepared.guard.readSnapshot(oversizeRows)).toEqual({
      ok: false,
      reason: 'snapshot_rejected',
    })
  })

  it('never creates or backfills evidence on missing rows and leaves already-started (duplicate ack) untouched', async () => {
    const { db, accountId, dest } = await setupRecoveryFixture(d1)

    const accountQuery = db
      .select({ id: accounts.id, keyEpoch: accounts.keyEpoch })
      .from(accounts)
      .where(eq(accounts.id, accountId))

    const prepared = createRecoveryClaimSnapshotGuard(db, accountQuery)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const [, snapRows] = await db.batch([
      accountQuery,
      prepared.guard.snapshotStatement,
    ])
    const captured = prepared.guard.readSnapshot(snapRows)
    expect(captured.ok).toBe(true)
    if (!captured.ok) return

    // Case A: Destination evidence missing (unknown / pre-0016 attempt without evidence row).
    const missingAttemptId = syntheticId(0x99, 42)
    const evidenceCountBefore = countAllEvidence(d1)
    const missingGuard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      missingAttemptId
    )
    expect(missingGuard.ok).toBe(true)
    if (!missingGuard.ok) return

    // Unchanged snapshot with missing evidence: zero writes, zero evidence created, claim returns 0 rows.
    const [missingGuardRes1, missingClaim1] = await db.batch([
      missingGuard.statement,
      simulatedConditionalClaim(db, missingAttemptId),
    ])
    expect(
      (missingGuardRes1 as { meta?: { changes?: number } }).meta?.changes
    ).toBe(0)
    expect(missingClaim1).toEqual([])
    expect(readEvidence(d1, missingAttemptId)).toBeUndefined()
    expect(countAllEvidence(d1)).toBe(evidenceCountBefore)

    // Drifted snapshot with missing evidence: STILL zero writes & no backfill, claim returns 0 rows.
    d1.db
      .prepare('UPDATE accounts SET key_epoch = 2 WHERE id = ?')
      .run(accountId)
    const [missingGuardRes2, missingClaim2] = await db.batch([
      missingGuard.statement,
      simulatedConditionalClaim(db, missingAttemptId),
    ])
    expect(
      (missingGuardRes2 as { meta?: { changes?: number } }).meta?.changes
    ).toBe(0)
    expect(missingClaim2).toEqual([])
    expect(readEvidence(d1, missingAttemptId)).toBeUndefined()
    expect(countAllEvidence(d1)).toBe(evidenceCountBefore)

    // Restore key_epoch = 1 and simulate first claim completing (verification_started = 1).
    d1.db
      .prepare('UPDATE accounts SET key_epoch = 1 WHERE id = ?')
      .run(accountId)
    const firstClaim = await simulatedConditionalClaim(db, dest.attemptId)
    expect(firstClaim).toEqual([{ attemptId: dest.attemptId }])
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(1)

    // Case B: Duplicate ack / already started (`verification_started = 1`) with unchanged AND drifted snapshot.
    const dupGuard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    expect(dupGuard.ok).toBe(true)
    if (!dupGuard.ok) return

    const [dupRes1, dupClaim1] = await db.batch([
      dupGuard.statement,
      simulatedConditionalClaim(db, dest.attemptId),
    ])
    expect((dupRes1 as { meta?: { changes?: number } }).meta?.changes).toBe(0)
    expect(dupClaim1).toEqual([])
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(1)

    d1.db
      .prepare('UPDATE accounts SET key_epoch = 3 WHERE id = ?')
      .run(accountId)
    const [dupRes2, dupClaim2] = await db.batch([
      dupGuard.statement,
      simulatedConditionalClaim(db, dest.attemptId),
    ])
    expect((dupRes2 as { meta?: { changes?: number } }).meta?.changes).toBe(0)
    expect(dupClaim2).toEqual([])
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(1)
    expect(countAllEvidence(d1)).toBe(evidenceCountBefore)
  })

  it('supports real recoveryGap multi-row (51 raw columns) and aggregate summary queries within D1 limits', async () => {
    const { db, env, accountId, sessionId, source, dest, skippedAttemptIds, now } =
      await setupRecoveryFixture(d1, { skippedCount: 8 })
    expect(skippedAttemptIds).toHaveLength(8)

    const gapBatch = buildRecoveryGapBatchStatements(db, {
      accountId,
      sourceAttemptId: source.attemptId,
      destAttemptId: dest.attemptId,
    })
    expect(gapBatch.ok).toBe(true)
    if (!gapBatch.ok) return

    const [gapSummaryStmt, gapWindowStmt] = gapBatch.statements
    const summaryPrepared = createRecoveryClaimSnapshotGuard(db, gapSummaryStmt)
    const windowPrepared = createRecoveryClaimSnapshotGuard(db, gapWindowStmt)
    expect(summaryPrepared.ok).toBe(true)
    expect(windowPrepared.ok).toBe(true)
    if (!summaryPrepared.ok || !windowPrepared.ok) return

    // Assert Phase 1 D1 limits (<= 98 binds reserving 2 for Phase 2, <= 100 KB SQL).
    for (const stmt of [
      summaryPrepared.guard.snapshotStatement,
      windowPrepared.guard.snapshotStatement,
    ]) {
      const compiled = stmt.toSQL()
      expect(compiled.params.length).toBeLessThanOrEqual(
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_PHASE1_PARAMS
      )
      expect(utf8Bytes(compiled.sql)).toBeLessThanOrEqual(
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES
      )
    }

    // Run real gap reads + snapshot-selects in the SAME Phase 1 db.batch.
    const [summaryRows, windowRows, summarySnapRows, windowSnapRows] =
      await db.batch([
        gapSummaryStmt,
        gapWindowStmt,
        summaryPrepared.guard.snapshotStatement,
        windowPrepared.guard.snapshotStatement,
      ])
    expect(summaryRows).toHaveLength(1)
    expect(windowRows).toHaveLength(10) // source + 8 skipped + dest
    expect(
      validateRecoveryGapBatchResult(
        {
          accountId,
          sourceAttemptId: source.attemptId,
          destAttemptId: dest.attemptId,
          now: now + 100,
        },
        [summaryRows, windowRows]
      )
    ).toEqual({
      eligible: true,
      skippedAttemptIds,
    })

    const summarySnap = summaryPrepared.guard.readSnapshot(summarySnapRows)
    const windowSnap = windowPrepared.guard.readSnapshot(windowSnapRows)
    expect(summarySnap.ok).toBe(true)
    expect(windowSnap.ok).toBe(true)
    if (!summarySnap.ok || !windowSnap.ok) return

    const summaryGuard = summaryPrepared.guard.buildGuardStatement(
      summarySnap.snapshot,
      dest.attemptId
    )
    const windowGuard = windowPrepared.guard.buildGuardStatement(
      windowSnap.snapshot,
      dest.attemptId
    )
    expect(summaryGuard.ok).toBe(true)
    expect(windowGuard.ok).toBe(true)
    if (!summaryGuard.ok || !windowGuard.ok) return

    // Assert Phase 2 D1 limits (<= 100 binds, <= 100 KB SQL).
    for (const stmt of [summaryGuard.statement, windowGuard.statement]) {
      const compiled = stmt.toSQL()
      expect(compiled.params.length).toBeLessThanOrEqual(
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_PARAMS
      )
      expect(utf8Bytes(compiled.sql)).toBeLessThanOrEqual(
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES
      )
    }

    // Unchanged state: both guards perform 0 writes.
    const [sumRes, winRes] = await db.batch([
      summaryGuard.statement,
      windowGuard.statement,
    ])
    expect((sumRes as { meta?: { changes?: number } }).meta?.changes).toBe(0)
    expect((winRes as { meta?: { changes?: number } }).meta?.changes).toBe(0)

    // Mutate destination by creating an isolated probe (0016 trigger latches probe_created = 1).
    const putRes = await putContinuityProbe(
      env,
      {
        accountId,
        sessionId,
        platform: 'ios',
        keyEpoch: 1,
        proofVersion: 2,
      },
      {
        migrationVersion: V2,
        attemptId: dest.attemptId,
        challenge: dest.challenge,
        probeObjectToken: dest.probeObjectToken,
        blob: syntheticCiphertext(64, 7),
        now: now + 500,
      }
    )
    expect(putRes.ok).toBe(true)

    // Window snapshot must detect `evidenceProbeCreated: 0 -> 1` and `hasProbe: 0 -> 1` and abort!
    await expect(
      db.batch([
        windowGuard.statement,
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(0)

    // Summary snapshot must also detect a newly inserted superseding attempt (`afterDestCount: 0 -> 1`)!
    const extraAttemptId = syntheticId(0x77, 99)
    d1.db
      .prepare(
        `INSERT INTO continuity_attempts (
          id, assignment_id, account_id, cohort_id, migration_version,
          attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
          had_prior_data, platform, app_build, app_build_sort_key,
          idempotency_key, challenge, probe_object_token, status,
          started_at, deadline_at, remediation_watermark
        )
        SELECT ?, assignment_id, account_id, cohort_id, migration_version,
          attempt_number + 1, 1, 1, device_mode, target_key_epoch,
          had_prior_data, platform, app_build, app_build_sort_key,
          'extra-after-dest', 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', 'PPPPPPPPPPPPPPPPPPPPPA',
          'started', started_at + 100, deadline_at + 100, remediation_watermark
        FROM continuity_attempts WHERE id = ?`
      )
      .run(extraAttemptId, dest.attemptId)

    await expect(
      db.batch([
        summaryGuard.statement,
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(0)
  })

  it('guards real recoveryAuthority-shaped session, incident, rollout, and remediation queries against drift', async () => {
    const { db, env, accountId, sessionId, source, dest, now } =
      await setupRecoveryFixture(d1)

    const accountAssignmentIdSql = sql`(
      SELECT id FROM continuity_assignments
      WHERE account_id = ${accountId}
        AND migration_version = ${V2}
    )`
    const rolloutStatusSql = sql`(
      SELECT status FROM continuity_rollout_state
      WHERE id = ${CONTINUITY_ROLLOUT_STATE_ID}
    )`

    const authorityQueries = [
      db
        .select({ id: accounts.id, keyEpoch: accounts.keyEpoch })
        .from(accounts)
        .where(eq(accounts.id, accountId)),
      db
        .select({
          minimumVersion: accountProofs.minimumVersion,
          generation: accountProofs.generation,
          keyEpoch: accountProofs.keyEpoch,
        })
        .from(accountProofs)
        .where(eq(accountProofs.accountId, accountId)),
      db
        .select({
          id: accountSessions.id,
          platform: accountSessions.platform,
          proofVersion: accountSessions.proofVersion,
          keyEpoch: accountSessions.keyEpoch,
          expiresAt: accountSessions.expiresAt,
          revokedAt: accountSessions.revokedAt,
          endedReason: accountSessions.endedReason,
        })
        .from(accountSessions)
        .where(
          and(
            eq(accountSessions.id, sessionId),
            eq(accountSessions.accountId, accountId)
          )
        ),
      db
        .select({
          status: continuityRolloutState.status,
          minAppBuildSortKey: continuityRolloutState.minAppBuildSortKey,
          stickyIncidentTotal: continuityRolloutState.stickyIncidentTotal,
          pauseIncidentId: continuityRolloutState.pauseIncidentId,
        })
        .from(continuityRolloutState)
        .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID)),
      db
        .select({
          id: continuityAssignments.id,
          cohortId: continuityAssignments.cohortId,
          outcome: continuityAssignments.outcome,
          currentAttemptId: continuityAssignments.currentAttemptId,
          hadIncident: continuityAssignments.hadIncident,
        })
        .from(continuityAssignments)
        .where(
          and(
            eq(continuityAssignments.accountId, accountId),
            eq(continuityAssignments.migrationVersion, V2)
          )
        ),
      db
        .select({
          cohortId: continuityCohorts.cohortId,
          status: continuityCohorts.status,
          frozenMemberCount: continuityCohorts.frozenMemberCount,
        })
        .from(continuityCohorts)
        .where(
          and(
            eq(continuityCohorts.migrationVersion, V2),
            eq(continuityCohorts.cohortId, 'stage-1')
          )
        ),
      db
        .select({
          maxAttemptNumber: sql<number | null>`MAX(${continuityAttempts.attemptNumber})`,
          attemptCount: sql<number>`COUNT(*)`,
        })
        .from(continuityAttempts)
        .where(
          and(
            eq(continuityAttempts.accountId, accountId),
            eq(continuityAttempts.migrationVersion, V2)
          )
        ),
      db
        .select({
          totalIncidentCount: sql<number>`COUNT(*)`,
          maxIncidentId: sql<number>`COALESCE(MAX(${continuityIncidents.id}), 0)`,
          accountIncidentCount: sql<number>`COALESCE(SUM(CASE WHEN ${continuityIncidents.assignmentId} = ${accountAssignmentIdSql} THEN 1 ELSE 0 END), 0)`,
          unremediatedCount: sql<number>`COALESCE(SUM(CASE WHEN ${continuityRemediations.id} IS NULL THEN 1 ELSE 0 END), 0)`,
          isPaused: sql<number>`CASE WHEN ${rolloutStatusSql} = 'paused' THEN 1 ELSE 0 END`,
        })
        .from(continuityIncidents)
        .leftJoin(
          continuityRemediations,
          eq(continuityRemediations.incidentId, continuityIncidents.id)
        )
        .where(eq(continuityIncidents.migrationVersion, V2)),
      db
        .select({
          fixedAppBuild: continuityRemediations.fixedAppBuild,
          fixedAppBuildSortKey: continuityRemediations.fixedAppBuildSortKey,
        })
        .from(continuityRemediations)
        .innerJoin(
          continuityIncidents,
          eq(continuityIncidents.id, continuityRemediations.incidentId)
        )
        .where(eq(continuityIncidents.migrationVersion, V2))
        .orderBy(
          desc(continuityRemediations.fixedAppBuildSortKey),
          desc(continuityRemediations.id)
        )
        .limit(1),
    ] as const

    const guards = authorityQueries.map((q) => {
      const res = createRecoveryClaimSnapshotGuard(db, q)
      expect(res.ok).toBe(true)
      if (!res.ok) throw new Error(res.reason)
      return res.guard
    })

    // Single Phase 1 batch with all authority reads + all snapshot-selects.
    const phase1Batch = [
      ...authorityQueries,
      ...guards.map((g) => g.snapshotStatement),
    ]
    const phase1Results = await db.batch(
      phase1Batch as readonly [
        (typeof phase1Batch)[number],
        ...(typeof phase1Batch)[number][],
      ]
    )

    const snapshots = guards.map((g, i) => {
      const snapRows = phase1Results[authorityQueries.length + i]
      const read = g.readSnapshot(snapRows)
      expect(read.ok).toBe(true)
      if (!read.ok) throw new Error(read.reason)
      return read.snapshot
    })

    const phase2Guards = guards.map((g, i) => {
      const built = g.buildGuardStatement(snapshots[i], dest.attemptId)
      expect(built.ok).toBe(true)
      if (!built.ok) throw new Error(built.reason)
      const compiled = built.statement.toSQL()
      expect(compiled.params.length).toBeLessThanOrEqual(
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_PARAMS
      )
      expect(utf8Bytes(compiled.sql)).toBeLessThanOrEqual(
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES
      )
      return built.statement
    })

    // Unchanged: all 9 guards pass with 0 writes.
    const unchangedResults = await db.batch(
      phase2Guards as [
        (typeof phase2Guards)[number],
        ...(typeof phase2Guards)[number][],
      ]
    )
    for (const r of unchangedResults) {
      expect((r as { meta?: { changes?: number } }).meta?.changes).toBe(0)
    }

    // Record a confirmed incident (pauses rollout, increments stickyIncidentTotal, inserts incident).
    const inc = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'snapshot_test_incident',
      dedupKey: `snap-inc-${source.attemptId}`,
      accountId,
      attemptId: source.attemptId,
      cohortId: 'stage-1',
      platform: 'ios',
      appBuild: '1.61.0+1',
      hadPriorData: true,
      now: now + 100,
    })
    expect(inc.ok).toBe(true)
    if (!inc.ok) return

    // Incident summary guard (index 7) and rollout guard (index 3) both abort!
    await expect(
      db.batch([
        phase2Guards[7],
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)
    await expect(
      db.batch([
        phase2Guards[3],
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)

    // Adding a remediation causes the previously-empty topRemediationBuild guard (index 8) to abort!
    const rem = await recordRemediation(db, {
      incidentNumber: inc.incidentNumber,
      remediationCode: 'fix_snapshot_test',
      fixedAppBuild: '1.62.0+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: now + 200,
    })
    expect(rem.ok).toBe(true)

    await expect(
      db.batch([
        phase2Guards[8],
        simulatedConditionalClaim(db, dest.attemptId),
      ])
    ).rejects.toThrow(/immutable or monotonic continuity recovery evidence/)
    expect(readEvidence(d1, dest.attemptId)?.verification_started).toBe(0)
  })

  it('keeps snapshot handles private, opaque, non-serializable, bound as params, and bound to their guard', async () => {
    const { db, accountId, dest } = await setupRecoveryFixture(d1)

    const q1 = db
      .select({ id: accounts.id, keyEpoch: accounts.keyEpoch })
      .from(accounts)
      .where(eq(accounts.id, accountId))
    const q2 = db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, accountId))

    const p1 = createRecoveryClaimSnapshotGuard(db, q1)
    const p2 = createRecoveryClaimSnapshotGuard(db, q2)
    expect(p1.ok && p2.ok).toBe(true)
    if (!p1.ok || !p2.ok) return

    const [, snap1Rows] = await db.batch([q1, p1.guard.snapshotStatement])
    const r1 = p1.guard.readSnapshot(snap1Rows)
    expect(r1.ok).toBe(true)
    if (!r1.ok) return

    // Snapshot handle leaks zero DB data or account/attempt IDs.
    const handle = r1.snapshot
    expect(Object.isFrozen(handle)).toBe(true)
    expect(Object.keys(handle)).toEqual([])
    expect(JSON.stringify(handle)).toBe('"[Redacted RecoveryClaimSnapshot]"')
    expect(String(handle)).toBe('[Redacted RecoveryClaimSnapshot]')
    expect(JSON.stringify(handle)).not.toContain(accountId)

    // Cross-guard reuse is rejected fail-closed.
    expect(p2.guard.buildGuardStatement(handle, dest.attemptId)).toEqual({
      ok: false,
      reason: 'invalid_snapshot',
    })

    // Forged handles are rejected fail-closed.
    expect(
      p1.guard.buildGuardStatement(
        '[1,2,1,[]]' as unknown as RecoveryClaimSnapshotHandle,
        dest.attemptId
      )
    ).toEqual({
      ok: false,
      reason: 'invalid_snapshot',
    })
    expect(
      p1.guard.buildGuardStatement(
        {} as unknown as RecoveryClaimSnapshotHandle,
        dest.attemptId
      )
    ).toEqual({
      ok: false,
      reason: 'invalid_snapshot',
    })

    // Phase 2 guard binds both destAttemptId and snapshot as parameters (never interpolated).
    const built = p1.guard.buildGuardStatement(handle, dest.attemptId)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const compiled = built.statement.toSQL()
    expect(compiled.sql).not.toContain(dest.attemptId)
    expect(compiled.sql).not.toContain(accountId)
    expect(compiled.params[0]).toBe(dest.attemptId)
    expect(compiled.params[1]).toBe(accountId)
    expect(typeof compiled.params[2]).toBe('string')
    expect(compiled.sql).not.toContain(compiled.params[2] as string)

    // Optional targetDb override works with a fresh continuityDb wrapper on the same D1.
    const builtWithOverride = p1.guard.buildGuardStatement(
      handle,
      dest.attemptId,
      continuityDb(d1)
    )
    expect(builtWithOverride.ok).toBe(true)
  })

  it('handles duplicate joined column names, raw aggregate aliases, and ignores later $dynamic() builder mutations', async () => {
    const { db, accountId, sessionId, dest } = await setupRecoveryFixture(d1)

    // Both `accounts.id` and `account_sessions.id` have underlying SQL name `id`,
    // plus an unaliased raw SQL aggregate expression.
    const joinedQuery = db
      .select({
        accountId: accounts.id,
        sessionId: accountSessions.id,
        epochSum: sql<number>`${accounts.keyEpoch} + ${accountSessions.keyEpoch}`,
      })
      .from(accounts)
      .innerJoin(accountSessions, eq(accountSessions.accountId, accounts.id))
      .where(eq(accounts.id, accountId))
      .orderBy(asc(accountSessions.id))
      .$dynamic()

    const prepared = createRecoveryClaimSnapshotGuard(db, joinedQuery)
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    // Mutating the $dynamic() builder AFTER preparation must not alter the prepared SQL.
    const sqlBeforeMutation = prepared.guard.snapshotStatement.toSQL().sql
    joinedQuery.limit(0)
    expect(prepared.guard.snapshotStatement.toSQL().sql).toBe(sqlBeforeMutation)

    const [snapRows] = await db.batch([prepared.guard.snapshotStatement])
    const captured = prepared.guard.readSnapshot(snapRows)
    expect(captured.ok).toBe(true)
    if (!captured.ok) return

    const guard = prepared.guard.buildGuardStatement(
      captured.snapshot,
      dest.attemptId
    )
    expect(guard.ok).toBe(true)
    if (!guard.ok) return

    // Unchanged passes with 0 writes.
    const [okRes] = await db.batch([guard.statement])
    expect((okRes as { meta?: { changes?: number } }).meta?.changes).toBe(0)

    // Changing joined session keyEpoch changes raw aggregate expression -> aborts!
    d1.db
      .prepare('UPDATE account_sessions SET key_epoch = 2 WHERE id = ?')
      .run(sessionId)
    await expect(db.batch([guard.statement])).rejects.toThrow(
      /immutable or monotonic continuity recovery evidence/
    )
  })

  it('fails closed on invalid inputs, non-flat selects, malformed snapshot rows, and D1 limits', () => {
    const db = continuityDb(d1)
    const validSelect = db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, syntheticId(0x33, 1)))

    // Bad db.
    expect(
      createRecoveryClaimSnapshotGuard(null as never, validSelect)
    ).toEqual({ ok: false, reason: 'invalid_input' })

    // Non-select inputs (UPDATE, plain object with fake getSQL, raw sql).
    const updateQuery = db
      .update(accounts)
      .set({ keyEpoch: 2 })
      .where(eq(accounts.id, syntheticId(0x33, 1)))
    expect(
      createRecoveryClaimSnapshotGuard(db, updateQuery as never)
    ).toEqual({ ok: false, reason: 'invalid_input' })
    expect(
      createRecoveryClaimSnapshotGuard(db, {
        getSQL: () => sql`SELECT 1`,
        getSelectedFields: () => ({ a: sql`1` }),
      })
    ).toEqual({ ok: false, reason: 'invalid_input' })

    // Nested select (non-flat).
    const nestedSelect = db
      .select({
        nested: {
          id: accounts.id,
        },
      })
      .from(accounts)
    expect(
      createRecoveryClaimSnapshotGuard(db, nestedSelect as never)
    ).toEqual({ ok: false, reason: 'non_flat_select' })

    // Unprojected join select produces nested table fields (non-flat).
    const joinedNestedSelect = db
      .select()
      .from(accounts)
      .leftJoin(accountProofs, eq(accountProofs.accountId, accounts.id))
    expect(
      createRecoveryClaimSnapshotGuard(db, joinedNestedSelect as never)
    ).toEqual({ ok: false, reason: 'non_flat_select' })

    // Too many columns (> 64).
    const tooManyFields: Record<string, ReturnType<typeof sql>> = {}
    for (let i = 0; i <= CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_COLUMNS; i++) {
      tooManyFields[`c${i}`] = sql`${i}`
    }
    const wideSelect = db.select(tooManyFields).from(accounts)
    expect(createRecoveryClaimSnapshotGuard(db, wideSelect)).toEqual({
      ok: false,
      reason: 'non_flat_select',
    })

    // Invalid options & throwing getters.
    expect(
      createRecoveryClaimSnapshotGuard(db, validSelect, {
        maxRows: 0,
      })
    ).toEqual({ ok: false, reason: 'invalid_input' })
    expect(
      createRecoveryClaimSnapshotGuard(db, validSelect, {
        maxRows: 65,
      })
    ).toEqual({ ok: false, reason: 'invalid_input' })
    expect(
      createRecoveryClaimSnapshotGuard(db, validSelect, {
        maxSnapshotBytes: 32,
      })
    ).toEqual({ ok: false, reason: 'invalid_input' })
    expect(
      createRecoveryClaimSnapshotGuard(db, validSelect, {
        maxSnapshotBytes:
          CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_BYTES + 1,
      })
    ).toEqual({ ok: false, reason: 'invalid_input' })
    expect(
      createRecoveryClaimSnapshotGuard(db, validSelect, {
        maxRows: CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_ROWS,
        extra: true,
      } as never)
    ).toEqual({ ok: false, reason: 'invalid_input' })
    const throwingOpts = Object.defineProperty({}, 'maxRows', {
      enumerable: true,
      get() {
        throw new Error('boom')
      },
    })
    expect(
      createRecoveryClaimSnapshotGuard(db, validSelect, throwingOpts as never)
    ).toEqual({ ok: false, reason: 'invalid_input' })

    // Exceeds Phase 1 bind limit (> 98 params, reserving 2 for Phase 2's 100 cap).
    const manyParams = Array.from({ length: 99 }, (_, i) => i)
    const tooManyBindsSelect = db
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        sql`${accounts.keyEpoch} IN (${sql.join(
          manyParams.map((n) => sql`${n}`),
          sql`, `
        )})`
      )
    expect(createRecoveryClaimSnapshotGuard(db, tooManyBindsSelect)).toEqual({
      ok: false,
      reason: 'd1_limit_exceeded',
    })

    // Exceeds D1 100 KB SQL length limit.
    const hugePadding = ' '.repeat(101_000)
    const hugeSqlSelect = db
      .select({ id: accounts.id })
      .from(accounts)
      .where(sql`${accounts.keyEpoch} = 1 /*${sql.raw(hugePadding)}*/`)
    expect(createRecoveryClaimSnapshotGuard(db, hugeSqlSelect)).toEqual({
      ok: false,
      reason: 'd1_limit_exceeded',
    })

    // Malformed Phase 1 readSnapshot inputs and invalid destAttemptId.
    const okPrepared = createRecoveryClaimSnapshotGuard(db, validSelect)
    expect(okPrepared.ok).toBe(true)
    if (!okPrepared.ok) return

    expect(okPrepared.guard.readSnapshot(null)).toEqual({
      ok: false,
      reason: 'invalid_snapshot_result',
    })
    expect(okPrepared.guard.readSnapshot([])).toEqual({
      ok: false,
      reason: 'invalid_snapshot_result',
    })
    expect(
      okPrepared.guard.readSnapshot([{ snapshot: '[1,1,0,[]]', extra: 1 }])
    ).toEqual({
      ok: false,
      reason: 'invalid_snapshot_result',
    })
    expect(
      okPrepared.guard.readSnapshot([{ snapshot: '[1,99,0,[]]' }])
    ).toEqual({
      ok: false,
      reason: 'invalid_snapshot_result',
    })
    expect(
      okPrepared.guard.readSnapshot([{ snapshot: '[1,1,0,[]]\u0000' }])
    ).toEqual({
      ok: false,
      reason: 'invalid_snapshot_result',
    })
    expect(okPrepared.guard.readSnapshot([{ snapshot: null }])).toEqual({
      ok: false,
      reason: 'snapshot_rejected',
    })

    const validRead = okPrepared.guard.readSnapshot([
      { snapshot: '[1,1,0,[]]' },
    ])
    expect(validRead.ok).toBe(true)
    if (!validRead.ok) return

    expect(
      okPrepared.guard.buildGuardStatement(validRead.snapshot, 'bad id!')
    ).toEqual({
      ok: false,
      reason: 'invalid_input',
    })
    expect(
      okPrepared.guard.buildGuardStatement(
        validRead.snapshot,
        syntheticId(0x44, 1),
        null as never
      )
    ).toEqual({
      ok: false,
      reason: 'invalid_input',
    })
  })
})
