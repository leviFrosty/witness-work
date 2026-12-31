import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { URL, fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  signAccountEnvelope,
  type AccountProofOperation,
} from '@shared/pq/accountEnvelope'
import { derivePqKeypairFromSeed, signProof } from '@shared/pq/proofs'
import type { AccountAuth } from '../accounts/auth'
import { accountSignedMessage } from '../accounts/contracts'
import { createAccountsRoutes } from '../accounts/route'
import { accountProofs, accounts } from '../accounts/schema'
import { accountsDb } from '../accounts/store'
import { bytesToBase64Url } from '../crypto'
import { b64u, createHarness, randomId, SigningKey } from '../test/buddies'
import { failQueries, makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import { reserveProof } from '../test/proofGuard'
import {
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  cleanupExpiredContinuityProbes,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_PROBE_STORE_DEFAULTS,
  continuityDb,
  createDraftCohort,
  deleteContinuityProbe,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  getContinuityProbe,
  putContinuityProbe,
  stageMigrationStart,
  type ContinuityEnv,
} from './index'
import {
  continuityAttempts,
  continuityProbes,
  continuityRecoveryEvidence,
} from './schema'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: DurableObjectState
    env: unknown
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx
      this.env = env
    }
  },
}))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const V2 = CONTINUITY_MIGRATION_VERSION
const MIGRATIONS_DIR = fileURLToPath(
  new URL('../../migrations/accounts', import.meta.url)
)

const syntheticId = (prefixByte: number, seed: number): string => {
  const bytes = new Uint8Array(16)
  bytes[0] = prefixByte
  bytes[1] = (seed >> 8) & 0xff
  bytes[2] = seed & 0xff
  bytes.fill(0x41, 3)
  return bytesToBase64Url(bytes)
}

const syntheticPubKey = (seed: number): string => {
  const bytes = new Uint8Array(32)
  bytes[0] = (seed >> 8) & 0xff
  bytes[1] = seed & 0xff
  bytes.fill(0x74, 2)
  return bytesToBase64Url(bytes)
}

const syntheticCiphertext = (length: number, seed = 1): Uint8Array => {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 29 + i * 13 + 0x3a) & 0xff
  }
  return bytes
}

const wrapRawDb = (rawDb: DatabaseSync): MemoryD1 & D1Database => {
  const mem = makeMemoryD1()
  ;(mem as unknown as { db: DatabaseSync }).db.close()
  ;(mem as unknown as { db: DatabaseSync }).db = rawDb
  return mem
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
    proofVersion?: 1 | 2
    keyEpoch?: number
    revokedAt?: number | null
    expiresAt?: number
  }
): AccountAuth => {
  const platform = params.platform ?? 'ios'
  const proofVersion = params.proofVersion ?? 2
  const keyEpoch = params.keyEpoch ?? 1
  const expiresAt = params.expiresAt ?? BASE_TIME + 90 * 24 * 60 * 60 * 1000
  d1.db
    .prepare(
      `INSERT INTO account_sessions
        (id, account_id, platform, refresh_hash, created_at, expires_at, revoked_at, method, key_epoch, proof_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'attestation', ?, ?)`
    )
    .run(
      params.sessionId,
      params.accountId,
      platform,
      syntheticPubKey(params.seed + 50_000),
      BASE_TIME,
      expiresAt,
      params.revokedAt ?? null,
      keyEpoch,
      proofVersion
    )

  return {
    accountId: params.accountId,
    sessionId: params.sessionId,
    platform,
    keyEpoch,
    ...(proofVersion === 2 ? { proofVersion: 2 as const } : {}),
  }
}

const setupActiveCohort = async (
  d1: MemoryD1 & D1Database,
  accountsToAdd: { accountId: string; isCanary?: boolean; priorData?: boolean }[],
  cohortId = 'stage-1',
  now = BASE_TIME
) => {
  const db = continuityDb(d1)
  const existingRollout = d1.db
    .prepare('SELECT id FROM continuity_rollout_state WHERE id = 1')
    .get()
  if (!existingRollout) {
    const pop = await freezeMigrationPopulation(db, {
      eligibleWithDataPopulation: 50,
      eligibleNoDataPopulation: 10,
      confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
      now,
    })
    if (!pop.ok) throw new Error(`freeze population failed: ${pop.code}`)
  }

  const created = await createDraftCohort(db, {
    cohortId,
    plannedMemberCount: Math.max(10, accountsToAdd.length),
    now,
  })
  if (!created.ok) throw new Error(`create cohort failed: ${created.code}`)
  const added = await addDraftCohortMembers(db, {
    cohortId,
    members: accountsToAdd.map((entry) => ({
      accountId: entry.accountId,
      priorData: entry.priorData ?? true,
      isCanary: entry.isCanary ?? true,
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

const listAllEvidence = (d1: MemoryD1) =>
  d1.db
    .prepare(
      'SELECT attempt_id, probe_created, verification_started FROM continuity_recovery_evidence ORDER BY attempt_id'
    )
    .all() as {
    attempt_id: string
    probe_created: number
    verification_started: number
  }[]

describe('migration 0016 durable continuity recovery evidence', () => {
  let d1: MemoryD1 & D1Database
  let env: ContinuityEnv

  beforeEach(() => {
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('upgrades original D1 migrations 0000..0015 to 0016 with no backfill, no rollout activation, no new attempt/probe columns, and keeps prior attempts/probes (including pruned ones) untracked', async () => {
    const migrationFiles = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const pre0016Files = migrationFiles.filter((name) => name < '0016_')
    const mig0016File = migrationFiles.find((name) => name.startsWith('0016_'))
    expect(pre0016Files.length).toBeGreaterThanOrEqual(16)
    if (!mig0016File) throw new Error('expected 0016 migration file')
    const mig0016Sql = readFileSync(join(MIGRATIONS_DIR, mig0016File), 'utf8')

    const rawDb = new DatabaseSync(':memory:')
    rawDb.exec('PRAGMA foreign_keys = ON')
    for (const file of pre0016Files) {
      rawDb.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    }

    const preAttemptsCols = (
      rawDb.prepare('PRAGMA table_info(continuity_attempts)').all() as {
        name: string
      }[]
    ).map((c) => c.name)
    const preProbesCols = (
      rawDb.prepare('PRAGMA table_info(continuity_probes)').all() as {
        name: string
      }[]
    ).map((c) => c.name)

    const upgradedD1 = wrapRawDb(rawDb)
    const upgradedEnv: ContinuityEnv = { ACCOUNTS_DB: upgradedD1 }

    // Seed pre-0016 accounts, cohort, and all prior attempt/probe shapes before applying 0016.
    const acctNoProbe = syntheticId(0x11, 1)
    const acctActiveProbe = syntheticId(0x11, 2)
    const acctDeletedProbe = syntheticId(0x11, 3)
    const acctPrunedProbe = syntheticId(0x11, 4)
    const acctInFlight = syntheticId(0x11, 5)

    for (const [idx, acct] of [
      acctNoProbe,
      acctActiveProbe,
      acctDeletedProbe,
      acctPrunedProbe,
      acctInFlight,
    ].entries()) {
      seedAccountWithProof(upgradedD1, { accountId: acct, seed: idx + 1 })
    }
    const writeActive = seedSession(upgradedD1, {
      accountId: acctActiveProbe,
      sessionId: syntheticId(0x21, 2),
      seed: 2,
    })
    const writeDeleted = seedSession(upgradedD1, {
      accountId: acctDeletedProbe,
      sessionId: syntheticId(0x21, 3),
      seed: 3,
    })
    const writePruned = seedSession(upgradedD1, {
      accountId: acctPrunedProbe,
      sessionId: syntheticId(0x21, 4),
      seed: 4,
    })
    const writeInFlight = seedSession(upgradedD1, {
      accountId: acctInFlight,
      sessionId: syntheticId(0x21, 5),
      seed: 5,
    })

    await setupActiveCohort(upgradedD1, [
      { accountId: acctNoProbe },
      { accountId: acctActiveProbe },
      { accountId: acctDeletedProbe },
      { accountId: acctPrunedProbe },
      { accountId: acctInFlight },
    ])

    const openPre0016Recovery = async (
      accountId: string,
      tag: string,
      startAt = BASE_TIME + 10
    ) => {
      const base = await stageMigrationStart(upgradedEnv, {
        migrationVersion: V2,
        accountId,
        idempotencyKey: `base-${tag}`,
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        attemptTimeoutMs: 60_000,
        now: startAt,
      })
      if (!base.ok) throw new Error(`base ${tag} failed: ${base.code}`)
      const rec = await beginRecoveryVerificationAttempt(upgradedEnv, {
        migrationVersion: V2,
        accountId,
        idempotencyKey: `rec-${tag}`,
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        attemptTimeoutMs: 10 * 60_000,
        now: startAt + 70_000,
      })
      if (!rec.ok) throw new Error(`rec ${tag} failed: ${rec.code}`)
      return rec
    }

    // Create and prune preRecPruned BEFORE opening the later pre-0016 attempts so at
    // migration 0016 time we simultaneously have: pruned probe, deleted tombstone,
    // active probe, no probe, and an in-flight attempt without a probe yet.
    const preRecPruned = await openPre0016Recovery(acctPrunedProbe, 'pruned')
    expect(
      await putContinuityProbe(upgradedEnv, writePruned, {
        migrationVersion: V2,
        attemptId: preRecPruned.attemptId,
        challenge: preRecPruned.challenge,
        probeObjectToken: preRecPruned.probeObjectToken,
        blob: syntheticCiphertext(64, 3),
        orphanTtlMs: 5_000,
        now: BASE_TIME + 71_000,
      })
    ).toMatchObject({ ok: true })
    expect(
      await cleanupExpiredContinuityProbes(upgradedEnv, {
        now: BASE_TIME + 80_000,
        tombstoneRetentionMs: null,
      })
    ).toMatchObject({ ok: true, expiredOrphansCleared: 1 })
    const prunedTime =
      preRecPruned.deadlineAt +
      CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs +
      10_000
    const prunedClean = await cleanupExpiredContinuityProbes(upgradedEnv, {
      now: prunedTime,
      tombstoneRetentionMs:
        CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs,
    })
    expect(prunedClean).toMatchObject({ ok: true, tombstonesPruned: 1 })
    expect(
      rawDb
        .prepare('SELECT COUNT(*) AS n FROM continuity_probes WHERE attempt_id = ?')
        .get(preRecPruned.attemptId)
    ).toEqual({ n: 0 })

    const recentStart = prunedTime + 1_000
    const preRecNoProbe = await openPre0016Recovery(
      acctNoProbe,
      'no-probe',
      recentStart
    )
    const preRecActive = await openPre0016Recovery(
      acctActiveProbe,
      'active',
      recentStart
    )
    const preRecDeleted = await openPre0016Recovery(
      acctDeletedProbe,
      'deleted',
      recentStart
    )
    const preRecInFlight = await openPre0016Recovery(
      acctInFlight,
      'inflight',
      recentStart
    )

    // Active probe before 0016
    expect(
      await putContinuityProbe(upgradedEnv, writeActive, {
        migrationVersion: V2,
        attemptId: preRecActive.attemptId,
        challenge: preRecActive.challenge,
        probeObjectToken: preRecActive.probeObjectToken,
        blob: syntheticCiphertext(64, 1),
        now: recentStart + 71_000,
      })
    ).toMatchObject({ ok: true })

    // Deleted tombstone probe before 0016 (kept inside retention window)
    const putDel = await putContinuityProbe(upgradedEnv, writeDeleted, {
      migrationVersion: V2,
      attemptId: preRecDeleted.attemptId,
      challenge: preRecDeleted.challenge,
      probeObjectToken: preRecDeleted.probeObjectToken,
      blob: syntheticCiphertext(64, 2),
      now: recentStart + 71_000,
    })
    if (!putDel.ok) throw new Error(putDel.code)
    expect(
      await deleteContinuityProbe(upgradedEnv, writeDeleted, {
        migrationVersion: V2,
        attemptId: preRecDeleted.attemptId,
        challenge: preRecDeleted.challenge,
        probeObjectToken: preRecDeleted.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: recentStart + 72_000,
      })
    ).toMatchObject({ ok: true, deleted: true })

    // Verify all pre-0016 probe states coexist before applying 0016
    expect(
      rawDb
        .prepare('SELECT state FROM continuity_probes WHERE attempt_id = ?')
        .get(preRecActive.attemptId)
    ).toEqual({ state: 'active' })
    expect(
      rawDb
        .prepare('SELECT state FROM continuity_probes WHERE attempt_id = ?')
        .get(preRecDeleted.attemptId)
    ).toEqual({ state: 'deleted' })
    expect(
      rawDb
        .prepare('SELECT state FROM continuity_probes WHERE attempt_id = ?')
        .get(preRecPruned.attemptId)
    ).toBeUndefined()

    // Reset rollout status to default disabled to verify 0016 performs no activation
    rawDb.exec(
      "UPDATE continuity_rollout_state SET status = 'disabled', active_cohort_id = NULL WHERE id = 1"
    )

    // Apply migration 0016 cleanly on top of 0000..0015
    rawDb.exec(mig0016Sql)

    // 1. Rollout stays disabled (no activation)
    expect(
      rawDb
        .prepare('SELECT status, active_cohort_id FROM continuity_rollout_state WHERE id = 1')
        .get()
    ).toEqual({ status: 'disabled', active_cohort_id: null })

    // 2. Existing attempt/probe tables are untouched (pre-0016 rollback safe)
    const postAttemptsCols = (
      rawDb.prepare('PRAGMA table_info(continuity_attempts)').all() as {
        name: string
      }[]
    ).map((c) => c.name)
    const postProbesCols = (
      rawDb.prepare('PRAGMA table_info(continuity_probes)').all() as {
        name: string
      }[]
    ).map((c) => c.name)
    expect(postAttemptsCols).toEqual(preAttemptsCols)
    expect(postProbesCols).toEqual(preProbesCols)

    // 3. Dedicated table schema: ONLY attempt_id, probe_created, verification_started (no secrets, identity, dates, payloads)
    const evidenceCols = rawDb
      .prepare('PRAGMA table_info(continuity_recovery_evidence)')
      .all() as {
      cid: number
      name: string
      type: string
      notnull: number
      dflt_value: string | null
      pk: number
    }[]
    expect(evidenceCols).toEqual([
      {
        cid: 0,
        name: 'attempt_id',
        type: 'TEXT',
        notnull: 1,
        dflt_value: null,
        pk: 1,
      },
      {
        cid: 1,
        name: 'probe_created',
        type: 'INTEGER',
        notnull: 1,
        dflt_value: '0',
        pk: 0,
      },
      {
        cid: 2,
        name: 'verification_started',
        type: 'INTEGER',
        notnull: 1,
        dflt_value: '0',
        pk: 0,
      },
    ])
    const evidenceFks = rawDb
      .prepare('PRAGMA foreign_key_list(continuity_recovery_evidence)')
      .all() as { table: string; from: string; to: string; on_delete: string }[]
    expect(evidenceFks).toEqual([
      expect.objectContaining({
        table: 'continuity_attempts',
        from: 'attempt_id',
        to: 'id',
        on_delete: 'CASCADE',
      }),
    ])

    // 4. ZERO rows backfilled: every pre-0016 attempt (no probe, active probe, deleted tombstone,
    //    pruned probe, in-flight) remains untracked (missing = unknown)
    expect(listAllEvidence(upgradedD1)).toEqual([])
    for (const priorId of [
      preRecNoProbe.attemptId,
      preRecActive.attemptId,
      preRecDeleted.attemptId,
      preRecPruned.attemptId,
      preRecInFlight.attemptId,
    ]) {
      expect(readEvidence(upgradedD1, priorId)).toBeUndefined()
    }

    // Replacing a pre-upgrade attempt cannot turn a pruned probe into an unused attempt.
    expect(() =>
      rawDb
        .prepare(
          'INSERT OR REPLACE INTO continuity_attempts SELECT * FROM continuity_attempts WHERE id = ?'
        )
        .run(preRecPruned.attemptId)
    ).toThrow(/cannot replace tracked continuity attempt/i)
    expect(readEvidence(upgradedD1, preRecPruned.attemptId)).toBeUndefined()

    // 5. Post-0016 probe write for an existing pre-0016 in-flight attempt succeeds without
    //    retroactively creating a row in continuity_recovery_evidence!
    expect(
      await putContinuityProbe(upgradedEnv, writeInFlight, {
        migrationVersion: V2,
        attemptId: preRecInFlight.attemptId,
        challenge: preRecInFlight.challenge,
        probeObjectToken: preRecInFlight.probeObjectToken,
        blob: syntheticCiphertext(64, 5),
        now: recentStart + 75_000,
      })
    ).toMatchObject({ ok: true })
    expect(readEvidence(upgradedD1, preRecInFlight.attemptId)).toBeUndefined()
    expect(listAllEvidence(upgradedD1)).toEqual([])

    // Attempting to fabricate probe_created = 0 for a pre-0016 attempt with an existing probe aborts
    expect(() =>
      rawDb
        .prepare(
          'INSERT INTO continuity_recovery_evidence (attempt_id, probe_created, verification_started) VALUES (?, 0, 0)'
        )
        .run(preRecInFlight.attemptId)
    ).toThrow(/invalid continuity recovery evidence insert/i)
    expect(listAllEvidence(upgradedD1)).toEqual([])

    // 6. Post-0016 delete/expire/prune of pre-0016 probes also leaves them untracked
    expect(
      await deleteContinuityProbe(upgradedEnv, writeActive, {
        migrationVersion: V2,
        attemptId: preRecActive.attemptId,
        challenge: preRecActive.challenge,
        probeObjectToken: preRecActive.probeObjectToken,
        now: recentStart + 76_000,
      })
    ).toMatchObject({ ok: true, deleted: true })
    expect(listAllEvidence(upgradedD1)).toEqual([])

    // 7. Fresh post-0016 returning-device recovery attempt IS tracked automatically
    const freshRec = await beginRecoveryVerificationAttempt(upgradedEnv, {
      migrationVersion: V2,
      accountId: acctNoProbe,
      idempotencyKey: 'post-0016-rec',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 10 * 60_000,
      now: preRecNoProbe.deadlineAt + 1_000,
    })
    if (!freshRec.ok) throw new Error(freshRec.code)
    expect(
      await continuityDb(upgradedD1)
        .select()
        .from(continuityRecoveryEvidence)
        .where(eq(continuityRecoveryEvidence.attemptId, freshRec.attemptId))
        .all()
    ).toEqual([
      {
        attemptId: freshRec.attemptId,
        probeCreated: 0,
        verificationStarted: 0,
      },
    ])
    // All prior pre-0016 attempts remain untracked
    expect(listAllEvidence(upgradedD1)).toHaveLength(1)

    rawDb.close()
  })

  it('tracks fresh v2 returning-device recovery creation, preserves state across deduplication, supports old-Worker raw SQL writes, and rolls back atomically', async () => {
    const acct = syntheticId(0x12, 1)
    seedAccountWithProof(d1, { accountId: acct, seed: 10 })
    const writeAuth = seedSession(d1, {
      accountId: acct,
      sessionId: syntheticId(0x22, 1),
      seed: 10,
    })
    await setupActiveCohort(d1, [{ accountId: acct }])

    // Initial baseline A (non-recovery returning_device) -> NOT tracked
    const baselineA = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: acct,
      idempotencyKey: 'baseline-a',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 10,
    })
    if (!baselineA.ok) throw new Error(baselineA.code)
    expect(readEvidence(d1, baselineA.attemptId)).toBeUndefined()

    // Fresh recovery B (v2 is_recovery=1 returning_device) -> tracked with (0, 0)
    const recoveryB = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acct,
      idempotencyKey: 'recovery-b',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 10 * 60_000,
      now: baselineA.deadlineAt + 1_000,
    })
    if (!recoveryB.ok) throw new Error(recoveryB.code)
    expect(recoveryB.deduplicated).toBe(false)
    expect(readEvidence(d1, recoveryB.attemptId)).toEqual({
      attempt_id: recoveryB.attemptId,
      probe_created: 0,
      verification_started: 0,
    })

    // Precheck deduplication retry on recovery B -> same attempt, single evidence row preserved
    const dedup1 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acct,
      idempotencyKey: 'recovery-b',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 10 * 60_000,
      now: baselineA.deadlineAt + 2_000,
    })
    expect(dedup1).toMatchObject({
      ok: true,
      deduplicated: true,
      attemptId: recoveryB.attemptId,
    })
    expect(listAllEvidence(d1)).toEqual([
      {
        attempt_id: recoveryB.attemptId,
        probe_created: 0,
        verification_started: 0,
      },
    ])

    // Write probe -> latches probe_created = 1
    expect(
      await putContinuityProbe(env, writeAuth, {
        migrationVersion: V2,
        attemptId: recoveryB.attemptId,
        challenge: recoveryB.challenge,
        probeObjectToken: recoveryB.probeObjectToken,
        blob: syntheticCiphertext(48, 7),
        now: baselineA.deadlineAt + 3_000,
      })
    ).toMatchObject({ ok: true, deduplicated: false })
    expect(readEvidence(d1, recoveryB.attemptId)).toEqual({
      attempt_id: recoveryB.attemptId,
      probe_created: 1,
      verification_started: 0,
    })

    // Concurrent-style ON CONFLICT (account_id, migration_version, idempotency_key) DO NOTHING
    // dedup retry must NOT fire insert trigger or reset probe_created
    const assignmentRow = d1.db
      .prepare('SELECT id FROM continuity_assignments WHERE account_id = ?')
      .get(acct) as { id: number }
    const duplicateAttemptId = syntheticId(0x33, 99)
    const conflictRes = d1.db
      .prepare(
        `INSERT INTO continuity_attempts (
          id, assignment_id, account_id, cohort_id, migration_version,
          attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
          had_prior_data, platform, app_build, app_build_sort_key,
          idempotency_key, challenge, probe_object_token, started_at, deadline_at
        ) VALUES (?, ?, ?, 'stage-1', 2, 99, 1, 1, 'returning_device', 1, 1, 'ios', '1.61.0+1', '000001.000061.000000+000000001', 'recovery-b', 'chal_dup_0123456789abcdef', 'tok_dup_0123456789', ?, ?)
        ON CONFLICT (account_id, migration_version, idempotency_key) DO NOTHING`
      )
      .run(
        duplicateAttemptId,
        assignmentRow.id,
        acct,
        baselineA.deadlineAt + 4_000,
        baselineA.deadlineAt + 60_000
      )
    expect(conflictRes.changes).toBe(0)
    expect(readEvidence(d1, duplicateAttemptId)).toBeUndefined()
    expect(readEvidence(d1, recoveryB.attemptId)).toEqual({
      attempt_id: recoveryB.attemptId,
      probe_created: 1,
      verification_started: 0,
    })

    // Simulate a pre-0016 Worker writing raw SQL directly into continuity_attempts and continuity_probes
    const oldWorkerAttemptId = syntheticId(0x34, 1)
    d1.db
      .prepare(
        `INSERT INTO continuity_attempts (
          id, assignment_id, account_id, cohort_id, migration_version,
          attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
          had_prior_data, platform, app_build, app_build_sort_key,
          idempotency_key, challenge, probe_object_token, started_at, deadline_at
        ) VALUES (?, ?, ?, 'stage-1', 2, 3, 1, 1, 'returning_device', 1, 1, 'ios', '1.61.0+1', '000001.000061.000000+000000001', 'old-worker-rec', 'chal_old_0123456789abcdef', 'tok_old_0123456789', ?, ?)`
      )
      .run(
        oldWorkerAttemptId,
        assignmentRow.id,
        acct,
        BASE_TIME + 900_000,
        BASE_TIME + 960_000
      )
    expect(readEvidence(d1, oldWorkerAttemptId)).toEqual({
      attempt_id: oldWorkerAttemptId,
      probe_created: 0,
      verification_started: 0,
    })

    d1.db
      .prepare(
        `INSERT INTO continuity_probes (
          attempt_id, account_id, migration_version, key_epoch, committed_generation,
          state, blob_b64, blob_size, write_session_id, written_at, expires_at
        ) VALUES (?, ?, 2, 1, 1, 'active', 'AAAA', 3, ?, ?, ?)`
      )
      .run(
        oldWorkerAttemptId,
        acct,
        writeAuth.sessionId,
        BASE_TIME + 901_000,
        BASE_TIME + 960_000
      )
    expect(readEvidence(d1, oldWorkerAttemptId)).toEqual({
      attempt_id: oldWorkerAttemptId,
      probe_created: 1,
      verification_started: 0,
    })

    // Rolled-back continuity_attempts insert leaves no evidence row
    const rolledBackAttemptId = syntheticId(0x35, 1)
    d1.db.exec('BEGIN')
    d1.db
      .prepare(
        `INSERT INTO continuity_attempts (
          id, assignment_id, account_id, cohort_id, migration_version,
          attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
          had_prior_data, platform, app_build, app_build_sort_key,
          idempotency_key, challenge, probe_object_token, started_at, deadline_at
        ) VALUES (?, ?, ?, 'stage-1', 2, 4, 1, 1, 'returning_device', 1, 1, 'ios', '1.61.0+1', '000001.000061.000000+000000001', 'rolled-back-rec', 'chal_rb_0123456789abcdef', 'tok_rb_0123456789', ?, ?)`
      )
      .run(
        rolledBackAttemptId,
        assignmentRow.id,
        acct,
        BASE_TIME + 970_000,
        BASE_TIME + 990_000
      )
    expect(readEvidence(d1, rolledBackAttemptId)).toEqual({
      attempt_id: rolledBackAttemptId,
      probe_created: 0,
      verification_started: 0,
    })
    d1.db.exec('ROLLBACK')
    expect(readEvidence(d1, rolledBackAttemptId)).toBeUndefined()
  })

  it('latches probe_created across real probe put/retry/get/delete/expiry/prune while keeping rejected and rolled-back writes at 0', async () => {
    const acctDel = syntheticId(0x13, 1)
    const acctExp = syntheticId(0x13, 2)
    seedAccountWithProof(d1, { accountId: acctDel, seed: 21 })
    seedAccountWithProof(d1, { accountId: acctExp, seed: 22 })

    const writeDel = seedSession(d1, {
      accountId: acctDel,
      sessionId: syntheticId(0x23, 1),
      seed: 21,
    })
    const readDel = seedSession(d1, {
      accountId: acctDel,
      sessionId: syntheticId(0x23, 2),
      seed: 22,
    })
    const revokedDel = seedSession(d1, {
      accountId: acctDel,
      sessionId: syntheticId(0x23, 3),
      seed: 23,
      revokedAt: BASE_TIME + 1,
    })
    const v1Del = seedSession(d1, {
      accountId: acctDel,
      sessionId: syntheticId(0x23, 4),
      seed: 24,
      proofVersion: 1,
    })
    const writeExp = seedSession(d1, {
      accountId: acctExp,
      sessionId: syntheticId(0x23, 5),
      seed: 25,
    })

    await setupActiveCohort(d1, [
      { accountId: acctDel },
      { accountId: acctExp },
    ])

    const openRecovery = async (accountId: string, tag: string) => {
      const base = await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId,
        idempotencyKey: `base-${tag}`,
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 10,
      })
      if (!base.ok) throw new Error(base.code)
      const rec = await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId,
        idempotencyKey: `rec-${tag}`,
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        attemptTimeoutMs: 10 * 60_000,
        now: base.deadlineAt + 1_000,
      })
      if (!rec.ok) throw new Error(rec.code)
      return rec
    }

    const recDel = await openRecovery(acctDel, 'del')
    const recExp = await openRecovery(acctExp, 'exp')
    const putTime = BASE_TIME + 65_000

    expect(readEvidence(d1, recDel.attemptId)).toEqual({
      attempt_id: recDel.attemptId,
      probe_created: 0,
      verification_started: 0,
    })

    // 1. Rejected PUTs never set probe_created
    const blob = syntheticCiphertext(96, 11)
    expect(
      await putContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: 'wrong_challenge_token_0123456789',
        probeObjectToken: recDel.probeObjectToken,
        blob,
        now: putTime,
      })
    ).toEqual({ ok: false, code: 'invalid_challenge' })
    expect(
      await putContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: 'wrong_probe_token_0123456789',
        blob,
        now: putTime,
      })
    ).toEqual({ ok: false, code: 'probe_object_mismatch' })
    expect(
      await putContinuityProbe(env, revokedDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        blob,
        now: putTime,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    expect(
      await putContinuityProbe(env, v1Del, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        blob,
        now: putTime,
      })
    ).toEqual({ ok: false, code: 'upgrade_required' })
    expect(
      await putContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        blob: syntheticCiphertext(5000, 1),
        now: putTime,
      })
    ).toEqual({ ok: false, code: 'blob_too_large' })
    expect(
      await putContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        blob,
        now: recDel.deadlineAt + 1,
      })
    ).toEqual({ ok: false, code: 'attempt_timed_out' })
    expect(readEvidence(d1, recDel.attemptId)).toEqual({
      attempt_id: recDel.attemptId,
      probe_created: 0,
      verification_started: 0,
    })

    // 2. Rolled-back PUT (mid-batch failure AFTER INSERT INTO continuity_probes runs in batch)
    //    rolls back both continuity_probes and probe_created = 0
    const failPostInsertSelect = failQueries(d1, /from "continuity_probes"/i)
    const rolledBackPut = await putContinuityProbe(env, writeDel, {
      migrationVersion: V2,
      attemptId: recDel.attemptId,
      challenge: recDel.challenge,
      probeObjectToken: recDel.probeObjectToken,
      blob,
      now: putTime,
    })
    failPostInsertSelect.mockRestore()
    expect(rolledBackPut).toEqual({ ok: false, code: 'guard_error' })
    expect(
      d1.db
        .prepare('SELECT COUNT(*) AS n FROM continuity_probes WHERE attempt_id = ?')
        .get(recDel.attemptId)
    ).toEqual({ n: 0 })
    expect(readEvidence(d1, recDel.attemptId)).toEqual({
      attempt_id: recDel.attemptId,
      probe_created: 0,
      verification_started: 0,
    })

    // Explicit SQL transaction rollback after raw probe insert also leaves probe_created = 0
    d1.db.exec('BEGIN')
    d1.db
      .prepare(
        `INSERT INTO continuity_probes (
          attempt_id, account_id, migration_version, key_epoch, committed_generation,
          state, blob_b64, blob_size, write_session_id, written_at, expires_at
        ) VALUES (?, ?, 2, 1, 1, 'active', 'BBBB', 3, ?, ?, ?)`
      )
      .run(recDel.attemptId, acctDel, writeDel.sessionId, putTime, putTime + 60_000)
    expect(readEvidence(d1, recDel.attemptId)?.probe_created).toBe(1)
    d1.db.exec('ROLLBACK')
    expect(readEvidence(d1, recDel.attemptId)).toEqual({
      attempt_id: recDel.attemptId,
      probe_created: 0,
      verification_started: 0,
    })

    // 3. Real PUT succeeds -> atomically latches probe_created = 1
    const putDel = await putContinuityProbe(env, writeDel, {
      migrationVersion: V2,
      attemptId: recDel.attemptId,
      challenge: recDel.challenge,
      probeObjectToken: recDel.probeObjectToken,
      blob,
      now: putTime,
    })
    if (!putDel.ok) throw new Error(putDel.code)
    expect(putDel.deduplicated).toBe(false)
    expect(putDel.objectGeneration).toBeGreaterThanOrEqual(1)
    expect(readEvidence(d1, recDel.attemptId)).toEqual({
      attempt_id: recDel.attemptId,
      probe_created: 1,
      verification_started: 0,
    })

    // 4. Idempotent retry and conflicting retry keep probe_created = 1
    expect(
      await putContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        blob,
        now: putTime + 100,
      })
    ).toMatchObject({
      ok: true,
      deduplicated: true,
      objectGeneration: putDel.objectGeneration,
    })
    expect(
      await putContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        blob: syntheticCiphertext(96, 99),
        now: putTime + 200,
      })
    ).toEqual({ ok: false, code: 'probe_conflict' })
    expect(readEvidence(d1, recDel.attemptId)?.probe_created).toBe(1)

    // 5. Distinct-session GET + DELETE + idempotent DELETE retry + post-delete absence GET + post-delete PUT retry
    expect(
      await getContinuityProbe(env, readDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: putTime + 300,
      })
    ).toMatchObject({ ok: true, found: true })
    expect(
      await deleteContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: putTime + 400,
      })
    ).toMatchObject({ ok: true, deleted: true, deduplicated: false })
    expect(
      await deleteContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: putTime + 450,
      })
    ).toMatchObject({ ok: true, deleted: true, deduplicated: true })
    expect(
      await getContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: putTime + 500,
      })
    ).toMatchObject({ ok: true, found: false, absenceConfirmed: true })
    expect(
      await putContinuityProbe(env, writeDel, {
        migrationVersion: V2,
        attemptId: recDel.attemptId,
        challenge: recDel.challenge,
        probeObjectToken: recDel.probeObjectToken,
        blob,
        now: putTime + 600,
      })
    ).toEqual({ ok: false, code: 'probe_already_deleted' })
    expect(readEvidence(d1, recDel.attemptId)).toEqual({
      attempt_id: recDel.attemptId,
      probe_created: 1,
      verification_started: 0,
    })

    // 6. Orphan expiry path on recExp -> probe_created stays 1 after expiry sweep
    expect(
      await putContinuityProbe(env, writeExp, {
        migrationVersion: V2,
        attemptId: recExp.attemptId,
        challenge: recExp.challenge,
        probeObjectToken: recExp.probeObjectToken,
        blob: syntheticCiphertext(40, 22),
        orphanTtlMs: 2_000,
        now: putTime,
      })
    ).toMatchObject({ ok: true })
    expect(readEvidence(d1, recExp.attemptId)?.probe_created).toBe(1)

    expect(
      await cleanupExpiredContinuityProbes(env, {
        now: putTime + 5_000,
        tombstoneRetentionMs: null,
      })
    ).toMatchObject({ ok: true, expiredOrphansCleared: 1, tombstonesPruned: 0 })
    expect(
      d1.db
        .prepare('SELECT state, blob_b64 FROM continuity_probes WHERE attempt_id = ?')
        .get(recExp.attemptId)
    ).toEqual({ state: 'expired', blob_b64: null })
    expect(readEvidence(d1, recExp.attemptId)).toEqual({
      attempt_id: recExp.attemptId,
      probe_created: 1,
      verification_started: 0,
    })

    // 7. Tombstone pruning deletes both continuity_probes rows after retention,
    //    while durable recovery evidence preserves probe_created = 1 for both attempts
    const pruneNow =
      Math.max(recDel.deadlineAt, recExp.deadlineAt) +
      CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs +
      10_000
    expect(
      await cleanupExpiredContinuityProbes(env, {
        now: pruneNow,
        tombstoneRetentionMs:
          CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs,
      })
    ).toMatchObject({ ok: true, tombstonesPruned: 2 })
    expect(
      d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_probes').get()
    ).toEqual({ n: 0 })
    expect(readEvidence(d1, recDel.attemptId)).toEqual({
      attempt_id: recDel.attemptId,
      probe_created: 1,
      verification_started: 0,
    })
    expect(readEvidence(d1, recExp.attemptId)).toEqual({
      attempt_id: recExp.attemptId,
      probe_created: 1,
      verification_started: 0,
    })
  })

  it.each(['insert', 'update'] as const)(
    'preserves a started verification when a different attempt conflicts on the idempotency key via %s',
    async (operation) => {
      const accountId = syntheticId(0x17, 1)
      await setupActiveCohort(d1, [{ accountId }])
      const input = {
        accountId,
        migrationVersion: V2,
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        attemptTimeoutMs: 60_000,
      } as const
      const initial = await stageMigrationStart(env, {
        ...input,
        idempotencyKey: 'original-stage',
        now: BASE_TIME + 10,
      })
      if (!initial.ok) throw new Error(initial.code)
      const retry = {
        ...input,
        idempotencyKey: 'resume-verification',
        now: initial.deadlineAt + 1_000,
      }
      const current = await beginRecoveryVerificationAttempt(env, retry)
      if (!current.ok) throw new Error(current.code)
      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET verification_started = 1 WHERE attempt_id = ?'
        )
        .run(current.attemptId)
      const replacement = syntheticId(0x17, 2)
      if (operation === 'insert') {
        const result = d1.db
          .prepare(
            `INSERT OR REPLACE INTO continuity_attempts (
            id, assignment_id, account_id, cohort_id, migration_version,
            attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
            had_prior_data, platform, app_build, app_build_sort_key,
            idempotency_key, challenge, probe_object_token, started_at, deadline_at
          ) SELECT ?, assignment_id, account_id, cohort_id, migration_version,
            attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
            had_prior_data, platform, app_build, app_build_sort_key,
            idempotency_key, challenge, probe_object_token, started_at, deadline_at
          FROM continuity_attempts WHERE id = ?`
          )
          .run(replacement, current.attemptId)
        expect(result.changes).toBe(0)
      } else {
        expect(() =>
          d1.db
            .prepare(
              'UPDATE OR REPLACE continuity_attempts SET idempotency_key = ? WHERE id = ?'
            )
            .run(retry.idempotencyKey, initial.attemptId)
        ).toThrow(/immutable continuity attempt recovery identity/i)
      }
      expect(readEvidence(d1, replacement)).toBeUndefined()
      expect(readEvidence(d1, current.attemptId)).toEqual({
        attempt_id: current.attemptId,
        probe_created: 0,
        verification_started: 1,
      })
      expect(await beginRecoveryVerificationAttempt(env, retry)).toMatchObject({
        ok: true,
        attemptId: current.attemptId,
        deduplicated: true,
      })
    }
  )

  it('enforces monotonic flags, rejects clear/downgrade/replace/invalid/key-mutation/direct-delete, and cascades on parent attempt deletion', async () => {
    const acct = syntheticId(0x14, 1)
    seedAccountWithProof(d1, { accountId: acct, seed: 31 })
    const writeAuth = seedSession(d1, {
      accountId: acct,
      sessionId: syntheticId(0x24, 1),
      seed: 31,
    })
    await setupActiveCohort(d1, [{ accountId: acct }])

    const base = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: acct,
      idempotencyKey: 'mono-base',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 10,
    })
    if (!base.ok) throw new Error(base.code)

    const rec1 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acct,
      idempotencyKey: 'mono-rec-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 60_000,
      now: base.deadlineAt + 1_000,
    })
    if (!rec1.ok) throw new Error(rec1.code)

    // Reserved atomic pre-verification claim: verification_started 0 -> 1 succeeds
    const claimRes = d1.db
      .prepare(
        `UPDATE continuity_recovery_evidence
         SET verification_started = 1
         WHERE attempt_id = ? AND probe_created = 0 AND verification_started = 0`
      )
      .run(rec1.attemptId)
    expect(claimRes.changes).toBe(1)
    expect(readEvidence(d1, rec1.attemptId)).toEqual({
      attempt_id: rec1.attemptId,
      probe_created: 0,
      verification_started: 1,
    })

    // Subsequent probe creation latches probe_created = 1 while keeping verification_started = 1
    expect(
      await putContinuityProbe(env, writeAuth, {
        migrationVersion: V2,
        attemptId: rec1.attemptId,
        challenge: rec1.challenge,
        probeObjectToken: rec1.probeObjectToken,
        blob: syntheticCiphertext(32, 31),
        now: base.deadlineAt + 2_000,
      })
    ).toMatchObject({ ok: true })
    expect(readEvidence(d1, rec1.attemptId)).toEqual({
      attempt_id: rec1.attemptId,
      probe_created: 1,
      verification_started: 1,
    })

    // Idempotent 1 -> 1 updates remain allowed
    expect(
      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET probe_created = 1, verification_started = 1 WHERE attempt_id = ?'
        )
        .run(rec1.attemptId).changes
    ).toBe(1)

    // Downgrade / clear attempts MUST abort
    expect(() =>
      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET probe_created = 0 WHERE attempt_id = ?'
        )
        .run(rec1.attemptId)
    ).toThrow(/immutable or monotonic continuity recovery evidence/i)
    expect(() =>
      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET verification_started = 0 WHERE attempt_id = ?'
        )
        .run(rec1.attemptId)
    ).toThrow(/immutable or monotonic continuity recovery evidence/i)

    // Invalid / NULL / non-integer values MUST abort
    for (const badVal of [null, -1, 2, 0.5, 'bad']) {
      expect(() =>
        d1.db
          .prepare(
            'UPDATE continuity_recovery_evidence SET probe_created = ? WHERE attempt_id = ?'
          )
          .run(badVal, rec1.attemptId)
      ).toThrow()
      expect(() =>
        d1.db
          .prepare(
            'UPDATE continuity_recovery_evidence SET verification_started = ? WHERE attempt_id = ?'
          )
          .run(badVal, rec1.attemptId)
      ).toThrow()
    }

    // Create second recovery attempt rec2 so key mutation target exists
    const rec2 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acct,
      idempotencyKey: 'mono-rec-2',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 60_000,
      now: rec1.deadlineAt + 1_000,
    })
    if (!rec2.ok) throw new Error(rec2.code)

    // Key mutation on continuity_recovery_evidence MUST abort
    expect(() =>
      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET attempt_id = ? WHERE attempt_id = ?'
        )
        .run(base.attemptId, rec1.attemptId)
    ).toThrow(/immutable or monotonic continuity recovery evidence/i)

    // Direct DELETE on continuity_recovery_evidence while parent attempt exists MUST abort
    expect(() =>
      d1.db
        .prepare('DELETE FROM continuity_recovery_evidence WHERE attempt_id = ?')
        .run(rec1.attemptId)
    ).toThrow(/cannot delete continuity recovery evidence/i)

    // INSERT OR REPLACE on continuity_recovery_evidence MUST abort (cannot wipe/reset flags)
    expect(() =>
      d1.db
        .prepare(
          'INSERT OR REPLACE INTO continuity_recovery_evidence (attempt_id, probe_created, verification_started) VALUES (?, 0, 0)'
        )
        .run(rec1.attemptId)
    ).toThrow(/invalid continuity recovery evidence insert/i)

    // Inserting evidence for non-matching (non-recovery) attempt MUST abort
    expect(() =>
      d1.db
        .prepare(
          'INSERT INTO continuity_recovery_evidence (attempt_id, probe_created, verification_started) VALUES (?, 0, 0)'
        )
        .run(base.attemptId)
    ).toThrow(/invalid continuity recovery evidence insert/i)

    // Key / identity mutation on continuity_attempts MUST abort
    expect(() =>
      d1.db
        .prepare('UPDATE continuity_attempts SET id = ? WHERE id = ?')
        .run(syntheticId(0x99, 1), rec2.attemptId)
    ).toThrow(/immutable continuity attempt recovery identity/i)
    expect(() =>
      d1.db
        .prepare(
          "UPDATE continuity_attempts SET device_mode = 'clean_device_restore' WHERE id = ?"
        )
        .run(rec2.attemptId)
    ).toThrow(/immutable continuity attempt recovery identity/i)
    expect(() =>
      d1.db
        .prepare('UPDATE continuity_attempts SET is_recovery = 0 WHERE id = ?')
        .run(rec2.attemptId)
    ).toThrow(/immutable continuity attempt recovery identity/i)
    expect(() =>
      d1.db
        .prepare(
          'UPDATE continuity_attempts SET migration_version = 1 WHERE id = ?'
        )
        .run(rec2.attemptId)
    ).toThrow(/immutable continuity attempt recovery identity/i)

    // Mutating continuity_probes.attempt_id MUST abort
    expect(() =>
      d1.db
        .prepare('UPDATE continuity_probes SET attempt_id = ? WHERE attempt_id = ?')
        .run(rec2.attemptId, rec1.attemptId)
    ).toThrow(/immutable continuity probe attempt_id/i)

    // INSERT OR REPLACE on continuity_attempts reusing a tracked attempt id MUST abort
    const assignmentRow = d1.db
      .prepare('SELECT id FROM continuity_assignments WHERE account_id = ?')
      .get(acct) as { id: number }
    expect(() =>
      d1.db
        .prepare(
          `INSERT OR REPLACE INTO continuity_attempts (
            id, assignment_id, account_id, cohort_id, migration_version,
            attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
            had_prior_data, platform, app_build, app_build_sort_key,
            idempotency_key, challenge, probe_object_token, started_at, deadline_at
          ) VALUES (?, ?, ?, 'stage-1', 2, 99, 1, 1, 'returning_device', 1, 1, 'ios', '1.61.0+1', '000001.000061.000000+000000001', 'replace-rec2', 'chal_rep_0123456789abcdef', 'tok_rep_0123456789', ?, ?)`
        )
        .run(rec2.attemptId, assignmentRow.id, acct, BASE_TIME, BASE_TIME + 1000)
    ).toThrow(/cannot replace tracked continuity attempt/i)

    // rec1 evidence remains intact at (1, 1) after every attempted bypass
    expect(readEvidence(d1, rec1.attemptId)).toEqual({
      attempt_id: rec1.attemptId,
      probe_created: 1,
      verification_started: 1,
    })

    // Deleting a parent continuity_attempts row cleanly cascades DELETE to continuity_recovery_evidence
    expect(readEvidence(d1, rec2.attemptId)).toEqual({
      attempt_id: rec2.attemptId,
      probe_created: 0,
      verification_started: 0,
    })
    d1.db
      .prepare('DELETE FROM continuity_attempts WHERE id = ?')
      .run(rec2.attemptId)
    expect(readEvidence(d1, rec2.attemptId)).toBeUndefined()
    // Sibling rec1 unaffected
    expect(readEvidence(d1, rec1.attemptId)).toEqual({
      attempt_id: rec1.attemptId,
      probe_created: 1,
      verification_started: 1,
    })
  })

  it('leaves clean-device recovery, normal non-recovery starts, and non-v2 attempts completely unaffected and untracked', async () => {
    const acctNormal = syntheticId(0x15, 1)
    const acctClean = syntheticId(0x15, 2)
    seedAccountWithProof(d1, { accountId: acctNormal, seed: 41 })
    seedAccountWithProof(d1, { accountId: acctClean, seed: 42 })

    const writeNormal = seedSession(d1, {
      accountId: acctNormal,
      sessionId: syntheticId(0x25, 1),
      seed: 41,
    })
    const readNormal = seedSession(d1, {
      accountId: acctNormal,
      sessionId: syntheticId(0x25, 2),
      seed: 42,
    })
    const writeClean = seedSession(d1, {
      accountId: acctClean,
      sessionId: syntheticId(0x25, 3),
      seed: 43,
    })
    const readClean = seedSession(d1, {
      accountId: acctClean,
      sessionId: syntheticId(0x25, 4),
      seed: 44,
    })

    await setupActiveCohort(d1, [
      { accountId: acctNormal },
      { accountId: acctClean },
    ])

    // 1. Normal non-recovery returning_device start + full probe put/get/delete
    const normalStart = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: acctNormal,
      idempotencyKey: 'normal-start',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 10 * 60_000,
      now: BASE_TIME + 10,
    })
    if (!normalStart.ok) throw new Error(normalStart.code)
    const putNorm = await putContinuityProbe(env, writeNormal, {
      migrationVersion: V2,
      attemptId: normalStart.attemptId,
      challenge: normalStart.challenge,
      probeObjectToken: normalStart.probeObjectToken,
      blob: syntheticCiphertext(32, 41),
      now: BASE_TIME + 20,
    })
    if (!putNorm.ok) throw new Error(putNorm.code)
    expect(
      await getContinuityProbe(env, readNormal, {
        migrationVersion: V2,
        attemptId: normalStart.attemptId,
        challenge: normalStart.challenge,
        probeObjectToken: normalStart.probeObjectToken,
        objectGeneration: putNorm.objectGeneration,
        now: BASE_TIME + 30,
      })
    ).toMatchObject({ ok: true, found: true })
    expect(
      await deleteContinuityProbe(env, writeNormal, {
        migrationVersion: V2,
        attemptId: normalStart.attemptId,
        challenge: normalStart.challenge,
        probeObjectToken: normalStart.probeObjectToken,
        objectGeneration: putNorm.objectGeneration,
        now: BASE_TIME + 40,
      })
    ).toMatchObject({ ok: true, deleted: true })

    // 2. Clean-device start + clean-device recovery + full probe put/get/delete
    const cleanStart = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: acctClean,
      idempotencyKey: 'clean-start',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 10,
    })
    if (!cleanStart.ok) throw new Error(cleanStart.code)

    const cleanRec = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acctClean,
      idempotencyKey: 'clean-rec',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 10 * 60_000,
      now: cleanStart.deadlineAt + 1_000,
    })
    if (!cleanRec.ok) throw new Error(cleanRec.code)

    const putClean = await putContinuityProbe(env, writeClean, {
      migrationVersion: V2,
      attemptId: cleanRec.attemptId,
      challenge: cleanRec.challenge,
      probeObjectToken: cleanRec.probeObjectToken,
      blob: syntheticCiphertext(32, 42),
      now: cleanStart.deadlineAt + 2_000,
    })
    if (!putClean.ok) throw new Error(putClean.code)
    expect(
      await getContinuityProbe(env, readClean, {
        migrationVersion: V2,
        attemptId: cleanRec.attemptId,
        challenge: cleanRec.challenge,
        probeObjectToken: cleanRec.probeObjectToken,
        objectGeneration: putClean.objectGeneration,
        now: cleanStart.deadlineAt + 3_000,
      })
    ).toMatchObject({ ok: true, found: true })
    expect(
      await deleteContinuityProbe(env, writeClean, {
        migrationVersion: V2,
        attemptId: cleanRec.attemptId,
        challenge: cleanRec.challenge,
        probeObjectToken: cleanRec.probeObjectToken,
        objectGeneration: putClean.objectGeneration,
        now: cleanStart.deadlineAt + 4_000,
      })
    ).toMatchObject({ ok: true, deleted: true })

    // 3. Non-v2 recovery attempt (migration_version = 3) -> untracked
    const assignmentRow = d1.db
      .prepare('SELECT id FROM continuity_assignments WHERE account_id = ?')
      .get(acctNormal) as { id: number }
    const v3Id = syntheticId(0x36, 1)
    d1.db
      .prepare(
        `INSERT INTO continuity_attempts (
          id, assignment_id, account_id, cohort_id, migration_version,
          attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
          had_prior_data, platform, app_build, app_build_sort_key,
          idempotency_key, challenge, probe_object_token, started_at, deadline_at
        ) VALUES (?, ?, ?, 'stage-1', 3, 2, 1, 1, 'returning_device', 1, 1, 'ios', '1.61.0+1', '000001.000061.000000+000000001', 'v3-rec', 'chal_v3_0123456789abcdef', 'tok_v3_0123456789', ?, ?)`
      )
      .run(v3Id, assignmentRow.id, acctNormal, BASE_TIME + 100, BASE_TIME + 60_000)

    // None of normalStart, cleanStart, cleanRec, or v3Id created any recovery evidence rows
    expect(listAllEvidence(d1)).toEqual([])

    // Attempting to manually insert evidence for cleanRec or v3Id is rejected
    expect(() =>
      d1.db
        .prepare(
          'INSERT INTO continuity_recovery_evidence (attempt_id, probe_created, verification_started) VALUES (?, 0, 0)'
        )
        .run(cleanRec.attemptId)
    ).toThrow(/invalid continuity recovery evidence insert/i)
    expect(() =>
      d1.db
        .prepare(
          'INSERT INTO continuity_recovery_evidence (attempt_id, probe_created, verification_started) VALUES (?, 0, 0)'
        )
        .run(v3Id)
    ).toThrow(/invalid continuity recovery evidence insert/i)
  })

  it('stays compatible with GDPR account erasure (DELETE /accounts/v1/account) without introducing account identifiers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(BASE_TIME)

    const h = await createHarness()
    const app = createAccountsRoutes()
    const encoder = new TextEncoder()

    const legacyKey = await SigningKey.generate()
    const openPayload = encoder.encode(
      JSON.stringify({
        accountPub: legacyKey.publicKey,
        ts: Date.now(),
        nonce: randomId(),
      })
    )
    const openRes = await app.request(
      '/sessions',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.18.0.10',
          'x-ww-dev-bypass': h.env.NOTES_IMPORT_DEV_BYPASS_TOKEN!,
        },
        body: JSON.stringify({
          payload: b64u(openPayload),
          signature: b64u(
            await legacyKey.sign(accountSignedMessage('session/open', openPayload))
          ),
        }),
      },
      h.env
    )
    expect(openRes.status).toBe(201)
    const v1Session = (await openRes.json()) as { accountId: string }

    // Commit v2 proof and open a v2 session
    const signer = await derivePqKeypairFromSeed(new Uint8Array(32).fill(0x5a))
    const ref = {
      accountId: v1Session.accountId,
      keyEpoch: 0,
      keyGeneration: 1,
    }
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    reserveProof(h, v1Session.accountId)()
    await db
      .insert(accountProofs)
      .values({
        accountId: v1Session.accountId,
        minimumVersion: 2,
        publicKey: signer.publicKey,
        generation: 1,
        keyEpoch: 0,
        committedAt: new Date(Date.now()),
      })
      .run()

    const signV2 = (op: AccountProofOperation) =>
      signAccountEnvelope(
        op,
        ref,
        encoder.encode(
          JSON.stringify({
            accountPub: legacyKey.publicKey,
            ts: Date.now(),
            nonce: randomId(),
          })
        ),
        (ctx) => signProof(ctx, signer)
      )

    const v2OpenRes = await app.request(
      '/sessions',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.18.0.11',
          'x-ww-dev-bypass': h.env.NOTES_IMPORT_DEV_BYPASS_TOKEN!,
        },
        body: JSON.stringify(await signV2('session/open')),
      },
      h.env
    )
    expect(v2OpenRes.status).toBe(201)
    const v2Session = (await v2OpenRes.json()) as {
      accountId: string
      sessionId: string
      accessToken: string
    }

    const cEnv: ContinuityEnv = { ACCOUNTS_DB: h.env.ACCOUNTS_DB }
    await setupActiveCohort(h.accountsDb!, [{ accountId: v2Session.accountId }])

    const base = await stageMigrationStart(cEnv, {
      migrationVersion: V2,
      accountId: v2Session.accountId,
      idempotencyKey: 'erasure-base',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 100,
    })
    if (!base.ok) throw new Error(base.code)

    const rec = await beginRecoveryVerificationAttempt(cEnv, {
      migrationVersion: V2,
      accountId: v2Session.accountId,
      idempotencyKey: 'erasure-rec',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      attemptTimeoutMs: 10 * 60_000,
      now: base.deadlineAt + 1_000,
    })
    if (!rec.ok) throw new Error(rec.code)

    const writeAuth: AccountAuth = {
      accountId: v2Session.accountId,
      sessionId: v2Session.sessionId,
      platform: 'dev',
      keyEpoch: 0,
      proofVersion: 2,
    }
    expect(
      await putContinuityProbe(cEnv, writeAuth, {
        migrationVersion: V2,
        attemptId: rec.attemptId,
        challenge: rec.challenge,
        probeObjectToken: rec.probeObjectToken,
        blob: syntheticCiphertext(48, 77),
        now: base.deadlineAt + 2_000,
      })
    ).toMatchObject({ ok: true })

    vi.setSystemTime(base.deadlineAt + 3_000)

    // Real DELETE /accounts/v1/account succeeds cleanly
    const delRes = await app.request(
      '/account',
      {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${v2Session.accessToken}`,
          'content-type': 'application/json',
          'cf-connecting-ip': '198.18.0.12',
        },
        body: JSON.stringify(await signV2('account/delete')),
      },
      h.env
    )
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({ ok: true })

    // Account and probe blobs/receipts are erased
    expect(
      await db
        .select()
        .from(accounts)
        .where(eq(accounts.id, v2Session.accountId))
        .all()
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(continuityProbes)
        .where(eq(continuityProbes.accountId, v2Session.accountId))
        .all()
    ).toHaveLength(0)

    // Evidence table holds zero account identifiers and retains only the opaque
    // attempt_id + monotonic boolean flags alongside the frozen attempt ledger
    const colNames = (
      h.accountsDb!.db
        .prepare('PRAGMA table_info(continuity_recovery_evidence)')
        .all() as { name: string }[]
    ).map((c) => c.name)
    expect(colNames).toEqual([
      'attempt_id',
      'probe_created',
      'verification_started',
    ])
    expect(colNames.some((n) => n.includes('account'))).toBe(false)
    expect(
      await db
        .select()
        .from(continuityAttempts)
        .where(eq(continuityAttempts.id, rec.attemptId))
        .all()
    ).toHaveLength(1)
    expect(
      await db
        .select()
        .from(continuityRecoveryEvidence)
        .where(eq(continuityRecoveryEvidence.attemptId, rec.attemptId))
        .all()
    ).toEqual([
      {
        attemptId: rec.attemptId,
        probeCreated: 1,
        verificationStarted: 0,
      },
    ])
  })
})
