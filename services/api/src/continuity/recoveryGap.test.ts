import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { URL, fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountAuth } from '../accounts/auth'
import { accounts, accountProofs, accountSessions } from '../accounts/schema'
import { bytesToBase64Url } from '../crypto'
import { makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import {
  acknowledgeIncident,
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
  observeFreshV2Login,
  observeReadRevisions,
  putContinuityProbe,
  recordConfirmedIncident,
  recordRemediation,
  stageMigrationStart,
  sweepTimedOutAttempts,
  type BeginRecoveryAttemptResult,
  type ContinuityEnv,
  type ContinuityPlatform,
  type StageMigrationStartResult,
} from './index'
import { authorizeRecoveryBaselineHandoff } from './recoveryAuthority'
import {
  buildRecoveryGapBatchStatements,
  CONTINUITY_RECOVERY_GAP_MAX_D1_PARAMS,
  CONTINUITY_RECOVERY_GAP_MAX_SKIPPED,
  CONTINUITY_RECOVERY_GAP_MAX_WINDOW_ROWS,
  CONTINUITY_RECOVERY_GAP_MIN_SKIPPED,
  CONTINUITY_RECOVERY_GAP_QUERY_LIMIT,
  validateRecoveryGapBatchResult,
  type RecoveryGapBatchResultTuple,
  type RecoveryGapSummaryRow,
  type RecoveryGapWindowRow,
} from './recoveryGap'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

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
  bytes.fill(0x43, 3)
  return bytesToBase64Url(bytes)
}

const syntheticPubKey = (seed: number): string => {
  const bytes = new Uint8Array(32)
  bytes[0] = (seed >> 8) & 0xff
  bytes[1] = seed & 0xff
  bytes.fill(0x75, 2)
  return bytesToBase64Url(bytes)
}

const syntheticCiphertext = (length: number, seed = 1): Uint8Array => {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 31 + i * 17 + 0x2b) & 0xff
  }
  return bytes
}

const wrapRawDb = (rawDb: DatabaseSync): MemoryD1 & D1Database => {
  const mem = makeMemoryD1()
  ;(mem as unknown as { db: DatabaseSync }).db.close()
  ;(mem as unknown as { db: DatabaseSync }).db = rawDb
  return mem
}

type StagedAttempt = Extract<StageMigrationStartResult, { ok: true }>
type RecoveryAttempt = Extract<BeginRecoveryAttemptResult, { ok: true }>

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
    platform?: ContinuityPlatform
    keyEpoch?: number
  }
): AccountAuth => {
  const platform = params.platform ?? 'ios'
  const keyEpoch = params.keyEpoch ?? 1
  d1.db
    .prepare(
      `INSERT INTO account_sessions
        (id, account_id, platform, refresh_hash, created_at, expires_at, revoked_at, ended_reason, method, key_epoch, proof_version)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'attestation', ?, 2)`
    )
    .run(
      params.sessionId,
      params.accountId,
      platform,
      syntheticPubKey(params.seed + 50_000),
      BASE_TIME,
      BASE_TIME + 90 * 24 * 60 * 60 * 1000,
      keyEpoch
    )
  return {
    accountId: params.accountId,
    sessionId: params.sessionId,
    platform,
    keyEpoch,
    proofVersion: 2 as const,
  }
}

const setupActiveCohort = async (
  d1: MemoryD1 & D1Database,
  members: {
    accountId: string
    priorData?: boolean
    isCanary?: boolean
    platform?: ContinuityPlatform
    appBuild?: string
  }[],
  options: { cohortId?: string; now?: number } = {}
): Promise<string> => {
  const db = continuityDb(d1)
  const cohortId = options.cohortId ?? 'stage-1'
  const now = options.now ?? BASE_TIME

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
    plannedMemberCount: Math.max(10, members.length),
    now,
  })
  if (!created.ok) throw new Error(`create cohort failed: ${created.code}`)

  const added = await addDraftCohortMembers(db, {
    cohortId,
    members: members.map((m) => ({
      accountId: m.accountId,
      priorData: m.priorData ?? true,
      isCanary: m.isCanary ?? true,
      platform: m.platform ?? 'ios',
      appBuild: m.appBuild ?? '1.61.0+1',
    })),
    now,
  })
  if (!added.ok) throw new Error(`add members failed: ${added.code}`)

  const frozen = await freezeCohort(db, { cohortId, now })
  if (!frozen.ok) throw new Error(`freeze cohort failed: ${frozen.code}`)

  const stateRow = d1.db
    .prepare('SELECT state_version FROM continuity_rollout_state WHERE id = 1')
    .get() as { state_version: number }
  const expanded = await expandRolloutToCohort(db, {
    cohortId,
    expectedStateVersion: stateRow.state_version,
    confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
    now,
  })
  if (!expanded.ok) throw new Error(`expand failed: ${expanded.code}`)

  return cohortId
}

const stageAttempt = async (
  env: ContinuityEnv,
  params: {
    accountId: string
    keyEpoch?: number
    platform?: ContinuityPlatform
    appBuild?: string
    deviceMode?: 'returning_device' | 'clean_device_restore'
    idempotencyKey?: string
    attemptTimeoutMs?: number
    now: number
  }
): Promise<StagedAttempt> => {
  const res = await stageMigrationStart(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    idempotencyKey: params.idempotencyKey ?? `stage-${params.now}`,
    deviceMode: params.deviceMode ?? 'returning_device',
    targetKeyEpoch: params.keyEpoch ?? 1,
    platform: params.platform,
    appBuild: params.appBuild,
    attemptTimeoutMs: params.attemptTimeoutMs ?? 60_000,
    now: params.now,
  })
  if (!res.ok) throw new Error(`stageMigrationStart failed: ${res.code}`)
  return res
}

const openRecoveryAttempt = async (
  env: ContinuityEnv,
  params: {
    accountId: string
    keyEpoch?: number
    platform?: ContinuityPlatform
    appBuild?: string
    deviceMode?: 'returning_device' | 'clean_device_restore'
    idempotencyKey: string
    attemptTimeoutMs?: number
    now: number
  }
): Promise<RecoveryAttempt> => {
  const res = await beginRecoveryVerificationAttempt(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    idempotencyKey: params.idempotencyKey,
    deviceMode: params.deviceMode ?? 'returning_device',
    targetKeyEpoch: params.keyEpoch ?? 1,
    platform: params.platform,
    appBuild: params.appBuild,
    attemptTimeoutMs: params.attemptTimeoutMs ?? 60_000,
    now: params.now,
  })
  if (!res.ok)
    throw new Error(`beginRecoveryVerificationAttempt failed: ${res.code}`)
  return res
}

const evaluateGap = async (
  d1: MemoryD1 & D1Database,
  params: {
    accountId: string
    sourceAttemptId: string
    destAttemptId: string
    now: number
  }
) => {
  const db = continuityDb(d1)
  const built = buildRecoveryGapBatchStatements(db, {
    accountId: params.accountId,
    sourceAttemptId: params.sourceAttemptId,
    destAttemptId: params.destAttemptId,
  })
  if (!built.ok) {
    throw new Error(`buildRecoveryGapBatchStatements failed: ${built.reason}`)
  }
  const batchResult = await db.batch(built.statements)
  return {
    built,
    batchResult,
    eligibility: validateRecoveryGapBatchResult(params, batchResult),
  }
}

const createGuardedGapScenario = async (
  d1: MemoryD1 & D1Database,
  env: ContinuityEnv,
  params: {
    seed: number
    skippedCount: number
    priorData?: boolean
    platform?: ContinuityPlatform
    keyEpoch?: number
    useSweepTimeout?: boolean
    appBuilds?: string[]
  }
) => {
  const accountId = syntheticId(0x21, params.seed)
  const sessionId = syntheticId(0x31, params.seed)
  const platform = params.platform ?? 'ios'
  const keyEpoch = params.keyEpoch ?? 1
  const priorData = params.priorData ?? true

  seedAccountWithProof(d1, { accountId, seed: params.seed, keyEpoch })
  const auth = seedSession(d1, {
    accountId,
    sessionId,
    seed: params.seed,
    platform,
    keyEpoch,
  })
  const cohortMembers = [
    { accountId, priorData, isCanary: true, platform, appBuild: '1.61.0+1' },
  ]
  if (!priorData) {
    // Stage 1 requires at least one prior-data canary member before expansion.
    const canaryAcct = syntheticId(0x2f, params.seed + 9_000)
    seedAccountWithProof(d1, {
      accountId: canaryAcct,
      seed: params.seed + 9_000,
      keyEpoch,
    })
    cohortMembers.push({
      accountId: canaryAcct,
      priorData: true,
      isCanary: true,
      platform,
      appBuild: '1.61.0+1',
    })
  }
  await setupActiveCohort(d1, cohortMembers)

  let t = BASE_TIME + 1_000
  const source = await stageAttempt(env, {
    accountId,
    keyEpoch,
    platform,
    appBuild: params.appBuilds?.[0] ?? '1.61.0+1',
    idempotencyKey: `stage-src-${params.seed}`,
    attemptTimeoutMs: 60_000,
    now: t,
  })

  const skipped: RecoveryAttempt[] = []
  for (let i = 0; i < params.skippedCount; i++) {
    t += 70_000
    if (params.useSweepTimeout) {
      const swept = await sweepTimedOutAttempts(env, { now: t - 5_000 })
      expect(swept.ok).toBe(true)
    }
    const rec = await openRecoveryAttempt(env, {
      accountId,
      keyEpoch,
      platform,
      appBuild: params.appBuilds?.[i + 1] ?? '1.61.0+1',
      idempotencyKey: `rec-skip-${params.seed}-${i + 1}`,
      attemptTimeoutMs: 60_000,
      now: t,
    })
    skipped.push(rec)
  }

  t += 70_000
  if (params.useSweepTimeout) {
    const swept = await sweepTimedOutAttempts(env, { now: t - 5_000 })
    expect(swept.ok).toBe(true)
  }
  const dest = await openRecoveryAttempt(env, {
    accountId,
    keyEpoch,
    platform,
    appBuild: params.appBuilds?.[params.skippedCount + 1] ?? '1.61.0+1',
    idempotencyKey: `rec-dest-${params.seed}`,
    attemptTimeoutMs: 60_000,
    now: t,
  })

  return {
    accountId,
    sessionId,
    auth,
    source,
    skipped,
    dest,
    now: t + 5_000,
  }
}

const snapshotTableCounts = (d1: MemoryD1) => ({
  attempts: (
    d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_attempts').get() as {
      n: number
    }
  ).n,
  evidence: (
    d1.db
      .prepare('SELECT COUNT(*) AS n FROM continuity_recovery_evidence')
      .get() as { n: number }
  ).n,
  probes: (
    d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_probes').get() as {
      n: number
    }
  ).n,
  observations: (
    d1.db
      .prepare('SELECT COUNT(*) AS n FROM continuity_observations')
      .get() as { n: number }
  ).n,
  incidents: (
    d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_incidents').get() as {
      n: number
    }
  ).n,
})

describe('continuity recoveryGap bounded batch builder and pure validator', () => {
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

  describe('valid guard-created gaps, composition, bounds, and read-only guarantees', () => {
    it('accepts valid gap of 1 expired unused recovery attempt via guard auto-expiry and sweepTimedOutAttempts, and leaves existing adjacent-only recoveryAuthority unchanged', async () => {
      const scenario = await createGuardedGapScenario(d1, env, {
        seed: 1,
        skippedCount: 1,
      })

      const countsBefore = snapshotTableCounts(d1)
      const { built, batchResult, eligibility } = await evaluateGap(d1, {
        accountId: scenario.accountId,
        sourceAttemptId: scenario.source.attemptId,
        destAttemptId: scenario.dest.attemptId,
        now: scenario.now,
      })

      expect(eligibility).toEqual({
        eligible: true,
        skippedAttemptIds: [scenario.skipped[0]!.attemptId],
      })
      expect(Object.keys(eligibility).sort()).toEqual([
        'eligible',
        'skippedAttemptIds',
      ])
      expect(Object.isFrozen(eligibility)).toBe(true)
      if (eligibility.eligible) {
        expect(Object.isFrozen(eligibility.skippedAttemptIds)).toBe(true)
      }

      // Strictly read-only: zero rows created, updated, or backfilled.
      expect(snapshotTableCounts(d1)).toEqual(countsBefore)

      // Parameter count well under Cloudflare D1's 100-param cap.
      for (const stmt of built.statements) {
        const compiled = stmt.toSQL()
        const plan = d1.db
          .prepare('EXPLAIN QUERY PLAN ' + compiled.sql)
          .all(...(compiled.params as SQLInputValue[]))
        expect(plan.map((step) => step.detail)).not.toContainEqual(
          expect.stringMatching(/^SCAN continuity_attempts\b/)
        )
        expect(compiled.sql.trim().toUpperCase().startsWith('SELECT')).toBe(
          true
        )
        expect(compiled.params.length).toBeLessThanOrEqual(
          CONTINUITY_RECOVERY_GAP_MAX_D1_PARAMS
        )
        expect(compiled.params.length).toBeLessThan(20)
      }

      // No secret tokens (challenge, probeObjectToken, idempotencyKey) in
      // window rows or eligibility result.
      const serialized = JSON.stringify({ batchResult, eligibility })
      for (const att of [
        scenario.source,
        ...scenario.skipped,
        scenario.dest,
      ]) {
        expect(serialized).not.toContain(att.challenge)
        expect(serialized).not.toContain(att.probeObjectToken)
      }
      expect(JSON.stringify(eligibility)).not.toContain(scenario.accountId)

      // Existing adjacent-only authority remains completely unchanged (stale_attempt).
      const authorityRes = await authorizeRecoveryBaselineHandoff(
        env,
        scenario.auth,
        {
          accountId: scenario.accountId,
          migrationVersion: V2,
          sessionId: scenario.sessionId,
          source: {
            attemptId: scenario.source.attemptId,
            challenge: scenario.source.challenge,
            probeObjectToken: scenario.source.probeObjectToken,
          },
          destination: {
            attemptId: scenario.dest.attemptId,
            challenge: scenario.dest.challenge,
            probeObjectToken: scenario.dest.probeObjectToken,
          },
          deviceMode: 'returning_device',
          targetKeyEpoch: 1,
          targetKeyGeneration: 1,
        },
        { now: scenario.now }
      )
      expect(authorityRes).toEqual({ authorized: false, code: 'stale_attempt' })

      // Also verify sweepTimedOutAttempts path produces an identical valid gap.
      const d1Sweep = makeMemoryD1()
      const envSweep: ContinuityEnv = { ACCOUNTS_DB: d1Sweep }
      const sweptScenario = await createGuardedGapScenario(d1Sweep, envSweep, {
        seed: 2,
        skippedCount: 1,
        useSweepTimeout: true,
      })
      const sweptRes = await evaluateGap(d1Sweep, {
        accountId: sweptScenario.accountId,
        sourceAttemptId: sweptScenario.source.attemptId,
        destAttemptId: sweptScenario.dest.attemptId,
        now: sweptScenario.now,
      })
      expect(sweptRes.eligibility).toEqual({
        eligible: true,
        skippedAttemptIds: [sweptScenario.skipped[0]!.attemptId],
      })
    })

    it('accepts exact upper boundary of 8 skipped attempts in strict attemptNumber order and rejects 9 skipped attempts', async () => {
      const valid8 = await createGuardedGapScenario(d1, env, {
        seed: 10,
        skippedCount: CONTINUITY_RECOVERY_GAP_MAX_SKIPPED,
      })
      expect(valid8.skipped).toHaveLength(8)

      const res8 = await evaluateGap(d1, {
        accountId: valid8.accountId,
        sourceAttemptId: valid8.source.attemptId,
        destAttemptId: valid8.dest.attemptId,
        now: valid8.now,
      })
      expect(res8.batchResult[1]).toHaveLength(
        CONTINUITY_RECOVERY_GAP_MAX_WINDOW_ROWS
      )
      expect(res8.eligibility).toEqual({
        eligible: true,
        skippedAttemptIds: valid8.skipped.map((a) => a.attemptId),
      })

      // 9 skipped attempts MUST be rejected and strictly bounded by LIMIT 11.
      const d1Nine = makeMemoryD1()
      const envNine: ContinuityEnv = { ACCOUNTS_DB: d1Nine }
      const invalid9 = await createGuardedGapScenario(d1Nine, envNine, {
        seed: 11,
        skippedCount: 9,
      })
      const res9 = await evaluateGap(d1Nine, {
        accountId: invalid9.accountId,
        sourceAttemptId: invalid9.source.attemptId,
        destAttemptId: invalid9.dest.attemptId,
        now: invalid9.now,
      })
      expect(res9.batchResult[1]).toHaveLength(
        CONTINUITY_RECOVERY_GAP_QUERY_LIMIT
      )
      expect(res9.eligibility).toEqual({
        eligible: false,
        reason: 'gap_too_large',
      })

      // Even a 15-attempt gap only loads LIMIT 11 rows from D1 and rejects.
      const d1Fifteen = makeMemoryD1()
      const envFifteen: ContinuityEnv = { ACCOUNTS_DB: d1Fifteen }
      const invalid15 = await createGuardedGapScenario(d1Fifteen, envFifteen, {
        seed: 12,
        skippedCount: 15,
      })
      const res15 = await evaluateGap(d1Fifteen, {
        accountId: invalid15.accountId,
        sourceAttemptId: invalid15.source.attemptId,
        destAttemptId: invalid15.dest.attemptId,
        now: invalid15.now,
      })
      expect(res15.batchResult[1]).toHaveLength(
        CONTINUITY_RECOVERY_GAP_QUERY_LIMIT
      )
      expect(res15.eligibility).toEqual({
        eligible: false,
        reason: 'gap_too_large',
      })
    })

    it('composes cleanly inside the same single atomic db.batch([...]) alongside authority queries', async () => {
      const scenario = await createGuardedGapScenario(d1, env, {
        seed: 15,
        skippedCount: 2,
        priorData: false,
        appBuilds: ['1.61.0+1', '1.61.1+2', '1.61.2+3', '1.62.0+4'],
      })

      // Advance dest to 'verifying' via fresh v2 login (allowed on dest).
      const loginDest = await observeFreshV2Login(env, {
        migrationVersion: V2,
        accountId: scenario.accountId,
        attemptId: scenario.dest.attemptId,
        dedupKey: 'dest-login-1',
        outcome: 'passed',
        observedProtocolVersion: 2,
        observedKeyEpoch: 1,
        freshSignIn: true,
        now: scenario.now - 1_000,
      })
      expect(loginDest.ok).toBe(true)

      const db = continuityDb(d1)
      const built = buildRecoveryGapBatchStatements(db, {
        accountId: scenario.accountId,
        sourceAttemptId: scenario.source.attemptId,
        destAttemptId: scenario.dest.attemptId,
      })
      expect(built.ok).toBe(true)
      if (!built.ok) return

      const [accountRows, proofRows, sessionRows, gapSummary, gapWindow] =
        await db.batch([
          db
            .select({ id: accounts.id, keyEpoch: accounts.keyEpoch })
            .from(accounts)
            .where(eq(accounts.id, scenario.accountId)),
          db
            .select({ generation: accountProofs.generation })
            .from(accountProofs)
            .where(eq(accountProofs.accountId, scenario.accountId)),
          db
            .select({ id: accountSessions.id })
            .from(accountSessions)
            .where(eq(accountSessions.id, scenario.sessionId)),
          ...built.statements,
        ])

      expect(accountRows).toHaveLength(1)
      expect(proofRows).toHaveLength(1)
      expect(sessionRows).toHaveLength(1)

      const eligibility = validateRecoveryGapBatchResult(
        {
          accountId: scenario.accountId,
          sourceAttemptId: scenario.source.attemptId,
          destAttemptId: scenario.dest.attemptId,
          now: scenario.now,
        },
        [gapSummary, gapWindow]
      )
      expect(eligibility).toEqual({
        eligible: true,
        skippedAttemptIds: scenario.skipped.map((a) => a.attemptId),
      })
    })

    it('supports earlier attempts before source, early-failed source, exact boundary timestamps, and remediated incidents on source (not skipped)', async () => {
      const accountId = syntheticId(0x22, 20)
      seedAccountWithProof(d1, { accountId, seed: 20, keyEpoch: 2 })
      await setupActiveCohort(d1, [
        { accountId, priorData: true, isCanary: true, platform: 'android' },
      ])

      // Attempt #1 fails early via observeReadRevisions; attempt #2 is source
      // and fails early with an incident on #2 that gets remediated before #3.
      const att1 = await stageAttempt(env, {
        accountId,
        keyEpoch: 2,
        platform: 'android',
        idempotencyKey: 'hist-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 1_000,
      })
      await sweepTimedOutAttempts(env, { now: att1.deadlineAt })

      const source = await openRecoveryAttempt(env, {
        accountId,
        keyEpoch: 2,
        platform: 'android',
        idempotencyKey: 'src-2',
        attemptTimeoutMs: 60_000,
        now: att1.deadlineAt + 1_000,
      })
      const inc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'source_loss',
        dedupKey: `${source.attemptId}:manual`,
        accountId,
        attemptId: source.attemptId,
        now: att1.deadlineAt + 2_000,
      })
      expect(inc.ok).toBe(true)
      if (!inc.ok) return

      const db = continuityDb(d1)
      await acknowledgeIncident(db, {
        incidentNumber: inc.incidentNumber,
        acknowledgedCode: 'ack_src',
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
        now: att1.deadlineAt + 3_000,
      })
      await recordRemediation(db, {
        incidentNumber: inc.incidentNumber,
        remediationCode: 'fix_src',
        fixedAppBuild: '1.61.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: att1.deadlineAt + 4_000,
      })

      // Skipped attempt #3 opens before source.deadlineAt (because source failed early!),
      // then expires unused at exact deadlineAt when dest #4 opens at that exact ms.
      const skipped1 = await openRecoveryAttempt(env, {
        accountId,
        keyEpoch: 2,
        platform: 'android',
        idempotencyKey: 'skip-3',
        attemptTimeoutMs: 60_000,
        now: att1.deadlineAt + 5_000,
      })
      const dest = await openRecoveryAttempt(env, {
        accountId,
        keyEpoch: 2,
        platform: 'android',
        idempotencyKey: 'dest-4',
        attemptTimeoutMs: 60_000,
        now: skipped1.deadlineAt,
      })

      // Exact boundary now === skipped1.deadlineAt === dest.startedAt -> eligible!
      const res = await evaluateGap(d1, {
        accountId,
        sourceAttemptId: source.attemptId,
        destAttemptId: dest.attemptId,
        now: skipped1.deadlineAt,
      })
      expect(res.eligibility).toEqual({
        eligible: true,
        skippedAttemptIds: [skipped1.attemptId],
      })
      // Window query excluded earlier historical attempt #1 (only returned #2, #3, #4).
      expect(res.batchResult[1]).toHaveLength(3)
    })
  })

  describe('0016 continuity_recovery_evidence enforcement (missing, pre-0016, marked, and post-pruning)', () => {
    it('rejects skipped attempt when probe was created and even AFTER the probe tombstone is pruned via cleanupExpiredContinuityProbes', async () => {
      const accountId = syntheticId(0x23, 30)
      const sessionId = syntheticId(0x33, 30)
      seedAccountWithProof(d1, { accountId, seed: 30, keyEpoch: 1 })
      const auth = seedSession(d1, {
        accountId,
        sessionId,
        seed: 30,
        platform: 'ios',
        keyEpoch: 1,
      })
      await setupActiveCohort(d1, [
        { accountId, priorData: true, isCanary: true, platform: 'ios' },
      ])

      const source = await stageAttempt(env, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'prune-src',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 1_000,
      })
      const skipped = await openRecoveryAttempt(env, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'prune-skip',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 70_000,
      })

      // Create an isolated probe on skipped attempt B (0016 trigger latches probe_created = 1).
      const putRes = await putContinuityProbe(env, auth, {
        migrationVersion: V2,
        attemptId: skipped.attemptId,
        challenge: skipped.challenge,
        probeObjectToken: skipped.probeObjectToken,
        blob: syntheticCiphertext(64, 7),
        now: BASE_TIME + 75_000,
      })
      expect(putRes.ok).toBe(true)
      if (!putRes.ok) return

      // Delete the probe cleanly.
      const delRes = await deleteContinuityProbe(env, auth, {
        migrationVersion: V2,
        attemptId: skipped.attemptId,
        challenge: skipped.challenge,
        probeObjectToken: skipped.probeObjectToken,
        objectGeneration: putRes.objectGeneration,
        now: BASE_TIME + 80_000,
      })
      expect(delRes.ok).toBe(true)

      // Expire skipped B and open dest C.
      const dest = await openRecoveryAttempt(env, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'prune-dest',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 140_000,
      })

      // Before pruning: rejected due to existing probe tombstone.
      const beforePrune = await evaluateGap(d1, {
        accountId,
        sourceAttemptId: source.attemptId,
        destAttemptId: dest.attemptId,
        now: BASE_TIME + 145_000,
      })
      expect(beforePrune.eligibility).toEqual({
        eligible: false,
        reason: 'skipped_attempt_has_probe',
      })

      // Prune the probe tombstone completely (so continuity_probes has 0 rows for skipped B).
      const pruneNow =
        BASE_TIME +
        140_000 +
        CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs +
        10_000
      const cleanup = await cleanupExpiredContinuityProbes(env, {
        now: pruneNow,
        tombstoneRetentionMs:
          CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs,
      })
      expect(cleanup.ok).toBe(true)
      if (!cleanup.ok) return
      expect(cleanup.tombstonesPruned).toBe(1)

      const remainingProbes = d1.db
        .prepare('SELECT COUNT(*) AS n FROM continuity_probes WHERE attempt_id = ?')
        .get(skipped.attemptId) as { n: number }
      expect(remainingProbes.n).toBe(0)

      // Open a fresh live dest C2 after pruneNow so dest is unexpired at pruneNow + 1_000.
      const destAfterPrune = await openRecoveryAttempt(env, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'prune-dest-2',
        attemptTimeoutMs: 60_000,
        now: pruneNow + 1_000,
      })

      // Even though continuity_probes has 0 rows for skipped B, 0016 evidence
      // kept probe_created = 1 -> STILL REJECTED!
      const afterPrune = await evaluateGap(d1, {
        accountId,
        sourceAttemptId: source.attemptId,
        destAttemptId: destAfterPrune.attemptId,
        now: pruneNow + 2_000,
      })
      expect(afterPrune.eligibility).toEqual({
        eligible: false,
        reason: 'recovery_evidence_marked',
      })
    })

    it('rejects skipped attempt when 0016 verification_started is latched to 1 even with probe_created = 0 and untouched attempt row', async () => {
      const scenario = await createGuardedGapScenario(d1, env, {
        seed: 31,
        skippedCount: 1,
      })

      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET verification_started = 1 WHERE attempt_id = ?'
        )
        .run(scenario.skipped[0]!.attemptId)

      const res = await evaluateGap(d1, {
        accountId: scenario.accountId,
        sourceAttemptId: scenario.source.attemptId,
        destAttemptId: scenario.dest.attemptId,
        now: scenario.now,
      })
      expect(res.eligibility).toEqual({
        eligible: false,
        reason: 'recovery_evidence_marked',
      })
    })

    it('rejects pre-0016 skipped attempts with missing evidence (upgraded 0000..0015 -> 0016) and never backfills or inserts rows', async () => {
      const migrationFiles = readdirSync(MIGRATIONS_DIR)
        .filter((name) => name.endsWith('.sql'))
        .sort()
      const pre0016Files = migrationFiles.filter((name) => name < '0016_')
      const mig0016File = migrationFiles.find((name) => name.startsWith('0016_'))
      if (!mig0016File) throw new Error('missing 0016 migration file')

      const rawDb = new DatabaseSync(':memory:')
      rawDb.exec('PRAGMA foreign_keys = ON')
      for (const file of pre0016Files) {
        rawDb.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
      }

      const upgradedD1 = wrapRawDb(rawDb)
      const upgradedEnv: ContinuityEnv = { ACCOUNTS_DB: upgradedD1 }

      const accountId = syntheticId(0x24, 32)
      seedAccountWithProof(upgradedD1, { accountId, seed: 32, keyEpoch: 1 })
      await setupActiveCohort(upgradedD1, [
        { accountId, priorData: true, isCanary: true, platform: 'ios' },
      ])

      // Create A (source) and B1 (pre-0016 recovery attempt) BEFORE 0016 exists.
      const source = await stageAttempt(upgradedEnv, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'pre16-src',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 1_000,
      })
      const pre0016Skipped = await openRecoveryAttempt(upgradedEnv, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'pre16-b1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 70_000,
      })

      // Apply migration 0016 now (never backfills pre-0016 rows).
      rawDb.exec(readFileSync(join(MIGRATIONS_DIR, mig0016File), 'utf8'))

      // Open post-0016 B2 (tracked 0/0) and C (dest), expiring B1 and B2 unused.
      const post0016Skipped = await openRecoveryAttempt(upgradedEnv, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'post16-b2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 140_000,
      })
      const dest = await openRecoveryAttempt(upgradedEnv, {
        accountId,
        keyEpoch: 1,
        idempotencyKey: 'post16-c',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 210_000,
      })

      // Verify B1 has no evidence row while B2 and C do.
      expect(
        rawDb
          .prepare(
            'SELECT * FROM continuity_recovery_evidence WHERE attempt_id = ?'
          )
          .get(pre0016Skipped.attemptId)
      ).toBeUndefined()
      expect(
        rawDb
          .prepare(
            'SELECT * FROM continuity_recovery_evidence WHERE attempt_id = ?'
          )
          .get(post0016Skipped.attemptId)
      ).toEqual({
        attempt_id: post0016Skipped.attemptId,
        probe_created: 0,
        verification_started: 0,
      })

      const countsBefore = snapshotTableCounts(upgradedD1)

      // Missing pre-0016 evidence on B1 MUST fail closed as missing_recovery_evidence.
      const res = await evaluateGap(upgradedD1, {
        accountId,
        sourceAttemptId: source.attemptId,
        destAttemptId: dest.attemptId,
        now: BASE_TIME + 215_000,
      })
      expect(res.eligibility).toEqual({
        eligible: false,
        reason: 'missing_recovery_evidence',
      })

      // Must NEVER insert or backfill continuity_recovery_evidence!
      expect(snapshotTableCounts(upgradedD1)).toEqual(countsBefore)
      expect(
        rawDb
          .prepare(
            'SELECT * FROM continuity_recovery_evidence WHERE attempt_id = ?'
          )
          .get(pre0016Skipped.attemptId)
      ).toBeUndefined()

      // Meanwhile, using pre-0016 B1 as source baseline to C (skipping only post-0016 B2)
      // IS eligible because only skipped attempts require 0016 evidence!
      const resFromB1 = await evaluateGap(upgradedD1, {
        accountId,
        sourceAttemptId: pre0016Skipped.attemptId,
        destAttemptId: dest.attemptId,
        now: BASE_TIME + 215_000,
      })
      expect(resFromB1.eligibility).toEqual({
        eligible: true,
        skippedAttemptIds: [post0016Skipped.attemptId],
      })
    })
  })

  describe('non-eligible attempts, touched observation fields, observations, and linked incidents', () => {
    it('rejects adjacent attempts (0 skipped), reversed endpoints, attempts after dest, and non-recovery stageMigrationStart retries', async () => {
      // 0 skipped (adjacent A -> B) -> no_gap
      const adj = await createGuardedGapScenario(d1, env, {
        seed: 40,
        skippedCount: 0,
      })
      expect(
        (
          await evaluateGap(d1, {
            accountId: adj.accountId,
            sourceAttemptId: adj.source.attemptId,
            destAttemptId: adj.dest.attemptId,
            now: adj.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'no_gap' })

      // Reversed (dest -> source) -> rejected (attempts #2, #3 exist after dest=#1)
      const d1Rev = makeMemoryD1()
      const envRev: ContinuityEnv = { ACCOUNTS_DB: d1Rev }
      const revScenario = await createGuardedGapScenario(d1Rev, envRev, {
        seed: 41,
        skippedCount: 1,
      })
      expect(
        (
          await evaluateGap(d1Rev, {
            accountId: revScenario.accountId,
            sourceAttemptId: revScenario.dest.attemptId,
            destAttemptId: revScenario.source.attemptId,
            now: revScenario.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'attempt_after_destination' })

      // Newer attempt after dest -> attempt_after_destination
      const newer = await openRecoveryAttempt(envRev, {
        accountId: revScenario.accountId,
        keyEpoch: 1,
        idempotencyKey: 'newer-after-dest',
        attemptTimeoutMs: 60_000,
        now: revScenario.dest.deadlineAt + 1_000,
      })
      expect(newer.attemptNumber).toBe(revScenario.dest.attemptNumber + 1)
      expect(
        (
          await evaluateGap(d1Rev, {
            accountId: revScenario.accountId,
            sourceAttemptId: revScenario.source.attemptId,
            destAttemptId: revScenario.dest.attemptId,
            now: revScenario.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'attempt_after_destination' })

      // Non-recovery retry created via stageMigrationStart (is_recovery = 0) -> rejected
      const d1Stage = makeMemoryD1()
      const envStage: ContinuityEnv = { ACCOUNTS_DB: d1Stage }
      const acctStage = syntheticId(0x25, 42)
      seedAccountWithProof(d1Stage, { accountId: acctStage, seed: 42 })
      await setupActiveCohort(d1Stage, [{ accountId: acctStage }])
      const src = await stageAttempt(envStage, {
        accountId: acctStage,
        idempotencyKey: 'st-1',
        now: BASE_TIME + 1_000,
      })
      await stageAttempt(envStage, {
        accountId: acctStage,
        idempotencyKey: 'st-2',
        now: BASE_TIME + 70_000,
      })
      const dst = await openRecoveryAttempt(envStage, {
        accountId: acctStage,
        idempotencyKey: 'rec-3',
        now: BASE_TIME + 140_000,
      })
      expect(
        (
          await evaluateGap(d1Stage, {
            accountId: acctStage,
            sourceAttemptId: src.attemptId,
            destAttemptId: dst.attemptId,
            now: BASE_TIME + 145_000,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_not_eligible' })
    })

    it('pauses globally without changing an unrelated live attempt on account mismatch', async () => {
      const { dest, now } = await createGuardedGapScenario(d1, env, {
        seed: 190,
        skippedCount: 1,
      })
      const current = () =>
        d1.db
          .prepare(
            `SELECT a.status, a.failure_code, m.outcome, m.had_incident
             FROM continuity_attempts a
             JOIN continuity_assignments m ON a.assignment_id = m.id
             WHERE a.id = ?`
          )
          .get(dest.attemptId)
      const before = current()
      expect(before).toMatchObject({ status: 'started' })
      const input = {
        migrationVersion: V2,
        incidentClass: 'lockout',
        summaryCode: 'confirmed_lockout',
        dedupKey: 'ops-lockout-1',
        accountId: syntheticId(0x21, 191),
        attemptId: dest.attemptId,
        cohortId: 'wrong-cohort',
        now,
      } as const
      expect(await recordConfirmedIncident(env, input)).toMatchObject({
        ok: true,
        rolloutStatus: 'paused',
        verificationAndRecoveryOpen: true,
        alert: { cohortId: 'unscoped' },
      })
      expect(await recordConfirmedIncident(env, input)).toMatchObject({
        ok: true,
        deduplicated: true,
        stickyIncidentTotal: 1,
      })
      expect(current()).toEqual(before)
    })

    it.each([
      'post-timeout',
      'account',
      'clock-skew',
      'attempt-only',
      'wrong-account',
    ] as const)(
      'keeps an opaque incident associated with a skipped attempt after remediation (%s)',
      async (kind) => {
        const accountId = syntheticId(0x26, 101)
        seedAccountWithProof(d1, { accountId, seed: 101 })
        await setupActiveCohort(d1, [{ accountId }])
        const source = await stageAttempt(env, {
          accountId,
          idempotencyKey: 'source-1',
          now: BASE_TIME + 1_000,
        })
        const start = source.deadlineAt + 1_000
        const skipped = await openRecoveryAttempt(env, {
          accountId,
          idempotencyKey: 'recovery-2',
          now: start,
        })
        if (kind !== 'account')
          await sweepTimedOutAttempts(env, { now: skipped.deadlineAt })
        const incident = await recordConfirmedIncident(env, {
          migrationVersion: V2,
          incidentClass: 'data_loss',
          summaryCode: 'confirmed_loss',
          dedupKey: 'ops-loss-1',
          ...(kind === 'attempt-only'
            ? { cohortId: 'wrong-cohort' }
            : kind === 'wrong-account'
              ? { accountId: syntheticId(0x26, 102), cohortId: 'wrong-cohort' }
              : { accountId }),
          ...(kind === 'account' ? {} : { attemptId: skipped.attemptId }),
          now: kind === 'clock-skew' ? start - 1 : kind === 'account' ? start : skipped.deadlineAt + 1,
        })
        if (!incident.ok) throw new Error('Failed to record incident')
        const db = continuityDb(d1)
        await acknowledgeIncident(db, {
          incidentNumber: incident.incidentNumber,
          acknowledgedCode: 'ack_loss',
          confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
          now: skipped.deadlineAt + 2,
        })
        await recordRemediation(db, {
          incidentNumber: incident.incidentNumber,
          remediationCode: 'fix_loss',
          fixedAppBuild: '1.61.0+1',
          confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
          now: skipped.deadlineAt + 3,
        })
        const dest = await openRecoveryAttempt(env, {
          accountId,
          idempotencyKey: 'recovery-3',
          now: skipped.deadlineAt + 4,
        })
        const { eligibility } = await evaluateGap(d1, {
          accountId,
          sourceAttemptId: source.attemptId,
          destAttemptId: dest.attemptId,
          now: skipped.deadlineAt + 5,
        })
        expect(eligibility).toEqual({
          eligible: false,
          reason: 'skipped_attempt_has_incident',
        })
        const row = d1.db
          .prepare(
            'SELECT cohort_id, assignment_id FROM continuity_incidents WHERE id = ?'
          )
          .get(incident.incidentNumber)
        expect(row).toMatchObject(
          kind === 'wrong-account'
            ? { cohort_id: 'unscoped', assignment_id: null }
            : { cohort_id: 'stage-1', assignment_id: expect.any(Number) }
        )
      }
    )

    it('rejects skipped attempt with fresh v2 login attempt (passed or failed), observation, or linked incident', async () => {
      // 1. Fresh v2 login FAILED (1 failure, before lockout) then timed out
      const d1LoginFail = makeMemoryD1()
      const envLoginFail: ContinuityEnv = { ACCOUNTS_DB: d1LoginFail }
      const acct1 = syntheticId(0x26, 50)
      seedAccountWithProof(d1LoginFail, { accountId: acct1, seed: 50 })
      await setupActiveCohort(d1LoginFail, [{ accountId: acct1 }])
      const src1 = await stageAttempt(envLoginFail, {
        accountId: acct1,
        idempotencyKey: 'lf-1',
        now: BASE_TIME + 1_000,
      })
      const skip1 = await openRecoveryAttempt(envLoginFail, {
        accountId: acct1,
        idempotencyKey: 'lf-2',
        now: BASE_TIME + 70_000,
      })
      const failObs = await observeFreshV2Login(envLoginFail, {
        migrationVersion: V2,
        accountId: acct1,
        attemptId: skip1.attemptId,
        dedupKey: 'lf-obs-1',
        outcome: 'failed',
        observedProtocolVersion: 2,
        observedKeyEpoch: 1,
        freshSignIn: true,
        now: BASE_TIME + 75_000,
      })
      expect(failObs.ok).toBe(true)
      const dst1 = await openRecoveryAttempt(envLoginFail, {
        accountId: acct1,
        idempotencyKey: 'lf-3',
        now: BASE_TIME + 140_000,
      })
      expect(
        (
          await evaluateGap(d1LoginFail, {
            accountId: acct1,
            sourceAttemptId: src1.attemptId,
            destAttemptId: dst1.attemptId,
            now: BASE_TIME + 145_000,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_touched' })

      // 2. Fresh v2 login PASSED then timed out
      const d1LoginPass = makeMemoryD1()
      const envLoginPass: ContinuityEnv = { ACCOUNTS_DB: d1LoginPass }
      const acct2 = syntheticId(0x26, 51)
      seedAccountWithProof(d1LoginPass, { accountId: acct2, seed: 51 })
      await setupActiveCohort(d1LoginPass, [{ accountId: acct2 }])
      const src2 = await stageAttempt(envLoginPass, {
        accountId: acct2,
        idempotencyKey: 'lp-1',
        now: BASE_TIME + 1_000,
      })
      const skip2 = await openRecoveryAttempt(envLoginPass, {
        accountId: acct2,
        idempotencyKey: 'lp-2',
        now: BASE_TIME + 70_000,
      })
      await observeFreshV2Login(envLoginPass, {
        migrationVersion: V2,
        accountId: acct2,
        attemptId: skip2.attemptId,
        dedupKey: 'lp-obs-1',
        outcome: 'passed',
        observedProtocolVersion: 2,
        observedKeyEpoch: 1,
        freshSignIn: true,
        now: BASE_TIME + 75_000,
      })
      const dst2 = await openRecoveryAttempt(envLoginPass, {
        accountId: acct2,
        idempotencyKey: 'lp-3',
        now: BASE_TIME + 140_000,
      })
      expect(
        (
          await evaluateGap(d1LoginPass, {
            accountId: acct2,
            sourceAttemptId: src2.attemptId,
            destAttemptId: dst2.attemptId,
            now: BASE_TIME + 145_000,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_touched' })

      // 3. Orphan observation linked to skipped attempt (attempt row untouched)
      const sObs = await createGuardedGapScenario(d1, env, {
        seed: 52,
        skippedCount: 1,
      })
      d1.db
        .prepare(
          `INSERT INTO continuity_observations (scope_key, observation_kind, dedup_key, outcome, created_at)
           VALUES (?, 'fresh_v2_login', 'orphan-obs', 'failed', ?)`
        )
        .run(`attempt:${sObs.skipped[0]!.attemptId}`, BASE_TIME + 75_000)
      expect(
        (
          await evaluateGap(d1, {
            accountId: sObs.accountId,
            sourceAttemptId: sObs.source.attemptId,
            destAttemptId: sObs.dest.attemptId,
            now: sObs.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_has_observation' })

      // 4. Incident linked to skipped attempt via dedup_key (even with untouched attempt row)
      const d1Inc = makeMemoryD1()
      const envInc: ContinuityEnv = { ACCOUNTS_DB: d1Inc }
      const sInc = await createGuardedGapScenario(d1Inc, envInc, {
        seed: 53,
        skippedCount: 1,
      })
      await recordConfirmedIncident(envInc, {
        migrationVersion: V2,
        incidentClass: 'lockout',
        summaryCode: 'linked_skip_lockout',
        dedupKey: `${sInc.skipped[0]!.attemptId}:lockout_threshold`,
        accountId: sInc.accountId,
        attemptId: sInc.skipped[0]!.attemptId,
        now: sInc.now - 1_000,
      })
      expect(
        (
          await evaluateGap(d1Inc, {
            accountId: sInc.accountId,
            sourceAttemptId: sInc.source.attemptId,
            destAttemptId: sInc.dest.attemptId,
            now: sInc.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_has_incident' })

      // 5. Skipped attempt failed via observeReadRevisions (status = 'failed')
      const d1Rev = makeMemoryD1()
      const envRev: ContinuityEnv = { ACCOUNTS_DB: d1Rev }
      const acctRev = syntheticId(0x26, 54)
      seedAccountWithProof(d1Rev, { accountId: acctRev, seed: 54 })
      await setupActiveCohort(d1Rev, [{ accountId: acctRev }])
      const srcRev = await stageAttempt(envRev, {
        accountId: acctRev,
        idempotencyKey: 'rv-1',
        now: BASE_TIME + 1_000,
      })
      const skipRev = await openRecoveryAttempt(envRev, {
        accountId: acctRev,
        idempotencyKey: 'rv-2',
        now: BASE_TIME + 70_000,
      })
      await observeReadRevisions(envRev, {
        migrationVersion: V2,
        accountId: acctRev,
        attemptId: skipRev.attemptId,
        dedupKey: 'rv-obs',
        observedKeyEpoch: 1,
        expectedRevisionCount: 5,
        observedRevisionCount: 5,
        expectedRevisionSetMatched: true,
        generationMatched: true,
        checksumMatched: true,
        inventoryComplete: true,
        now: BASE_TIME + 75_000,
      })
      const dstRev = await openRecoveryAttempt(envRev, {
        accountId: acctRev,
        idempotencyKey: 'rv-3',
        now: BASE_TIME + 140_000,
      })
      expect(
        (
          await evaluateGap(d1Rev, {
            accountId: acctRev,
            sourceAttemptId: srcRev.attemptId,
            destAttemptId: dstRev.attemptId,
            now: BASE_TIME + 145_000,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_touched' })
    })

    it('rejects every single touched observation column/counter/null and non-eligible status/failureCode on a skipped attempt', async () => {
      const mutations: {
        label: string
        sql: string
        expectedReason: string
      }[] = [
        {
          label: 'probe_generation',
          sql: 'SET probe_generation = 1',
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'fresh_v2_login_status',
          sql: "SET fresh_v2_login_status = 'passed'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'fresh_v2_login_at',
          sql: `SET fresh_v2_login_at = ${BASE_TIME + 75_000}`,
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'failed_login_count',
          sql: 'SET failed_login_count = 1',
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'clean_recovery_proof_status',
          sql: "SET clean_recovery_proof_status = 'pending'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'clean_recovery_method',
          sql: "SET clean_recovery_method = 'recovery_key'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'clean_recovery_verified_at',
          sql: `SET clean_recovery_verified_at = ${BASE_TIME + 75_000}`,
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'read_revisions_status',
          sql: "SET read_revisions_status = 'passed'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'read_revisions_at',
          sql: `SET read_revisions_at = ${BASE_TIME + 75_000}`,
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'expected_revision_count',
          sql: 'SET expected_revision_count = 0',
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'observed_revision_count',
          sql: 'SET observed_revision_count = 0',
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'probe_write_status',
          sql: "SET probe_write_status = 'passed'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'probe_read_status',
          sql: "SET probe_read_status = 'passed'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'probe_delete_status',
          sql: "SET probe_delete_status = 'passed'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'probe_completed_at',
          sql: `SET probe_completed_at = ${BASE_TIME + 75_000}`,
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'membership_status',
          sql: "SET membership_status = 'passed'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'membership_checked_at',
          sql: `SET membership_checked_at = ${BASE_TIME + 75_000}`,
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'expected_membership_count',
          sql: 'SET expected_membership_count = 0',
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'observed_membership_count',
          sql: 'SET observed_membership_count = 0',
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'client_result_status',
          sql: "SET client_result_status = 'passed'",
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'client_result_at',
          sql: `SET client_result_at = ${BASE_TIME + 75_000}`,
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'last_observed_at',
          sql: `SET last_observed_at = ${BASE_TIME + 75_000}`,
          expectedReason: 'skipped_attempt_touched',
        },
        {
          label: 'status=failed',
          sql: "SET status = 'failed'",
          expectedReason: 'skipped_attempt_not_eligible',
        },
        {
          label: 'status=superseded',
          sql: "SET status = 'superseded'",
          expectedReason: 'skipped_attempt_not_eligible',
        },
        {
          label: 'status=verified',
          sql: "SET status = 'verified'",
          expectedReason: 'skipped_attempt_not_eligible',
        },
        {
          label: 'status=started',
          sql: "SET status = 'started'",
          expectedReason: 'skipped_attempt_not_eligible',
        },
        {
          label: 'failure_code=null',
          sql: 'SET failure_code = NULL',
          expectedReason: 'skipped_attempt_not_eligible',
        },
        {
          label: 'failure_code=other',
          sql: "SET failure_code = 'client_error'",
          expectedReason: 'skipped_attempt_not_eligible',
        },
        {
          label: 'is_retry=0',
          sql: 'SET is_retry = 0',
          expectedReason: 'skipped_attempt_not_eligible',
        },
      ]

      for (const [idx, m] of mutations.entries()) {
        const localD1 = makeMemoryD1()
        const localEnv: ContinuityEnv = { ACCOUNTS_DB: localD1 }
        const scenario = await createGuardedGapScenario(localD1, localEnv, {
          seed: 100 + idx,
          skippedCount: 1,
        })
        localD1.db
          .prepare(`UPDATE continuity_attempts ${m.sql} WHERE id = ?`)
          .run(scenario.skipped[0]!.attemptId)

        const res = await evaluateGap(localD1, {
          accountId: scenario.accountId,
          sourceAttemptId: scenario.source.attemptId,
          destAttemptId: scenario.dest.attemptId,
          now: scenario.now,
        })
        expect(res.eligibility, `mutation: ${m.label}`).toEqual({
          eligible: false,
          reason: m.expectedReason,
        })
      }
    })
  })

  describe('malformed numbering, duplicate/endpoint rows, metadata mismatches, timestamps, and raw SQLite coercion defenses', () => {
    it('rejects duplicate rows at source endpoint, dest endpoint, duplicate middle attempt_number, and missing attempt_number', async () => {
      // 1. Extra row sharing source.attempt_number
      const s1 = await createGuardedGapScenario(d1, env, {
        seed: 200,
        skippedCount: 1,
      })
      const srcRow = d1.db
        .prepare('SELECT * FROM continuity_attempts WHERE id = ?')
        .get(s1.source.attemptId) as Record<string, unknown>
      d1.db
        .prepare(
          `INSERT INTO continuity_attempts (
            id, assignment_id, account_id, cohort_id, migration_version, attempt_number,
            is_retry, is_recovery, device_mode, target_key_epoch, had_prior_data, platform,
            app_build, app_build_sort_key, idempotency_key, challenge, probe_object_token,
            status, started_at, deadline_at, completed_at, remediation_watermark
          ) VALUES (?, ?, ?, ?, 2, ?, 0, 0, 'returning_device', ?, ?, ?, ?, ?, ?, ?, ?, 'timed_out', ?, ?, ?, 0)`
        )
        .run(
          syntheticId(0x91, 1),
          srcRow.assignment_id as number,
          s1.accountId,
          srcRow.cohort_id as string,
          srcRow.attempt_number as number,
          srcRow.target_key_epoch as number,
          srcRow.had_prior_data as number,
          srcRow.platform as string,
          srcRow.app_build as string,
          srcRow.app_build_sort_key as string,
          'dup-src-idem-key',
          'dupSrcChallengeToken1234567890ab',
          'dupSrcProbeToken123456',
          srcRow.started_at as number,
          srcRow.deadline_at as number,
          srcRow.completed_at as number
        )
      expect(
        (
          await evaluateGap(d1, {
            accountId: s1.accountId,
            sourceAttemptId: s1.source.attemptId,
            destAttemptId: s1.dest.attemptId,
            now: s1.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'duplicate_or_extra_attempt' })

      // 2. Extra row sharing dest.attempt_number
      const d1DupDst = makeMemoryD1()
      const s2 = await createGuardedGapScenario(
        d1DupDst,
        { ACCOUNTS_DB: d1DupDst },
        { seed: 201, skippedCount: 1 }
      )
      const dstRow = d1DupDst.db
        .prepare('SELECT * FROM continuity_attempts WHERE id = ?')
        .get(s2.dest.attemptId) as Record<string, unknown>
      d1DupDst.db
        .prepare(
          `INSERT INTO continuity_attempts (
            id, assignment_id, account_id, cohort_id, migration_version, attempt_number,
            is_retry, is_recovery, device_mode, target_key_epoch, had_prior_data, platform,
            app_build, app_build_sort_key, idempotency_key, challenge, probe_object_token,
            status, started_at, deadline_at, remediation_watermark
          ) VALUES (?, ?, ?, ?, 2, ?, 1, 1, 'returning_device', ?, ?, ?, ?, ?, ?, ?, ?, 'started', ?, ?, 0)`
        )
        .run(
          syntheticId(0x92, 1),
          dstRow.assignment_id as number,
          s2.accountId,
          dstRow.cohort_id as string,
          dstRow.attempt_number as number,
          dstRow.target_key_epoch as number,
          dstRow.had_prior_data as number,
          dstRow.platform as string,
          dstRow.app_build as string,
          dstRow.app_build_sort_key as string,
          'dup-dst-idem-key',
          'dupDstChallengeToken1234567890ab',
          'dupDstProbeToken123456',
          dstRow.started_at as number,
          dstRow.deadline_at as number
        )
      expect(
        (
          await evaluateGap(d1DupDst, {
            accountId: s2.accountId,
            sourceAttemptId: s2.source.attemptId,
            destAttemptId: s2.dest.attemptId,
            now: s2.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'duplicate_or_extra_attempt' })

      // 3. Duplicate middle attempt_number (S=1, B1=2, B2=2, D=4 -> inGapCount=2 matches D-S-1=2!)
      const d1DupMid = makeMemoryD1()
      const s3 = await createGuardedGapScenario(
        d1DupMid,
        { ACCOUNTS_DB: d1DupMid },
        { seed: 202, skippedCount: 2 }
      )
      d1DupMid.db
        .prepare('UPDATE continuity_attempts SET attempt_number = 2 WHERE id = ?')
        .run(s3.skipped[1]!.attemptId)
      expect(
        (
          await evaluateGap(d1DupMid, {
            accountId: s3.accountId,
            sourceAttemptId: s3.source.attemptId,
            destAttemptId: s3.dest.attemptId,
            now: s3.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'non_consecutive_attempts' })

      // 4. Non-consecutive gap (S=1, B=2, D=4 — attempt #3 missing)
      const d1Hole = makeMemoryD1()
      const s4 = await createGuardedGapScenario(
        d1Hole,
        { ACCOUNTS_DB: d1Hole },
        { seed: 203, skippedCount: 2 }
      )
      d1Hole.db
        .prepare('DELETE FROM continuity_attempts WHERE id = ?')
        .run(s4.skipped[1]!.attemptId)
      expect(
        (
          await evaluateGap(d1Hole, {
            accountId: s4.accountId,
            sourceAttemptId: s4.source.attemptId,
            destAttemptId: s4.dest.attemptId,
            now: s4.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'non_consecutive_attempts' })
    })

    it('rejects strict metadata mismatches (priorData, cohortId, platform, targetKeyEpoch, deviceMode, assignmentId, cross-account)', async () => {
      const checks: {
        label: string
        mutate: (db: DatabaseSync, skippedId: string, sourceId: string) => void
        expectedReason: string
      }[] = [
        {
          label: 'skipped had_prior_data mismatch',
          mutate: (db, skippedId) =>
            db
              .prepare(
                'UPDATE continuity_attempts SET had_prior_data = 0 WHERE id = ?'
              )
              .run(skippedId),
          expectedReason: 'endpoint_mismatch',
        },
        {
          label: 'skipped cohort_id mismatch',
          mutate: (db, skippedId) =>
            db
              .prepare(
                "UPDATE continuity_attempts SET cohort_id = 'stage-2' WHERE id = ?"
              )
              .run(skippedId),
          expectedReason: 'endpoint_mismatch',
        },
        {
          label: 'skipped platform mismatch',
          mutate: (db, skippedId) =>
            db
              .prepare(
                "UPDATE continuity_attempts SET platform = 'android' WHERE id = ?"
              )
              .run(skippedId),
          expectedReason: 'endpoint_mismatch',
        },
        {
          label: 'skipped target_key_epoch mismatch',
          mutate: (db, skippedId) =>
            db
              .prepare(
                'UPDATE continuity_attempts SET target_key_epoch = 2 WHERE id = ?'
              )
              .run(skippedId),
          expectedReason: 'endpoint_mismatch',
        },
        {
          label: 'source clean_device_restore',
          mutate: (db, _skippedId, sourceId) => {
            db.exec(
              'DROP TRIGGER IF EXISTS continuity_attempts_recovery_identity_immutable'
            )
            db.prepare(
              "UPDATE continuity_attempts SET device_mode = 'clean_device_restore' WHERE id = ?"
            ).run(sourceId)
          },
          expectedReason: 'endpoint_mismatch',
        },
        {
          label: 'skipped clean_device_restore',
          mutate: (db, skippedId) => {
            db.exec(
              'DROP TRIGGER IF EXISTS continuity_attempts_recovery_identity_immutable'
            )
            db.prepare(
              "UPDATE continuity_attempts SET device_mode = 'clean_device_restore' WHERE id = ?"
            ).run(skippedId)
          },
          expectedReason: 'endpoint_mismatch',
        },
        {
          label: 'skipped non-canonical app_build_sort_key',
          mutate: (db, skippedId) =>
            db
              .prepare(
                "UPDATE continuity_attempts SET app_build_sort_key = '000001.000062.000000+000000001' WHERE id = ?"
              )
              .run(skippedId),
          expectedReason: 'malformed_attempt_row',
        },
        {
          label: 'skipped decreasing remediation_watermark',
          mutate: (db, _skippedId, sourceId) =>
            db
              .prepare(
                'UPDATE continuity_attempts SET remediation_watermark = 3 WHERE id = ?'
              )
              .run(sourceId),
          expectedReason: 'malformed_attempt_row',
        },
      ]

      for (const [idx, check] of checks.entries()) {
        const localD1 = makeMemoryD1()
        const scenario = await createGuardedGapScenario(
          localD1,
          { ACCOUNTS_DB: localD1 },
          { seed: 220 + idx, skippedCount: 1 }
        )
        check.mutate(
          localD1.db,
          scenario.skipped[0]!.attemptId,
          scenario.source.attemptId
        )
        const res = await evaluateGap(localD1, {
          accountId: scenario.accountId,
          sourceAttemptId: scenario.source.attemptId,
          destAttemptId: scenario.dest.attemptId,
          now: scenario.now,
        })
        expect(res.eligibility, check.label).toEqual({
          eligible: false,
          reason: check.expectedReason,
        })
      }

      // Cross-account row inserted on same assignment_id fails closed via summary malformedScopedRowCount.
      const d1Cross = makeMemoryD1()
      const sCross = await createGuardedGapScenario(
        d1Cross,
        { ACCOUNTS_DB: d1Cross },
        { seed: 240, skippedCount: 1 }
      )
      const srcRow = d1Cross.db
        .prepare('SELECT assignment_id FROM continuity_attempts WHERE id = ?')
        .get(sCross.source.attemptId) as { assignment_id: number }
      d1Cross.db
        .prepare(
          `INSERT INTO continuity_attempts (
            id, assignment_id, account_id, cohort_id, migration_version, attempt_number,
            is_retry, is_recovery, device_mode, target_key_epoch, had_prior_data, platform,
            app_build, app_build_sort_key, idempotency_key, challenge, probe_object_token,
            status, started_at, deadline_at, remediation_watermark
          ) VALUES (?, ?, ?, 'stage-1', 2, 99, 1, 1, 'returning_device', 1, 1, 'ios', '1.61.0+1', '000001.000061.000000+000000001', 'cross-acct-key', 'crossChallengeToken1234567890abc', 'crossProbeToken1234567', 'started', ?, ?, 0)`
        )
        .run(
          syntheticId(0x99, 1),
          srcRow.assignment_id,
          syntheticId(0x98, 1),
          BASE_TIME + 500_000,
          BASE_TIME + 560_000
        )
      expect(
        (
          await evaluateGap(d1Cross, {
            accountId: sCross.accountId,
            sourceAttemptId: sCross.source.attemptId,
            destAttemptId: sCross.dest.attemptId,
            now: sCross.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'malformed_attempt_row' })
    })

    it('rejects unexpired skipped attempts, exact expired dest boundary, and out-of-order timestamps', async () => {
      const s = await createGuardedGapScenario(d1, env, {
        seed: 250,
        skippedCount: 2,
      })

      // 1. now === dest.deadlineAt (dest expired) -> rejected
      expect(
        (
          await evaluateGap(d1, {
            accountId: s.accountId,
            sourceAttemptId: s.source.attemptId,
            destAttemptId: s.dest.attemptId,
            now: s.dest.deadlineAt,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'invalid_timestamp_order' })

      // 2. Skipped completed_at < deadline_at -> rejected
      const d1Early = makeMemoryD1()
      const sEarly = await createGuardedGapScenario(
        d1Early,
        { ACCOUNTS_DB: d1Early },
        { seed: 251, skippedCount: 1 }
      )
      d1Early.db
        .prepare(
          'UPDATE continuity_attempts SET completed_at = deadline_at - 1 WHERE id = ?'
        )
        .run(sEarly.skipped[0]!.attemptId)
      expect(
        (
          await evaluateGap(d1Early, {
            accountId: sEarly.accountId,
            sourceAttemptId: sEarly.source.attemptId,
            destAttemptId: sEarly.dest.attemptId,
            now: sEarly.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_not_expired' })

      // 3. Skipped deadline_at > now (future deadline even with timed_out status) -> rejected
      const d1Fut = makeMemoryD1()
      const sFut = await createGuardedGapScenario(
        d1Fut,
        { ACCOUNTS_DB: d1Fut },
        { seed: 252, skippedCount: 1 }
      )
      d1Fut.db
        .prepare(
          'UPDATE continuity_attempts SET deadline_at = ?, completed_at = ? WHERE id = ?'
        )
        .run(sFut.now + 1, sFut.now + 1, sFut.skipped[0]!.attemptId)
      expect(
        (
          await evaluateGap(d1Fut, {
            accountId: sFut.accountId,
            sourceAttemptId: sFut.source.attemptId,
            destAttemptId: sFut.dest.attemptId,
            now: sFut.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'skipped_attempt_not_expired' })

      // 4. Out-of-order started_at (skipped[1].started_at < skipped[0].completed_at) -> rejected
      const d1Ord = makeMemoryD1()
      const sOrd = await createGuardedGapScenario(
        d1Ord,
        { ACCOUNTS_DB: d1Ord },
        { seed: 253, skippedCount: 2 }
      )
      d1Ord.db
        .prepare(
          'UPDATE continuity_attempts SET started_at = ? WHERE id = ?'
        )
        .run(sOrd.skipped[0]!.deadlineAt - 1, sOrd.skipped[1]!.attemptId)
      expect(
        (
          await evaluateGap(d1Ord, {
            accountId: sOrd.accountId,
            sourceAttemptId: sOrd.source.attemptId,
            destAttemptId: sOrd.dest.attemptId,
            now: sOrd.now,
          })
        ).eligibility
      ).toEqual({ eligible: false, reason: 'invalid_timestamp_order' })
    })

    it.each([
      ['challenge', 'A'.repeat(24)],
      ['challenge', 'A'.repeat(32) + '\0extra'],
      ['probe_object_token', 'A'.repeat(21) + 'B'],
      ['probe_object_token', 'A'.repeat(16)],
    ] as const)('rejects noncanonical guard values in %s', async (column, value) => {
      const scenario = await createGuardedGapScenario(d1, env, {
        seed: 271,
        skippedCount: 1,
      })
      d1.db
        .prepare(`UPDATE continuity_attempts SET ${column} = ? WHERE id = ?`)
        .run(value, scenario.skipped[0]!.attemptId)
      const { eligibility } = await evaluateGap(d1, {
        accountId: scenario.accountId,
        sourceAttemptId: scenario.source.attemptId,
        destAttemptId: scenario.dest.attemptId,
        now: scenario.now,
      })
      expect(eligibility.eligible).toBe(false)
    })

    it('defends against malformed raw SQLite values including boolean coercion, text/float numbers, and corrupted tokens', async () => {
      const sqlCorruptions: {
        label: string
        mutate: (db: DatabaseSync, skippedId: string) => void
      }[] = [
        {
          label: 'is_recovery = 2 (truthy non-boolean int)',
          mutate: (db, skippedId) => {
            db.exec(
              'DROP TRIGGER IF EXISTS continuity_attempts_recovery_identity_immutable'
            )
            db.prepare(
              'UPDATE continuity_attempts SET is_recovery = 2 WHERE id = ?'
            ).run(skippedId)
          },
        },
        {
          label: "is_recovery = 'true' (text coerced by Drizzle Boolean)",
          mutate: (db, skippedId) => {
            db.exec(
              'DROP TRIGGER IF EXISTS continuity_attempts_recovery_identity_immutable'
            )
            db.prepare(
              "UPDATE continuity_attempts SET is_recovery = 'true' WHERE id = ?"
            ).run(skippedId)
          },
        },
        {
          label: "had_prior_data = 'false' (text coerced to true by Drizzle Boolean)",
          mutate: (db, skippedId) =>
            db
              .prepare(
                "UPDATE continuity_attempts SET had_prior_data = 'false' WHERE id = ?"
              )
              .run(skippedId),
        },
        {
          label: 'is_retry = 1.5 (float)',
          mutate: (db, skippedId) =>
            db
              .prepare('UPDATE continuity_attempts SET is_retry = 1.5 WHERE id = ?')
              .run(skippedId),
        },
        {
          label: "started_at = '2026-12-01T12:00:00Z' (ISO string coerced by Drizzle Date)",
          mutate: (db, skippedId) =>
            db
              .prepare(
                "UPDATE continuity_attempts SET started_at = '2026-12-01T12:00:00Z' WHERE id = ?"
              )
              .run(skippedId),
        },
        {
          label: 'attempt_number = 2.5 (real)',
          mutate: (db, skippedId) =>
            db
              .prepare(
                'UPDATE continuity_attempts SET attempt_number = 2.5 WHERE id = ?'
              )
              .run(skippedId),
        },
        {
          label: "attempt_number = 'two' (text)",
          mutate: (db, skippedId) =>
            db
              .prepare(
                "UPDATE continuity_attempts SET attempt_number = 'two' WHERE id = ?"
              )
              .run(skippedId),
        },
        {
          label: 'malformed challenge token (contains spaces)',
          mutate: (db, skippedId) =>
            db
              .prepare(
                "UPDATE continuity_attempts SET challenge = 'bad challenge with spaces 123456' WHERE id = ?"
              )
              .run(skippedId),
        },
        {
          label: 'colliding challenge token with source',
          mutate: (db, skippedId) => {
            const srcChal = db
              .prepare(
                'SELECT challenge FROM continuity_attempts WHERE attempt_number = 1'
              )
              .get() as { challenge: string }
            db.prepare(
              'UPDATE continuity_attempts SET challenge = ? WHERE id = ?'
            ).run(srcChal.challenge, skippedId)
          },
        },
      ]

      for (const [idx, c] of sqlCorruptions.entries()) {
        const localD1 = makeMemoryD1()
        const scenario = await createGuardedGapScenario(
          localD1,
          { ACCOUNTS_DB: localD1 },
          { seed: 260 + idx, skippedCount: 1 }
        )
        c.mutate(localD1.db, scenario.skipped[0]!.attemptId)
        const res = await evaluateGap(localD1, {
          accountId: scenario.accountId,
          sourceAttemptId: scenario.source.attemptId,
          destAttemptId: scenario.dest.attemptId,
          now: scenario.now,
        })
        expect(res.eligibility.eligible, c.label).toBe(false)
      }
    })
  })

  describe('pure validator & builder defensive contracts (coercion, overflow, proxies, bad inputs)', () => {
    const validAccountId = syntheticId(0x41, 1)
    const validSourceId = syntheticId(0x42, 1)
    const validSkippedId = syntheticId(0x42, 2)
    const validDestId = syntheticId(0x42, 3)

    const makeValidTuple = (): {
      summary: RecoveryGapSummaryRow
      rows: [RecoveryGapWindowRow, RecoveryGapWindowRow, RecoveryGapWindowRow]
      now: number
    } => {
      const now = BASE_TIME + 200_000
      const baseRow = (
        overrides: Partial<RecoveryGapWindowRow>
      ): RecoveryGapWindowRow => ({
        id: validSkippedId,
        assignmentId: 1,
        accountId: validAccountId,
        cohortId: 'stage-1',
        migrationVersion: V2,
        attemptNumber: 2,
        isRetry: 1,
        isRecovery: 1,
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        hadPriorData: 1,
        platform: 'ios',
        appBuild: '1.61.0+1',
        appBuildSortKey: '000001.000061.000000+000000001',
        status: 'timed_out',
        failureCode: 'attempt_timed_out',
        startedAt: BASE_TIME + 70_000,
        deadlineAt: BASE_TIME + 130_000,
        lastObservedAt: null,
        completedAt: BASE_TIME + 140_000,
        remediationWatermark: 0,
        probeGeneration: null,
        freshV2LoginStatus: 'pending',
        freshV2LoginAt: null,
        failedLoginCount: 0,
        cleanRecoveryProofStatus: 'not_required',
        cleanRecoveryMethod: null,
        cleanRecoveryVerifiedAt: null,
        readRevisionsStatus: 'pending',
        readRevisionsAt: null,
        expectedRevisionCount: null,
        observedRevisionCount: null,
        probeWriteStatus: 'pending',
        probeReadStatus: 'pending',
        probeDeleteStatus: 'pending',
        probeCompletedAt: null,
        membershipStatus: 'pending',
        membershipCheckedAt: null,
        expectedMembershipCount: null,
        observedMembershipCount: null,
        clientResultStatus: 'pending',
        clientResultAt: null,
        hasValidGuardTokens: 1,
        hasTokenCollision: 0,
        rawSqliteTypesValid: 1,
        skippedObservationTypesValid: 1,
        evidenceAttemptId: validSkippedId,
        evidenceProbeCreated: 0,
        evidenceVerificationStarted: 0,
        evidenceSqliteTypesValid: 1,
        hasProbe: 0,
        hasObservation: 0,
        hasLinkedIncident: 0,
        ...overrides,
      })

      return {
        now,
        summary: {
          totalScopedRows: 3,
          sourcePresent: 1,
          destPresent: 1,
          malformedScopedRowCount: 0,
          otherAtSourceNumberCount: 0,
          otherAtDestNumberCount: 0,
          afterDestCount: 0,
          inGapCount: 1,
          windowRowCount: 3,
        },
        rows: [
          baseRow({
            id: validSourceId,
            attemptNumber: 1,
            isRetry: 0,
            isRecovery: 0,
            startedAt: BASE_TIME + 1_000,
            deadlineAt: BASE_TIME + 61_000,
            completedAt: BASE_TIME + 70_000,
            evidenceAttemptId: null,
            evidenceProbeCreated: null,
            evidenceVerificationStarted: null,
            evidenceSqliteTypesValid: null,
          }),
          baseRow({}),
          baseRow({
            id: validDestId,
            attemptNumber: 3,
            status: 'started',
            failureCode: null,
            startedAt: BASE_TIME + 140_000,
            deadlineAt: BASE_TIME + 260_000,
            completedAt: null,
            evidenceAttemptId: validDestId,
          }),
        ],
      }
    }

    it('validates baseline synthetic tuple and rejects JS boolean/Date/string coercion, overflow, aliases, and throwing proxies', async () => {
      const db = continuityDb(d1)
      expect(
        buildRecoveryGapBatchStatements(null as unknown as typeof db, {
          accountId: validAccountId,
          sourceAttemptId: validSourceId,
          destAttemptId: validDestId,
        })
      ).toEqual({ ok: false, reason: 'invalid_input' })
      expect(
        buildRecoveryGapBatchStatements(db, {
          accountId: validAccountId,
          sourceAttemptId: validSourceId,
          destAttemptId: validSourceId,
        })
      ).toEqual({ ok: false, reason: 'invalid_input' })
      expect(
        buildRecoveryGapBatchStatements(db, {
          accountId: 'bad',
          sourceAttemptId: validSourceId,
          destAttemptId: validDestId,
        })
      ).toEqual({ ok: false, reason: 'invalid_input' })
      expect(
        buildRecoveryGapBatchStatements(db, {
          accountId: validAccountId,
          sourceAttemptId: validSourceId,
          destAttemptId: validDestId,
          extra: true,
        } as unknown as Parameters<typeof buildRecoveryGapBatchStatements>[1])
      ).toEqual({ ok: false, reason: 'invalid_input' })

      const base = makeValidTuple()
      const input = {
        accountId: validAccountId,
        sourceAttemptId: validSourceId,
        destAttemptId: validDestId,
        now: base.now,
      }
      expect(
        validateRecoveryGapBatchResult(input, [[base.summary], base.rows])
      ).toEqual({
        eligible: true,
        skippedAttemptIds: [validSkippedId],
      })

      // JS boolean coercion rejected (must be raw SQLite integer 0 | 1).
      const boolSkipped = { ...base.rows[1], isRecovery: true }
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], boolSkipped, base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_attempt_row' })

      const boolEvidence = { ...base.rows[1], evidenceProbeCreated: false }
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], boolEvidence, base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_recovery_evidence' })

      const stringEvidence = { ...base.rows[1], evidenceVerificationStarted: '0' }
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], stringEvidence, base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_recovery_evidence' })

      // Mismatched evidenceAttemptId rejected.
      const wrongEvId = { ...base.rows[1], evidenceAttemptId: validDestId }
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], wrongEvId, base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_recovery_evidence' })

      // JS Date instance rejected (must be raw SQLite integer timestamp ms).
      const dateSkipped = {
        ...base.rows[1],
        startedAt: new Date(BASE_TIME + 70_000),
      }
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], dateSkipped, base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_attempt_row' })

      // Row overflow (11 rows returned while inGapCount <= 8) -> row_overflow.
      const overflowRows = Array.from(
        { length: CONTINUITY_RECOVERY_GAP_QUERY_LIMIT },
        (_, i) => ({
          ...base.rows[1],
          id: syntheticId(0x55, i + 1),
          attemptNumber: i + 1,
        })
      )
      expect(
        validateRecoveryGapBatchResult(input, [[base.summary], overflowRows])
      ).toEqual({ eligible: false, reason: 'row_overflow' })

      // Out-of-order rows passed directly -> invalid_endpoint.
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[2], base.rows[1], base.rows[0]],
        ])
      ).toEqual({ eligible: false, reason: 'invalid_endpoint' })

      // Duplicate row aliasing source in middle -> duplicate_or_extra_attempt.
      expect(
        validateRecoveryGapBatchResult(input, [
          [{ ...base.summary, inGapCount: 1, windowRowCount: 3 }],
          [base.rows[0], { ...base.rows[1], id: validSourceId }, base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'duplicate_or_extra_attempt' })

      // Throwing Proxy input & batchResult fail closed without throwing.
      const throwingProxy = new Proxy(
        {},
        {
          get() {
            throw new Error('boom')
          },
        }
      )
      expect(
        validateRecoveryGapBatchResult(
          throwingProxy as unknown as typeof input,
          [[base.summary], base.rows]
        )
      ).toEqual({ eligible: false, reason: 'invalid_input' })
      expect(
        validateRecoveryGapBatchResult(
          input,
          throwingProxy as unknown as RecoveryGapBatchResultTuple
        )
      ).toEqual({ eligible: false, reason: 'malformed_result' })

      // Malformed `now` rejected.
      expect(
        validateRecoveryGapBatchResult(
          { ...input, now: Number.NaN },
          [[base.summary], base.rows]
        )
      ).toEqual({ eligible: false, reason: 'invalid_input' })
      expect(
        validateRecoveryGapBatchResult(
          { ...input, now: 0 },
          [[base.summary], base.rows]
        )
      ).toEqual({ eligible: false, reason: 'invalid_input' })

      // Constants sanity.
      expect(CONTINUITY_RECOVERY_GAP_MIN_SKIPPED).toBe(1)
      expect(CONTINUITY_RECOVERY_GAP_MAX_SKIPPED).toBe(8)
      expect(CONTINUITY_RECOVERY_GAP_MAX_WINDOW_ROWS).toBe(10)
      expect(CONTINUITY_RECOVERY_GAP_QUERY_LIMIT).toBe(11)

      // SQLite storage-class guard flags (catches REAL 1.0/0.0 vs INTEGER 1/0)
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], { ...base.rows[1], rawSqliteTypesValid: 0 }, base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_attempt_row' })
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [
            base.rows[0],
            { ...base.rows[1], skippedObservationTypesValid: 0 },
            base.rows[2],
          ],
        ])
      ).toEqual({ eligible: false, reason: 'skipped_attempt_touched' })
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [
            base.rows[0],
            { ...base.rows[1], evidenceSqliteTypesValid: 0 },
            base.rows[2],
          ],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_recovery_evidence' })

      // Partial-null malformed evidence row -> malformed_recovery_evidence
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [
            base.rows[0],
            {
              ...base.rows[1],
              evidenceAttemptId: null,
              evidenceProbeCreated: 0,
            },
            base.rows[2],
          ],
        ])
      ).toEqual({ eligible: false, reason: 'malformed_recovery_evidence' })

      // Non-terminal source & terminal/non-recovery dest -> invalid_endpoint
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [{ ...base.rows[0], status: 'started' }, base.rows[1], base.rows[2]],
        ])
      ).toEqual({ eligible: false, reason: 'invalid_endpoint' })
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], base.rows[1], { ...base.rows[2], status: 'timed_out' }],
        ])
      ).toEqual({ eligible: false, reason: 'invalid_endpoint' })
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [base.rows[0], base.rows[1], { ...base.rows[2], isRecovery: 0 }],
        ])
      ).toEqual({ eligible: false, reason: 'invalid_endpoint' })

      // Timed-out source missing completedAt -> invalid_timestamp_order
      expect(
        validateRecoveryGapBatchResult(input, [
          [base.summary],
          [
            { ...base.rows[0], status: 'timed_out', completedAt: null },
            base.rows[1],
            base.rows[2],
          ],
        ])
      ).toEqual({ eligible: false, reason: 'invalid_timestamp_order' })

      // Summary totalScopedRows < windowRowCount -> duplicate_or_extra_attempt
      expect(
        validateRecoveryGapBatchResult(input, [
          [{ ...base.summary, totalScopedRows: 2 }],
          base.rows,
        ])
      ).toEqual({ eligible: false, reason: 'duplicate_or_extra_attempt' })

      // Empty DB (missing endpoints) -> endpoints_missing
      const emptyRes = await evaluateGap(d1, {
        accountId: validAccountId,
        sourceAttemptId: validSourceId,
        destAttemptId: validDestId,
        now: base.now,
      })
      expect(emptyRes.eligibility).toEqual({
        eligible: false,
        reason: 'endpoints_missing',
      })
    })
  })
})
