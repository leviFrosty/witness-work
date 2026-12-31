import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, URL } from 'node:url'
import {
  parseContinuityRecoveryHandoffResponse,
  type ContinuityRecoveryHandoffWireRequest,
  type ContinuityRecoveryHandoffWireResponse,
} from '@shared/continuity/recoveryHandoff'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountAuth } from '../accounts/auth'
import { liveSessionProofRefusal } from '../accounts/proofPolicy'
import type { SessionPlatform } from '../accounts/schema'
import { bytesToBase64Url } from '../crypto'
import { failQueries, makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import { recordSentryEvents, type SentryRecorder } from '../test/sentry'
import {
  acknowledgeIncident,
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  canStartMigration,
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
  pauseRollout,
  putContinuityProbe,
  recordConfirmedIncident,
  recordRemediation,
  reopenPreExistingIssue,
  resumeRollout,
  stageMigrationStart,
  sweepTimedOutAttempts,
  type BeginRecoveryAttemptResult,
  type ContinuityEnv,
  type ContinuityPlatform,
  type StageMigrationStartResult,
} from './index'
import {
  authorizeRecoveryBaselineHandoff,
  authorizeRecoveryHandoffWire,
  type ContinuityRecoveryHandoffAuthorization,
  type ContinuityRecoveryHandoffAuthorityRequest,
} from './recoveryAuthority'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const V2 = CONTINUITY_MIGRATION_VERSION

let d1: MemoryD1 & D1Database
let env: ContinuityEnv
let recorder: SentryRecorder
let consoleErrors: string[]

const syntheticId = (prefixByte: number, seed: number): string => {
  const bytes = new Uint8Array(16)
  bytes[0] = prefixByte
  bytes[1] = (seed >> 8) & 0xff
  bytes[2] = seed & 0xff
  bytes.fill(0x42, 3)
  return bytesToBase64Url(bytes)
}

const syntheticPubKey = (seed: number): string => {
  const bytes = new Uint8Array(32)
  bytes[0] = (seed >> 8) & 0xff
  bytes[1] = seed & 0xff
  bytes.fill(0x73, 2)
  return bytesToBase64Url(bytes)
}

const seedAccountWithProof = (params: {
  accountId: string
  seed: number
  status?: 'active' | 'suspended'
  keyEpoch?: number
  commitProof?: boolean
  proofGeneration?: number
  proofKeyEpoch?: number
  minimumVersion?: number
}) => {
  const keyEpoch = params.keyEpoch ?? 1
  d1.db
    .prepare(
      `INSERT INTO accounts (id, account_pub, status, created_at, key_epoch, created_via)
       VALUES (?, ?, ?, ?, ?, 'app')`
    )
    .run(
      params.accountId,
      syntheticPubKey(params.seed),
      params.status ?? 'active',
      BASE_TIME,
      keyEpoch
    )

  if (params.commitProof !== false) {
    d1.db.exec('DROP TRIGGER IF EXISTS account_proof_commit_window')
    d1.db
      .prepare(
        `INSERT INTO account_proofs (account_id, minimum_version, public_key, generation, key_epoch, committed_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.accountId,
        params.minimumVersion ?? 2,
        syntheticPubKey(params.seed + 10_000),
        params.proofGeneration ?? 1,
        params.proofKeyEpoch ?? keyEpoch,
        BASE_TIME
      )
  }
}

const seedSession = (params: {
  accountId: string
  sessionId: string
  seed: number
  platform?: SessionPlatform
  proofVersion?: 1 | 2
  keyEpoch?: number
  createdAt?: number
  expiresAt?: number
  revokedAt?: number | null
  endedReason?: string | null
}): AccountAuth => {
  const platform = params.platform ?? 'ios'
  const proofVersion = params.proofVersion ?? 2
  const keyEpoch = params.keyEpoch ?? 1
  const createdAt = params.createdAt ?? BASE_TIME
  const expiresAt = params.expiresAt ?? BASE_TIME + 90 * 24 * 60 * 60 * 1000
  d1.db
    .prepare(
      `INSERT INTO account_sessions
        (id, account_id, platform, refresh_hash, created_at, expires_at, revoked_at, ended_reason, method, key_epoch, proof_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'attestation', ?, ?)`
    )
    .run(
      params.sessionId,
      params.accountId,
      platform,
      syntheticPubKey(params.seed + 50_000),
      createdAt,
      expiresAt,
      params.revokedAt ?? null,
      params.endedReason ?? null,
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

type StagedAttempt = Extract<StageMigrationStartResult, { ok: true }>
type RecoveryAttempt = Extract<BeginRecoveryAttemptResult, { ok: true }>

const setupActiveCohort = async (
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

const stageReturning = async (params: {
  accountId: string
  keyEpoch?: number
  platform?: ContinuityPlatform
  appBuild?: string
  deviceMode?: 'returning_device' | 'clean_device_restore'
  idempotencyKey?: string
  attemptTimeoutMs?: number
  now?: number
}): Promise<StagedAttempt> => {
  const res = await stageMigrationStart(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    idempotencyKey: params.idempotencyKey ?? `stage-${params.accountId}`,
    deviceMode: params.deviceMode ?? 'returning_device',
    targetKeyEpoch: params.keyEpoch ?? 1,
    platform: params.platform,
    appBuild: params.appBuild,
    attemptTimeoutMs: params.attemptTimeoutMs ?? 60_000,
    now: params.now ?? BASE_TIME + 100,
  })
  if (!res.ok) throw new Error(`stageMigrationStart failed: ${res.code}`)
  return res
}

const openRecovery = async (params: {
  accountId: string
  keyEpoch?: number
  platform?: ContinuityPlatform
  appBuild?: string
  deviceMode?: 'returning_device' | 'clean_device_restore'
  idempotencyKey?: string
  attemptTimeoutMs?: number
  now?: number
}): Promise<RecoveryAttempt> => {
  const res = await beginRecoveryVerificationAttempt(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    idempotencyKey: params.idempotencyKey ?? `rec-${params.accountId}`,
    deviceMode: params.deviceMode ?? 'returning_device',
    targetKeyEpoch: params.keyEpoch ?? 1,
    platform: params.platform,
    appBuild: params.appBuild,
    attemptTimeoutMs: params.attemptTimeoutMs ?? 60_000,
    now: params.now ?? BASE_TIME + 100_000,
  })
  if (!res.ok) {
    throw new Error(`beginRecoveryVerificationAttempt failed: ${res.code}`)
  }
  return res
}

const bindingOf = (attempt: {
  attemptId: string
  challenge: string
  probeObjectToken: string
}) => ({
  attemptId: attempt.attemptId,
  challenge: attempt.challenge,
  probeObjectToken: attempt.probeObjectToken,
})

const makeRequest = (params: {
  auth: AccountAuth
  source: { attemptId: string; challenge: string; probeObjectToken: string }
  destination: {
    attemptId: string
    challenge: string
    probeObjectToken: string
  }
  deviceMode?: 'returning_device' | 'clean_device_restore'
  targetKeyEpoch?: number
  targetKeyGeneration?: number
}): ContinuityRecoveryHandoffAuthorityRequest => ({
  accountId: params.auth.accountId,
  migrationVersion: V2,
  sessionId: params.auth.sessionId,
  source: bindingOf(params.source),
  destination: bindingOf(params.destination),
  deviceMode: params.deviceMode ?? 'returning_device',
  targetKeyEpoch: params.targetKeyEpoch ?? params.auth.keyEpoch ?? 1,
  targetKeyGeneration: params.targetKeyGeneration ?? 1,
})

const setupStandardHandoff = async (options?: {
  seed?: number
  platform?: ContinuityPlatform
  priorData?: boolean
  status?: 'active' | 'suspended'
  keyEpoch?: number
  proofGeneration?: number
  appBuild?: string
}) => {
  const seed = options?.seed ?? 1
  const platform = options?.platform ?? 'ios'
  const keyEpoch = options?.keyEpoch ?? 1
  const proofGeneration = options?.proofGeneration ?? 1
  const accountId = syntheticId(0x11, seed)
  const sessionId = syntheticId(0x22, seed)

  seedAccountWithProof({
    accountId,
    seed,
    status: options?.status,
    keyEpoch,
    proofGeneration,
  })
  const auth = seedSession({
    accountId,
    sessionId,
    seed,
    platform,
    keyEpoch,
  })

  await setupActiveCohort(
    options?.priorData === false
      ? [
          {
            accountId,
            priorData: false,
            isCanary: true,
            platform,
            appBuild: options?.appBuild ?? '1.61.0+1',
          },
          {
            accountId: syntheticId(0x19, seed + 900),
            priorData: true,
            isCanary: true,
            platform,
            appBuild: options?.appBuild ?? '1.61.0+1',
          },
        ]
      : [
          {
            accountId,
            priorData: true,
            isCanary: true,
            platform,
            appBuild: options?.appBuild ?? '1.61.0+1',
          },
        ]
  )

  const source = await stageReturning({
    accountId,
    keyEpoch,
    platform,
    appBuild: options?.appBuild ?? '1.61.0+1',
    idempotencyKey: `stage-${seed}-1`,
    attemptTimeoutMs: 60_000,
    now: BASE_TIME + 100,
  })

  const destination = await openRecovery({
    accountId,
    keyEpoch,
    platform,
    appBuild: options?.appBuild ?? '1.61.0+1',
    idempotencyKey: `rec-${seed}-2`,
    attemptTimeoutMs: 60_000,
    now: BASE_TIME + 100_000,
  })

  const request = makeRequest({
    auth,
    source,
    destination,
    targetKeyEpoch: keyEpoch,
    targetKeyGeneration: proofGeneration,
  })

  return { accountId, sessionId, auth, source, destination, request }
}

const snapshotAllTables = () => {
  const tables = [
    'accounts',
    'account_proofs',
    'account_sessions',
    'continuity_rollout_state',
    'continuity_cohorts',
    'continuity_assignments',
    'continuity_attempts',
    'continuity_observations',
    'continuity_incidents',
    'continuity_remediations',
    'continuity_owner_alerts',
    'continuity_probes',
    'continuity_recovery_evidence',
  ]
  return Object.fromEntries(
    tables.map((table) => [
      table,
      d1.db.prepare(`SELECT * FROM ${table}`).all(),
    ])
  )
}

beforeEach(() => {
  d1 = makeMemoryD1()
  env = { ACCOUNTS_DB: d1 }
  recorder = recordSentryEvents()
  consoleErrors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args.map(String).join(' '))
  })
})

afterEach(() => {
  recorder.stop()
  vi.restoreAllMocks()
})

describe('authorizeRecoveryBaselineHandoff', () => {
  describe('positive authorization, idempotent retries, and read-only invariant', () => {
    it('authorizes a valid returning_device recovery handoff in one atomic D1 snapshot with zero writes', async () => {
      const { accountId, sessionId, auth, source, destination, request } =
        await setupStandardHandoff({ keyEpoch: 2, proofGeneration: 3 })

      const beforeDb = snapshotAllTables()
      const batchSpy = vi.spyOn(d1, 'batch')
      const prepareSpy = vi.spyOn(d1, 'prepare')

      const res = await authorizeRecoveryBaselineHandoff(env, auth, request, {
        now: BASE_TIME + 110_000,
      })

      expect(res).toEqual<ContinuityRecoveryHandoffAuthorization>({
        authorized: true,
        accountId,
        migrationVersion: V2,
        sessionId,
        source: bindingOf(source),
        destination: bindingOf(destination),
        deviceMode: 'returning_device',
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
        isRecovery: true,
        isCurrentAttempt: true,
        attemptStatus: 'started',
        deadlineAt: destination.deadlineAt,
        rolloutStatus: 'active',
        verificationAndRecoveryOpen: true,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
        unremediatedIncidentBlocking: false,
      })

      // Single atomic D1 batch, strictly read-only, zero DB writes.
      expect(batchSpy).toHaveBeenCalledTimes(1)
      expect(prepareSpy.mock.calls.length).toBeGreaterThan(0)
      for (const [query] of prepareSpy.mock.calls) {
        expect(query.trim().toUpperCase().startsWith('SELECT')).toBe(true)
      }
      expect(snapshotAllTables()).toEqual(beforeDb)

      // Exact allowlisted response keys (never echoes cohortId, appBuild, raw IDs, etc.).
      expect(Object.keys(res).sort()).toEqual([
        'accountId',
        'attemptStatus',
        'authorized',
        'deadlineAt',
        'destination',
        'deviceMode',
        'isCurrentAttempt',
        'isRecovery',
        'migrationVersion',
        'rolloutStatus',
        'sessionId',
        'source',
        'stickyIncidentCount',
        'stickyIncidentPresent',
        'targetKeyEpoch',
        'targetKeyGeneration',
        'unremediatedIncidentBlocking',
        'verificationAndRecoveryOpen',
      ])
    })

    it('supports idempotent retries across started and verifying transitions without granting verified', async () => {
      const { accountId, auth, destination, request } =
        await setupStandardHandoff()

      const first = await authorizeRecoveryBaselineHandoff(env, auth, request, {
        now: BASE_TIME + 110_000,
      })
      const second = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        request,
        { now: BASE_TIME + 115_000 }
      )
      expect(first).toEqual(second)
      expect(first.authorized && first.attemptStatus).toBe('started')

      // Transition destination to 'verifying' via real server login observation.
      const login = await observeFreshV2Login(env, {
        migrationVersion: V2,
        accountId,
        attemptId: destination.attemptId,
        dedupKey: 'login-rec-2',
        outcome: 'passed',
        observedProtocolVersion: 2,
        observedKeyEpoch: 1,
        freshSignIn: true,
        now: BASE_TIME + 120_000,
      })
      expect(login.ok && login.attemptStatus).toBe('verifying')

      const third = await authorizeRecoveryBaselineHandoff(env, auth, request, {
        now: BASE_TIME + 125_000,
      })
      expect(third.authorized).toBe(true)
      if (third.authorized) {
        expect(third.attemptStatus).toBe('verifying')
        expect(third.isCurrentAttempt).toBe(true)
        expect(third.isRecovery).toBe(true)
      }

      // Assignment outcome remains unverified.
      const row = d1.db
        .prepare(
          'SELECT outcome FROM continuity_assignments WHERE account_id = ?'
        )
        .get(accountId) as { outcome: string }
      expect(row.outcome).toBe('in_progress')
    })

    it('supports chained recovery handoff (attempt 2 -> 3) while rejecting non-adjacent (1 -> 3)', async () => {
      const { accountId, auth, source: attempt1, destination: attempt2 } =
        await setupStandardHandoff()

      // Expire attempt #2 and open attempt #3.
      const attempt3 = await openRecovery({
        accountId,
        idempotencyKey: 'rec-1-3',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 200_000,
      })

      const chained = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        makeRequest({ auth, source: attempt2, destination: attempt3 }),
        { now: BASE_TIME + 210_000 }
      )
      expect(chained.authorized).toBe(true)
      if (chained.authorized) {
        expect(chained.source.attemptId).toBe(attempt2.attemptId)
        expect(chained.destination.attemptId).toBe(attempt3.attemptId)
      }

      // Skipping attempt #2 (1 -> 3) is rejected as stale_attempt.
      const skipped = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        makeRequest({ auth, source: attempt1, destination: attempt3 }),
        { now: BASE_TIME + 210_000 }
      )
      expect(skipped).toEqual({ authorized: false, code: 'stale_attempt' })
    })

    it('authorizes returning_device recovery on completed cohorts, no-data assignments, suspended accounts, and android/web platforms', async () => {
      // Completed cohort (after moving active cohort to stage-2).
      const { accountId, auth, request } = await setupStandardHandoff({
        seed: 10,
        platform: 'android',
        priorData: false,
        status: 'suspended',
      })
      d1.db
        .prepare(
          `UPDATE continuity_cohorts SET status = 'completed', completed_at = ? WHERE cohort_id = 'stage-1'`
        )
        .run(BASE_TIME + 50_000)

      const res = await authorizeRecoveryBaselineHandoff(env, auth, request, {
        now: BASE_TIME + 110_000,
      })
      expect(res.authorized).toBe(true)
      if (res.authorized) {
        expect(res.accountId).toBe(accountId)
        expect(res.deviceMode).toBe('returning_device')
      }

      // Web platform with AccountAuth capabilities present (ignored safely).
      d1 = makeMemoryD1()
      env = { ACCOUNTS_DB: d1 }
      const webSetup = await setupStandardHandoff({
        seed: 11,
        platform: 'web',
        priorData: true,
      })
      const authWithCaps: AccountAuth = {
        ...webSetup.auth,
        capabilities: ['pq_v2'],
        proofGuard: true,
      }
      const webRes = await authorizeRecoveryBaselineHandoff(
        env,
        authWithCaps,
        webSetup.request,
        { now: BASE_TIME + 110_000 }
      )
      expect(webRes.authorized).toBe(true)
    })
  })

  describe('identity, bearer session, and exact input validation', () => {
    it('fails closed on missing DB, invalid options, or invalid/v1/revoked/expired/wrong-epoch bearer sessions', async () => {
      const { accountId, sessionId, auth, request } =
        await setupStandardHandoff({ keyEpoch: 2, proofGeneration: 2 })
      const now = BASE_TIME + 110_000

      expect(
        await authorizeRecoveryBaselineHandoff({}, auth, request, { now })
      ).toEqual({ authorized: false, code: 'authority_error' })

      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: Number.NaN,
        })
      ).toEqual({ authorized: false, code: 'authority_error' })

      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: 0,
        })
      ).toEqual({ authorized: false, code: 'authority_error' })

      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now,
          // @ts-expect-error extra option key must fail closed
          extra: true,
        })
      ).toEqual({ authorized: false, code: 'authority_error' })

      // v1 bearer auth (proofVersion omitted)
      const v1Auth: AccountAuth = {
        accountId: auth.accountId,
        sessionId: auth.sessionId,
        platform: auth.platform,
        keyEpoch: auth.keyEpoch,
      }
      expect(
        await authorizeRecoveryBaselineHandoff(env, v1Auth, request, { now })
      ).toEqual({ authorized: false, code: 'session_invalid' })

      // Wrong auth platform vs session row
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          { ...auth, platform: 'web' },
          request,
          { now }
        )
      ).toEqual({ authorized: false, code: 'session_invalid' })

      // Session expires at exact boundary now === expiresAt
      d1.db
        .prepare('UPDATE account_sessions SET expires_at = ? WHERE id = ?')
        .run(now, sessionId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'session_invalid' })
      d1.db
        .prepare('UPDATE account_sessions SET expires_at = ? WHERE id = ?')
        .run(BASE_TIME + 90 * 24 * 60 * 60 * 1000, sessionId)

      // Revoked session
      d1.db
        .prepare(
          `UPDATE account_sessions SET revoked_at = ?, ended_reason = 'revoked' WHERE id = ?`
        )
        .run(now - 1, sessionId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'session_invalid' })
      d1.db
        .prepare(
          'UPDATE account_sessions SET revoked_at = NULL, ended_reason = NULL WHERE id = ?'
        )
        .run(sessionId)

      // Session ended_reason set even with revoked_at null
      d1.db
        .prepare(
          `UPDATE account_sessions SET ended_reason = 'signed_out' WHERE id = ?`
        )
        .run(sessionId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'session_invalid' })
      d1.db
        .prepare('UPDATE account_sessions SET ended_reason = NULL WHERE id = ?')
        .run(sessionId)

      // Session proof_version = 1 in D1 despite bearer claim
      d1.db
        .prepare('UPDATE account_sessions SET proof_version = 1 WHERE id = ?')
        .run(sessionId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'session_invalid' })
      d1.db
        .prepare('UPDATE account_sessions SET proof_version = 2 WHERE id = ?')
        .run(sessionId)

      // Proof floor downgraded / uncommitted
      d1.db
        .prepare(
          'UPDATE account_proofs SET minimum_version = 1 WHERE account_id = ?'
        )
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'session_invalid' })
      d1.db
        .prepare(
          'UPDATE account_proofs SET minimum_version = 2 WHERE account_id = ?'
        )
        .run(accountId)

      // Account keyEpoch rotated past session epoch
      d1.db
        .prepare('UPDATE accounts SET key_epoch = 3 WHERE id = ?')
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'session_invalid' })
    })

    it('rejects wrong bindings, wrong credentials, extra caller fields, non-distinct bindings, and cross-account attempts', async () => {
      const { auth, source, destination, request } =
        await setupStandardHandoff({ seed: 20, keyEpoch: 2, proofGeneration: 4 })
      const now = BASE_TIME + 110_000

      // Caller supplies unexpected privileged/evidence field -> rejected
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            // @ts-expect-error extra caller evidence must be rejected
            stickyIncidentPresent: false,
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Extra field on nested binding -> rejected
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            source: {
              ...request.source,
              // @ts-expect-error extra nested field
              extra: 'nope',
            },
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Wrong migrationVersion
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            migrationVersion: 1 as typeof V2,
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Request accountId / sessionId mismatch vs trusted bearer
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          { ...request, accountId: syntheticId(0x99, 1) },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          { ...request, sessionId: syntheticId(0x99, 2) },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Wrong targetKeyEpoch or wrong committed targetKeyGeneration
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          { ...request, targetKeyEpoch: 1 },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          { ...request, targetKeyGeneration: 3 },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Non-distinct attemptId, challenge, or probeObjectToken
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          { ...request, source: bindingOf(destination) },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            source: { ...request.source, challenge: request.destination.challenge },
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            source: {
              ...request.source,
              probeObjectToken: request.destination.probeObjectToken,
            },
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Wrong challenge / probeObjectToken on source or destination
      const flipLast = (s: string) =>
        s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A')
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            source: { ...request.source, challenge: flipLast(source.challenge) },
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            source: {
              ...request.source,
              probeObjectToken: flipLast(source.probeObjectToken),
            },
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            destination: {
              ...request.destination,
              challenge: flipLast(destination.challenge),
            },
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            destination: {
              ...request.destination,
              probeObjectToken: flipLast(destination.probeObjectToken),
            },
          },
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Cross-account source attempt rejected cleanly without leaking foreign attempt
      d1 = makeMemoryD1()
      env = { ACCOUNTS_DB: d1 }
      const primaryAccountId = syntheticId(0x11, 22)
      const primarySessionId = syntheticId(0x22, 22)
      const otherAccountId = syntheticId(0x11, 21)
      seedAccountWithProof({ accountId: primaryAccountId, seed: 22, keyEpoch: 2 })
      seedAccountWithProof({ accountId: otherAccountId, seed: 21, keyEpoch: 2 })
      const primaryAuth = seedSession({
        accountId: primaryAccountId,
        sessionId: primarySessionId,
        seed: 22,
        keyEpoch: 2,
      })
      await setupActiveCohort([
        { accountId: primaryAccountId, isCanary: true, priorData: true },
        { accountId: otherAccountId, isCanary: true, priorData: true },
      ])
      await stageReturning({
        accountId: primaryAccountId,
        keyEpoch: 2,
        idempotencyKey: 'stage-primary-1',
        now: BASE_TIME + 100,
      })
      const primaryDest = await openRecovery({
        accountId: primaryAccountId,
        keyEpoch: 2,
        idempotencyKey: 'rec-primary-2',
        now: BASE_TIME + 100_000,
      })
      const otherSource = await stageReturning({
        accountId: otherAccountId,
        keyEpoch: 2,
        idempotencyKey: 'stage-other-1',
        now: BASE_TIME + 100,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          primaryAuth,
          makeRequest({
            auth: primaryAuth,
            source: otherSource,
            destination: primaryDest,
            targetKeyEpoch: 2,
            targetKeyGeneration: 1,
          }),
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
    })

    it('rejects cross-epoch source, cross-platform session/attempt, and priorData assignment mismatch', async () => {
      const { accountId, auth, source, destination, request } =
        await setupStandardHandoff({ seed: 30, platform: 'ios', keyEpoch: 2 })
      const now = BASE_TIME + 110_000

      // Source attempt had different epoch
      d1.db
        .prepare('UPDATE continuity_attempts SET target_key_epoch = 1 WHERE id = ?')
        .run(source.attemptId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      d1.db
        .prepare('UPDATE continuity_attempts SET target_key_epoch = 2 WHERE id = ?')
        .run(source.attemptId)

      // Source attempt had_prior_data differs from frozen assignment prior_data
      d1.db
        .prepare('UPDATE continuity_attempts SET had_prior_data = 0 WHERE id = ?')
        .run(source.attemptId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
      d1.db
        .prepare('UPDATE continuity_attempts SET had_prior_data = 1 WHERE id = ?')
        .run(source.attemptId)

      // Live web session for same account cannot authorize ios returning_device attempts
      const webAuth = seedSession({
        accountId,
        sessionId: syntheticId(0x22, 31),
        seed: 31,
        platform: 'web',
        keyEpoch: 2,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          webAuth,
          makeRequest({
            auth: webAuth,
            source,
            destination,
            targetKeyEpoch: 2,
            targetKeyGeneration: 1,
          }),
          { now }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })
    })

    it('uses immutable input snapshots across awaits even when caller mutates objects mid-flight', async () => {
      const { accountId, sessionId, auth, source, destination, request } =
        await setupStandardHandoff({ seed: 35 })
      const mutableAuth = { ...auth }
      const mutableReq = {
        ...request,
        source: { ...request.source },
        destination: { ...request.destination },
      }
      const mutableOpts = { now: BASE_TIME + 110_000 }

      const origBatch = d1.batch.bind(d1)
      vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
        // Mutate every caller-owned object while D1 batch is in flight.
        mutableAuth.accountId = syntheticId(0xff, 1)
        mutableAuth.sessionId = syntheticId(0xff, 2)
        mutableAuth.keyEpoch = 999
        mutableReq.accountId = syntheticId(0xff, 3)
        mutableReq.source.attemptId = 'mutated_attempt_id_123456'
        mutableReq.destination.challenge = 'mutated_challenge_value_12345678'
        mutableReq.deviceMode = 'clean_device_restore'
        mutableOpts.now = BASE_TIME + 999_999_999
        return origBatch(stmts)
      })

      const res = await authorizeRecoveryBaselineHandoff(
        env,
        mutableAuth,
        mutableReq,
        mutableOpts
      )
      expect(res.authorized).toBe(true)
      if (res.authorized) {
        expect(res.accountId).toBe(accountId)
        expect(res.sessionId).toBe(sessionId)
        expect(res.source).toEqual(bindingOf(source))
        expect(res.destination).toEqual(bindingOf(destination))
        expect(res.deviceMode).toBe('returning_device')
      }
    })
  })

  describe('returning_device only and no clean-device or pre_existing_issue shortcuts', () => {
    it('disallows clean_device_restore in the request or either persisted attempt', async () => {
      const { accountId, auth, destination, request } =
        await setupStandardHandoff({ seed: 40 })
      const denied = { authorized: false, code: 'clean_device_disallowed' }
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          { ...request, deviceMode: 'clean_device_restore' },
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual(denied)

      const clean = await openRecovery({
        accountId,
        deviceMode: 'clean_device_restore',
        idempotencyKey: 'rec-clean-3',
        now: BASE_TIME + 200_000,
      })
      for (const deviceMode of ['returning_device', 'clean_device_restore'] as const) {
        expect(
          await authorizeRecoveryBaselineHandoff(
            env,
            auth,
            makeRequest({ auth, source: destination, destination: clean, deviceMode }),
            { now: BASE_TIME + 210_000 }
          )
        ).toEqual(denied)
      }

      const next = await openRecovery({
        accountId,
        idempotencyKey: 'rec-returning-4',
        now: BASE_TIME + 300_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source: clean, destination: next }),
          { now: BASE_TIME + 310_000 }
        )
      ).toEqual(denied)
    })

    it('blocks pre_existing_issue assignments and refuses handing off from a pre_existing_issue source even after reopen', async () => {
      const accountId = syntheticId(0x11, 45)
      const sessionId = syntheticId(0x22, 45)
      seedAccountWithProof({ accountId, seed: 45 })
      const auth = seedSession({ accountId, sessionId, seed: 45 })
      await setupActiveCohort([{ accountId }])

      const source = await stageReturning({
        accountId,
        idempotencyKey: 'stage-pre-1',
        now: BASE_TIME + 100,
      })

      // Real server observation marks assignment pre_existing_issue and fails source attempt.
      const obs = await observeReadRevisions(env, {
        migrationVersion: V2,
        accountId,
        attemptId: source.attemptId,
        dedupKey: 'rev-pre-1',
        observedKeyEpoch: 1,
        expectedRevisionCount: 5,
        observedRevisionCount: 4,
        expectedRevisionSetMatched: false,
        generationMatched: true,
        checksumMatched: true,
        inventoryComplete: true,
        preExistingIssue: true,
        now: BASE_TIME + 1_000,
      })
      expect(obs.ok && obs.assignmentOutcome).toBe('pre_existing_issue')

      // Even if a destination existed while outcome is pre_existing_issue -> blocked.
      // Reopen via real audited repair so guard.ts permits opening a fresh recovery attempt:
      const reopened = await reopenPreExistingIssue(continuityDb(d1), {
        accountId,
        repairCode: 'repair_verified',
        confirm: CONTINUITY_CONFIRMATIONS.reopenPreExisting,
        now: BASE_TIME + 2_000,
      })
      expect(reopened.ok).toBe(true)

      const dest = await openRecovery({
        accountId,
        idempotencyKey: 'rec-after-reopen-2',
        now: BASE_TIME + 3_000,
      })

      // Source attempt itself had pre_existing_issue -> cannot hand off pre-repair baseline!
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source, destination: dest }),
          { now: BASE_TIME + 4_000 }
        )
      ).toEqual({ authorized: false, code: 'pre_existing_issue' })

      // Also verify direct pre_existing_issue assignment outcome returns pre_existing_issue.
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET outcome = 'pre_existing_issue' WHERE account_id = ?`
        )
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source, destination: dest }),
          { now: BASE_TIME + 4_000 }
        )
      ).toEqual({ authorized: false, code: 'pre_existing_issue' })
    })
  })

  describe('expiry, supersession, non-recovery destination, and non-terminal predecessor', () => {
    it('rejects expired destination at exact boundary, timed_out destination, terminal destination, and superseded destination', async () => {
      const { accountId, auth, source, destination, request } =
        await setupStandardHandoff({ seed: 50 })

      // Exact deadline boundary now === deadlineAt -> attempt_expired
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: destination.deadlineAt,
        })
      ).toEqual({ authorized: false, code: 'attempt_expired' })

      // Past deadline -> attempt_expired
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: destination.deadlineAt + 1,
        })
      ).toEqual({ authorized: false, code: 'attempt_expired' })

      // Terminal destination: failed
      d1.db
        .prepare(`UPDATE continuity_attempts SET status = 'failed' WHERE id = ?`)
        .run(destination.attemptId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: BASE_TIME + 110_000,
        })
      ).toEqual({ authorized: false, code: 'attempt_terminal' })

      // Terminal destination: verified
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'verified' WHERE id = ?`
        )
        .run(destination.attemptId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: BASE_TIME + 110_000,
        })
      ).toEqual({ authorized: false, code: 'attempt_terminal' })

      // Restore started, then sweep timed_out via real maintenance sweep
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'started' WHERE id = ?`
        )
        .run(destination.attemptId)
      await sweepTimedOutAttempts(env, { now: destination.deadlineAt + 10 })
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: BASE_TIME + 110_000,
        })
      ).toEqual({ authorized: false, code: 'attempt_expired' })

      // Supersede destination by opening attempt #3 -> old destination is stale_attempt
      const attempt3 = await openRecovery({
        accountId,
        idempotencyKey: 'rec-50-3',
        now: destination.deadlineAt + 20,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, {
          now: destination.deadlineAt + 30,
        })
      ).toEqual({ authorized: false, code: 'stale_attempt' })

      // Reversed order: recovery attempt #3 -> initial non-recovery attempt #1 -> not_recovery_attempt
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source: attempt3, destination: source }),
          { now: destination.deadlineAt + 30 }
        )
      ).toEqual({ authorized: false, code: 'not_recovery_attempt' })

      // Reversed order: recovery attempt #3 -> superseded recovery attempt #2 -> stale_attempt
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source: attempt3, destination }),
          { now: destination.deadlineAt + 30 }
        )
      ).toEqual({ authorized: false, code: 'stale_attempt' })
    })

    it('rejects a fresh non-recovery destination even when it follows a terminal attempt', async () => {
      const { accountId, auth, destination: previous } =
        await setupStandardHandoff({ seed: 54 })
      const next = await stageReturning({
        accountId,
        idempotencyKey: 'stage-54-3',
        now: BASE_TIME + 200_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source: previous, destination: next }),
          { now: BASE_TIME + 210_000 }
        )
      ).toEqual({ authorized: false, code: 'not_recovery_attempt' })
    })

    it('rejects a non-terminal predecessor and verified assignment outside incident pause', async () => {
      const { accountId, auth, source, request } =
        await setupStandardHandoff({ seed: 55 })
      const now = BASE_TIME + 110_000

      // Source predecessor still active ('started' or 'verifying')
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'verifying' WHERE id = ?`
        )
        .run(source.attemptId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'timed_out' WHERE id = ?`
        )
        .run(source.attemptId)

      // Verified assignment outside an incident pause is refused
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET outcome = 'verified' WHERE account_id = ?`
        )
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
    })
  })

  describe('rollout control, enrolled cohort, paused control, and build/remediation floors', () => {
    it('allows recovery under manual pause and denies disabled rollout or unenrolled cohorts', async () => {
      const { auth, request } = await setupStandardHandoff({ seed: 60 })
      const db = continuityDb(d1)
      const now = BASE_TIME + 110_000

      // Manual pause keeps recovery open
      const stateRow = d1.db
        .prepare('SELECT state_version FROM continuity_rollout_state WHERE id = 1')
        .get() as { state_version: number }
      const paused = await pauseRollout(db, {
        expectedStateVersion: stateRow.state_version,
        reason: 'operator_maintenance',
        now: BASE_TIME + 105_000,
      })
      expect(paused.ok).toBe(true)

      const resPaused = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        request,
        { now }
      )
      expect(resPaused.authorized).toBe(true)
      if (resPaused.authorized) {
        expect(resPaused.rolloutStatus).toBe('paused')
        expect(resPaused.verificationAndRecoveryOpen).toBe(true)
        expect(resPaused.stickyIncidentPresent).toBe(false)
        expect(resPaused.stickyIncidentCount).toBe(0)
        expect(resPaused.unremediatedIncidentBlocking).toBe(false)
      }

      // Rollout disabled -> denied
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state SET status = 'disabled' WHERE id = 1`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state SET status = 'active', pause_reason = NULL, paused_at = NULL WHERE id = 1`
        )
        .run()

      // Unenrolled cohort ('frozen' or 'draft') -> denied
      d1.db
        .prepare(
          `UPDATE continuity_cohorts SET status = 'frozen' WHERE cohort_id = 'stage-1'`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
    })

    it('enforces minAppBuild floor and remediation fixed_app_build floor', async () => {
      const { auth, destination, request } = await setupStandardHandoff({
        seed: 65,
        appBuild: '1.61.0+1',
      })
      const now = BASE_TIME + 110_000

      // Raise rollout minAppBuild above destination build -> build_below_minimum
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET min_app_build = '1.62.0+1', min_app_build_sort_key = '000001.000062.000000+000000001'
           WHERE id = 1`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'build_below_minimum' })

      // Even if rollout.min_app_build is cleared/lowered, a remediation's fixed_app_build floor still blocks!
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET min_app_build = NULL, min_app_build_sort_key = NULL
           WHERE id = 1`
        )
        .run()
      d1.db
        .prepare(
          `INSERT INTO continuity_incidents
            (incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
           VALUES ('checksum_mismatch', 'other_mismatch', 'other-cohort', NULL, 2, 'android', '1.61.0+1', 1, 'inc-floor-1', 1, ?)`
        )
        .run(BASE_TIME + 50_000)
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1 WHERE id = 1'
        )
        .run()
      const incRow = d1.db
        .prepare('SELECT id FROM continuity_incidents WHERE dedup_key = ?')
        .get('inc-floor-1') as { id: number }
      d1.db
        .prepare(
          `INSERT INTO continuity_remediations
            (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
           VALUES (?, 'fix_162', '1.62.0+1', '000001.000062.000000+000000001', ?)`
        )
        .run(incRow.id, BASE_TIME + 60_000)

      // Destination attempt has remediationWatermark = 0 (not affected cohort), build 1.61.0+1 < 1.62.0+1
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'build_below_minimum' })

      // Corrupted app_build_sort_key fails closed
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET app_build_sort_key = '999999.999999.999999+999999999' WHERE id = ?`
        )
        .run(destination.attemptId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'build_below_minimum' })
    })
  })

  describe('incident/remediation ordering (#1657), clock skew, and account sticky history', () => {
    it('blocks unremediated incidents, blocks pre-remediation attempts under forward clock skew, allows post-remediation under backward clock skew, and preserves sticky history after resume', async () => {
      const db = continuityDb(d1)
      const affectedAccountId = syntheticId(0x11, 70)
      const affectedSessionId = syntheticId(0x22, 70)
      const canaryAccountId = syntheticId(0x11, 71)
      const otherAccountId = syntheticId(0x11, 72)
      const otherSessionId = syntheticId(0x22, 72)

      seedAccountWithProof({ accountId: affectedAccountId, seed: 70 })
      const affectedAuth = seedSession({
        accountId: affectedAccountId,
        sessionId: affectedSessionId,
        seed: 70,
      })
      seedAccountWithProof({ accountId: canaryAccountId, seed: 71 })
      seedAccountWithProof({ accountId: otherAccountId, seed: 72 })
      const otherAuth = seedSession({
        accountId: otherAccountId,
        sessionId: otherSessionId,
        seed: 72,
        platform: 'android',
      })

      await setupActiveCohort([
        {
          accountId: affectedAccountId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
        {
          accountId: canaryAccountId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
        {
          accountId: otherAccountId,
          priorData: true,
          isCanary: true,
          platform: 'android',
          appBuild: '1.61.0+1',
        },
      ])

      const src1 = await stageReturning({
        accountId: affectedAccountId,
        idempotencyKey: 'aff-stage-1',
        appBuild: '1.61.0+1',
        now: BASE_TIME + 100,
      })

      // Also start an attempt for unaffected android account
      const otherSrc = await stageReturning({
        accountId: otherAccountId,
        platform: 'android',
        idempotencyKey: 'oth-stage-1',
        appBuild: '1.61.0+1',
        now: BASE_TIME + 100,
      })

      // Trigger confirmed incident #1 on affectedAccountId -> auto-pauses rollout
      const inc1 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'probe_mismatch',
        dedupKey: 'inc-aff-1',
        accountId: affectedAccountId,
        attemptId: src1.attemptId,
        now: BASE_TIME + 1_000,
      })
      expect(inc1.ok && inc1.rolloutStatus).toBe('paused')
      if (!inc1.ok) throw new Error('expected incident')

      // Open a pre-remediation recovery attempt WITH FORWARD CLOCK SKEW (+10 min)
      const preRemDest = await openRecovery({
        accountId: affectedAccountId,
        idempotencyKey: 'aff-pre-rem-2',
        appBuild: '1.62.0+1',
        attemptTimeoutMs: 600_000,
        now: BASE_TIME + 600_000,
      })

      // 1. Unremediated incident blocks handoff (even if acknowledged!)
      await acknowledgeIncident(db, {
        incidentNumber: inc1.incidentNumber,
        acknowledgedCode: 'ack_1',
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
        now: BASE_TIME + 2_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          affectedAuth,
          makeRequest({
            auth: affectedAuth,
            source: src1,
            destination: preRemDest,
          }),
          { now: BASE_TIME + 610_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // 2. Record remediation at earlier wall-clock timestamp than preRemDest.startedAt
      //    (forward clock skew on preRemDest!): preRemDest MUST STILL BE BLOCKED by
      //    remediationWatermark (0 < r1.id)!
      const rem1 = await recordRemediation(db, {
        incidentNumber: inc1.incidentNumber,
        remediationCode: 'fix_v162',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 5_000,
      })
      expect(rem1.ok).toBe(true)

      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          affectedAuth,
          makeRequest({
            auth: affectedAuth,
            source: src1,
            destination: preRemDest,
          }),
          { now: BASE_TIME + 610_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // 3. Expire preRemDest and open a genuine POST-REMEDIATION recovery attempt
      //    with BACKWARD Worker clock skew (startedAt < rem1.remediatedAt)!
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'timed_out', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 601_000, preRemDest.attemptId)

      const postRemDest = await openRecovery({
        accountId: affectedAccountId,
        idempotencyKey: 'aff-post-rem-3',
        appBuild: '1.62.0+1',
        attemptTimeoutMs: 600_000,
        now: BASE_TIME + 4_000, // backward clock skew (< rem1.remediatedAt = BASE_TIME + 5_000)
      })

      const authorizedPaused = await authorizeRecoveryBaselineHandoff(
        env,
        affectedAuth,
        makeRequest({
          auth: affectedAuth,
          source: preRemDest,
          destination: postRemDest,
        }),
        { now: BASE_TIME + 10_000 }
      )
      expect(authorizedPaused.authorized).toBe(true)
      if (authorizedPaused.authorized) {
        expect(authorizedPaused.rolloutStatus).toBe('paused')
        expect(authorizedPaused.verificationAndRecoveryOpen).toBe(true)
        expect(authorizedPaused.stickyIncidentPresent).toBe(true)
        expect(authorizedPaused.stickyIncidentCount).toBe(1)
        expect(authorizedPaused.unremediatedIncidentBlocking).toBe(false)
      }

      // 4. Now verify unaffected android account after remediation does NOT inherit
      //    affectedAccount's sticky incident history (account-scoped sticky count = 0).
      const otherDest = await openRecovery({
        accountId: otherAccountId,
        platform: 'android',
        appBuild: '1.62.0+1',
        idempotencyKey: 'oth-rec-2',
        attemptTimeoutMs: 600_000,
        now: BASE_TIME + 100_000,
      })
      const otherAuthRes = await authorizeRecoveryBaselineHandoff(
        env,
        otherAuth,
        makeRequest({
          auth: otherAuth,
          source: otherSrc,
          destination: otherDest,
        }),
        { now: BASE_TIME + 110_000 }
      )
      expect(otherAuthRes.authorized).toBe(true)
      if (otherAuthRes.authorized) {
        expect(otherAuthRes.stickyIncidentPresent).toBe(false)
        expect(otherAuthRes.stickyIncidentCount).toBe(0)
        expect(otherAuthRes.unremediatedIncidentBlocking).toBe(false)
      }

      // 5. Simulate resume back to 'active' and verify affected account's sticky history
      //    remains sticky (stickyIncidentPresent: true, stickyIncidentCount: 1)!
      //    Complete affected & canary verification so resumeRollout succeeds cleanly:
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'verified', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 12_000, postRemDest.attemptId)
      d1.db
        .prepare(
          `UPDATE continuity_assignments
           SET outcome = 'verified', verified_at = ?, verified_app_build = '1.62.0+1', verified_device_mode = 'returning_device'
           WHERE account_id = ?`
        )
        .run(BASE_TIME + 12_000, affectedAccountId)
      const canaryRec = await openRecovery({
        accountId: canaryAccountId,
        deviceMode: 'clean_device_restore',
        appBuild: '1.62.0+1',
        idempotencyKey: 'canary-post-rem',
        now: BASE_TIME + 13_000,
      })
      d1.db
        .prepare(
          `UPDATE continuity_attempts
           SET status = 'verified', clean_recovery_proof_status = 'passed', clean_recovery_method = 'recovery_key', completed_at = ?
           WHERE id = ?`
        )
        .run(BASE_TIME + 14_000, canaryRec.attemptId)
      d1.db
        .prepare(
          `UPDATE continuity_assignments
           SET outcome = 'verified', verified_at = ?, verified_app_build = '1.62.0+1', verified_device_mode = 'clean_device_restore'
           WHERE account_id = ?`
        )
        .run(BASE_TIME + 14_000, canaryAccountId)

      const stateBeforeResume = d1.db
        .prepare(
          'SELECT state_version, pause_incident_id FROM continuity_rollout_state WHERE id = 1'
        )
        .get() as { state_version: number; pause_incident_id: number }
      const resumed = await resumeRollout(db, {
        expectedStateVersion: stateBeforeResume.state_version,
        expectedPauseIncidentNumber: stateBeforeResume.pause_incident_id,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'verified_after_remediation',
        now: BASE_TIME + 20_000,
      })
      expect(resumed.ok).toBe(true)

      // Trigger a second incident on affectedAccountId, remediate it, and verify
      // stickyIncidentCount increments monotonically to 2!
      const inc2 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'second_incident',
        dedupKey: 'inc-aff-2',
        accountId: affectedAccountId,
        now: BASE_TIME + 25_000,
      })
      expect(inc2.ok).toBe(true)
      if (!inc2.ok) throw new Error('expected inc2')
      await recordRemediation(db, {
        incidentNumber: inc2.incidentNumber,
        remediationCode: 'fix_v163',
        fixedAppBuild: '1.63.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 26_000,
      })
      const postRemDest2 = await openRecovery({
        accountId: affectedAccountId,
        appBuild: '1.63.0+1',
        idempotencyKey: 'aff-post-rem-4',
        now: BASE_TIME + 27_000,
      })
      const resSecondSticky = await authorizeRecoveryBaselineHandoff(
        env,
        affectedAuth,
        makeRequest({
          auth: affectedAuth,
          source: postRemDest,
          destination: postRemDest2,
        }),
        { now: BASE_TIME + 28_000 }
      )
      expect(resSecondSticky.authorized).toBe(true)
      if (resSecondSticky.authorized) {
        expect(resSecondSticky.stickyIncidentPresent).toBe(true)
        expect(resSecondSticky.stickyIncidentCount).toBe(2)
        expect(resSecondSticky.unremediatedIncidentBlocking).toBe(false)
      }
    })

    it('enforces #1657 monotonic pause_first_incident_id across a clock-skewed middle incident', async () => {
      const db = continuityDb(d1)
      const { accountId, auth, source } = await setupStandardHandoff({
        seed: 80,
      })

      // Three incidents in one pause window where incident #2 has an earlier skewed timestamp!
      const inc1 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'inc_1',
        dedupKey: 'skew-1',
        accountId,
        now: BASE_TIME + 200_000,
      })
      const inc2 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'lockout',
        summaryCode: 'inc_2_skewed',
        dedupKey: 'skew-2',
        cohortId: 'stage-1',
        platform: 'ios',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 50_000, // skewed backward BEFORE inc1!
      })
      const inc3 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'inc_3',
        dedupKey: 'skew-3',
        cohortId: 'stage-1',
        platform: 'ios',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 210_000,
      })
      if (!inc1.ok || !inc2.ok || !inc3.ok) throw new Error('incidents failed')

      // Remediate #1 and #3 while leaving clock-skewed middle #2 UNREMEDIATED.
      await recordRemediation(db, {
        incidentNumber: inc1.incidentNumber,
        remediationCode: 'rem_1',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 220_000,
      })
      await recordRemediation(db, {
        incidentNumber: inc3.incidentNumber,
        remediationCode: 'rem_3',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 221_000,
      })

      // Mark attempt #2 failed and open attempt #3 after rem_1/rem_3 (still before rem_2).
      const prevDest = d1.db
        .prepare(
          'SELECT id, challenge, probe_object_token FROM continuity_attempts WHERE account_id = ? AND attempt_number = 2'
        )
        .get(accountId) as {
        id: string
        challenge: string
        probe_object_token: string
      }
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'failed', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 222_000, prevDest.id)

      const att3 = await openRecovery({
        accountId,
        appBuild: '1.62.0+1',
        idempotencyKey: 'skew-att-3',
        now: BASE_TIME + 223_000,
      })

      // Unremediated middle incident #2 MUST STILL BLOCK!
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({
            auth,
            source: {
              attemptId: prevDest.id,
              challenge: prevDest.challenge,
              probeObjectToken: prevDest.probe_object_token,
            },
            destination: att3,
          }),
          { now: BASE_TIME + 224_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Remediate #2 -> att3 was created BEFORE rem_2 (watermark < rem_2.id), so att3 STILL blocked!
      await recordRemediation(db, {
        incidentNumber: inc2.incidentNumber,
        remediationCode: 'rem_2',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 225_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({
            auth,
            source: {
              attemptId: prevDest.id,
              challenge: prevDest.challenge,
              probeObjectToken: prevDest.probe_object_token,
            },
            destination: att3,
          }),
          { now: BASE_TIME + 226_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Fresh attempt #4 opened AFTER rem_2 succeeds!
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'failed', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 227_000, att3.attemptId)
      const att4 = await openRecovery({
        accountId,
        appBuild: '1.62.0+1',
        idempotencyKey: 'skew-att-4',
        now: BASE_TIME + 228_000,
      })
      const okRes = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        makeRequest({ auth, source: att3, destination: att4 }),
        { now: BASE_TIME + 229_000 }
      )
      expect(okRes.authorized).toBe(true)
      if (okRes.authorized) {
        expect(okRes.stickyIncidentPresent).toBe(true)
        expect(okRes.stickyIncidentCount).toBe(1) // Only inc1 belonged to this assignment
        expect(okRes.unremediatedIncidentBlocking).toBe(false)
      }
      expect(source.attemptId).not.toBe(att4.attemptId)
    })

    it('authorizes post-remediation affected recheck on a previously verified assignment and fails closed on missing incident evidence', async () => {
      const db = continuityDb(d1)
      const accountId = syntheticId(0x11, 85)
      const sessionId = syntheticId(0x22, 85)
      seedAccountWithProof({ accountId, seed: 85 })
      const auth = seedSession({ accountId, sessionId, seed: 85 })
      await setupActiveCohort([{ accountId, platform: 'ios' }])

      const att1 = await stageReturning({
        accountId,
        idempotencyKey: 'ver-stage-1',
        now: BASE_TIME + 100,
      })
      // Mark att1 and assignment verified
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'verified', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 1_000, att1.attemptId)
      d1.db
        .prepare(
          `UPDATE continuity_assignments
           SET outcome = 'verified', verified_at = ?, verified_app_build = '1.61.0+1', verified_device_mode = 'returning_device'
           WHERE account_id = ?`
        )
        .run(BASE_TIME + 1_000, accountId)

      // Group incident on (stage-1, ios), then remediated
      const inc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'permission_regression',
        summaryCode: 'group_perm_reg',
        dedupKey: 'group-inc-85',
        cohortId: 'stage-1',
        platform: 'ios',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 2_000,
      })
      if (!inc.ok) throw new Error('expected inc')
      await recordRemediation(db, {
        incidentNumber: inc.incidentNumber,
        remediationCode: 'fix_perm',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 3_000,
      })

      // Real guard.ts allows post-remediation affected recheck while preserving outcome='verified'
      const att2 = await openRecovery({
        accountId,
        appBuild: '1.62.0+1',
        idempotencyKey: 'ver-recheck-2',
        now: BASE_TIME + 4_000,
      })

      const res = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        makeRequest({ auth, source: att1, destination: att2 }),
        { now: BASE_TIME + 5_000 }
      )
      expect(res.authorized).toBe(true)
      if (res.authorized) {
        expect(res.rolloutStatus).toBe('paused')
        expect(res.stickyIncidentPresent).toBe(false)
        expect(res.stickyIncidentCount).toBe(0)
        expect(res.unremediatedIncidentBlocking).toBe(false)
      }

      // Corrupted state: had_incident = 1 on assignment with zero incident rows for assignment -> fail closed!
      d1.db
        .prepare(
          'UPDATE continuity_assignments SET had_incident = 1 WHERE account_id = ?'
        )
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source: att1, destination: att2 }),
          { now: BASE_TIME + 5_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
    })
  })

  describe('D1 failure handling and zero sensitive logging', () => {
    it('fails closed with authority_error on D1 failure and never logs sensitive values to Sentry or console', async () => {
      const { accountId, sessionId, auth, source, destination, request } =
        await setupStandardHandoff({ seed: 90 })

      const restoreFail = failQueries(
        d1,
        /continuity_attempts/,
        `D1_ERROR: SQLITE_BUSY for ${accountId} ${source.challenge} ${destination.probeObjectToken}`
      )

      const res = await authorizeRecoveryBaselineHandoff(env, auth, request, {
        now: BASE_TIME + 110_000,
      })
      restoreFail.mockRestore()

      expect(res).toEqual({ authorized: false, code: 'authority_error' })
      expect(Object.keys(res)).toEqual(['authorized', 'code'])
      const sentryEvents = await recorder.events()
      expect(sentryEvents.length).toBeGreaterThan(0)

      const serialized = JSON.stringify({
        events: sentryEvents,
        consoleErrors,
        res,
      })
      for (const secret of [
        accountId,
        sessionId,
        source.attemptId,
        source.challenge,
        source.probeObjectToken,
        destination.attemptId,
        destination.challenge,
        destination.probeObjectToken,
        'stage-1',
      ]) {
        expect(serialized).not.toContain(secret)
      }
    })
  })

  describe('review regressions: incident/pause metadata, strict plain objects, throwing getters, assignment/cohort integrity, and O(1) aggregate SQL', () => {
    it('fails closed on missing/truncated incident evidence and corrupted pause metadata (Finding 1)', async () => {
      const { accountId, auth, source, destination, request } =
        await setupStandardHandoff({ seed: 95 })
      const now = BASE_TIME + 110_000

      // Repro 1a: sticky_incident_total > actual continuity_incidents row count
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1 WHERE id = 1'
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Negative sticky_incident_total also fails closed
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = -1 WHERE id = 1'
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 0 WHERE id = 1'
        )
        .run()

      // Repro 1b: incident_* pause_reason with NULL pause_incident_id/pause_first_incident_id
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET status = 'paused', pause_reason = 'incident_data_loss', paused_at = ?, pause_incident_id = NULL, pause_first_incident_id = NULL
           WHERE id = 1`
        )
        .run(BASE_TIME + 1_000)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Paused with NULL pause_reason
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET status = 'paused', pause_reason = NULL, paused_at = ?, pause_incident_id = NULL, pause_first_incident_id = NULL
           WHERE id = 1`
        )
        .run(BASE_TIME + 1_000)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Manual pause with invalid/missing paused_at
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET status = 'paused', pause_reason = 'manual', paused_at = 0, pause_incident_id = NULL, pause_first_incident_id = NULL
           WHERE id = 1`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Manual pause with non-null pause_incident_id
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET status = 'paused', pause_reason = 'manual', paused_at = ?, pause_incident_id = 1, pause_first_incident_id = NULL
           WHERE id = 1`
        )
        .run(BASE_TIME + 1_000)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Active rollout with lingering pause_reason or paused_at
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET status = 'active', pause_reason = 'manual', paused_at = NULL, pause_incident_id = NULL, pause_first_incident_id = NULL
           WHERE id = 1`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET status = 'active', pause_reason = NULL, paused_at = ?, pause_incident_id = NULL, pause_first_incident_id = NULL
           WHERE id = 1`
        )
        .run(BASE_TIME + 1_000)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Partial truncation: 2 incidents recorded, 1 missing -> sticky_incident_total = 2 > 1 row
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state
           SET status = 'active', pause_reason = NULL, paused_at = NULL
           WHERE id = 1`
        )
        .run()
      const db = continuityDb(d1)
      const inc1 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'trunc_1',
        dedupKey: 'trunc-inc-1',
        accountId,
        attemptId: source.attemptId,
        now: BASE_TIME + 2_000,
      })
      const inc2 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'trunc_2',
        dedupKey: 'trunc-inc-2',
        accountId,
        now: BASE_TIME + 3_000,
      })
      if (!inc1.ok || !inc2.ok) throw new Error('expected incidents')
      await recordRemediation(db, {
        incidentNumber: inc1.incidentNumber,
        remediationCode: 'rem_trunc_1',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 4_000,
      })
      await recordRemediation(db, {
        incidentNumber: inc2.incidentNumber,
        remediationCode: 'rem_trunc_2',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 5_000,
      })
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'timed_out', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 6_000, destination.attemptId)
      const dest3 = await openRecovery({
        accountId,
        appBuild: '1.62.0+1',
        idempotencyKey: 'rec-trunc-3',
        now: BASE_TIME + 7_000,
      })
      // Delete one incident + its child rows while sticky_incident_total stays 2
      d1.db
        .prepare('DELETE FROM continuity_owner_alerts WHERE incident_id = ?')
        .run(inc1.incidentNumber)
      d1.db
        .prepare('DELETE FROM continuity_remediations WHERE incident_id = ?')
        .run(inc1.incidentNumber)
      d1.db
        .prepare('DELETE FROM continuity_incidents WHERE id = ?')
        .run(inc1.incidentNumber)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          makeRequest({ auth, source: destination, destination: dest3 }),
          { now: BASE_TIME + 8_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
    })

    it('rejects non-plain objects and catches throwing getters/Proxies without rejecting or reading ACCOUNTS_DB twice (Finding 2)', async () => {
      // Use a live deadline far in the future so Date.now() fallback would have authorized!
      const farFutureNow = Date.now()
      const { accountId, sessionId, auth, source, destination, request } =
        await setupStandardHandoff({ seed: 96 })
      d1.db
        .prepare('UPDATE account_sessions SET expires_at = ? WHERE id = ?')
        .run(farFutureNow + 86_400_000, sessionId)
      d1.db
        .prepare('UPDATE continuity_attempts SET deadline_at = ? WHERE id = ?')
        .run(farFutureNow + 86_400_000, destination.attemptId)

      class CustomOptions {
        now = BASE_TIME + 110_000
      }
      class CustomAuth {
        accountId = auth.accountId
        sessionId = auth.sessionId
        platform = auth.platform
        keyEpoch = auth.keyEpoch
        proofVersion = 2 as const
      }
      class CustomBinding {
        attemptId = source.attemptId
        challenge = source.challenge
        probeObjectToken = source.probeObjectToken
      }
      class CustomRequest {
        accountId = request.accountId
        migrationVersion = request.migrationVersion
        sessionId = request.sessionId
        source = request.source
        destination = request.destination
        deviceMode = request.deviceMode
        targetKeyEpoch = request.targetKeyEpoch
        targetKeyGeneration = request.targetKeyGeneration
      }

      // Repro 2a: built-ins and class instances rejected for options
      for (const badOptions of [
        new Date(),
        new Map(),
        new Set(),
        /re/,
        new Uint8Array(0),
        new CustomOptions(),
      ]) {
        expect(
          await authorizeRecoveryBaselineHandoff(
            env,
            auth,
            request,
            badOptions as unknown as { now?: number }
          )
        ).toEqual({ authorized: false, code: 'authority_error' })
      }

      // Non-plain class instances rejected for auth, request, source, destination
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          new CustomAuth() as unknown as AccountAuth,
          request,
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'session_invalid' })

      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          new CustomRequest() as unknown as ContinuityRecoveryHandoffAuthorityRequest,
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          {
            ...request,
            source: new CustomBinding(),
          } as unknown as ContinuityRecoveryHandoffAuthorityRequest,
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Repro 2b: throwing getters & Proxies on env, options, auth, request, source, destination never reject
      const throwingEnv = Object.defineProperty({}, 'ACCOUNTS_DB', {
        enumerable: true,
        get() {
          throw new Error(`secret-env-${accountId}`)
        },
      }) as ContinuityEnv
      expect(
        await authorizeRecoveryBaselineHandoff(throwingEnv, auth, request, {
          now: BASE_TIME + 110_000,
        })
      ).toEqual({ authorized: false, code: 'authority_error' })

      const throwingOptions = Object.defineProperty({}, 'now', {
        enumerable: true,
        get() {
          throw new Error(`secret-opt-${accountId}`)
        },
      }) as { now?: number }
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          auth,
          request,
          throwingOptions
        )
      ).toEqual({ authorized: false, code: 'authority_error' })

      const throwingAuth = Object.defineProperty(
        { ...auth },
        'accountId',
        {
          enumerable: true,
          get() {
            throw new Error(`secret-auth-${accountId}`)
          },
        }
      ) as AccountAuth
      expect(
        await authorizeRecoveryBaselineHandoff(env, throwingAuth, request, {
          now: BASE_TIME + 110_000,
        })
      ).toEqual({ authorized: false, code: 'session_invalid' })

      const throwingRequest = Object.defineProperty(
        { ...request },
        'accountId',
        {
          enumerable: true,
          get() {
            throw new Error(`secret-req-${accountId}`)
          },
        }
      ) as ContinuityRecoveryHandoffAuthorityRequest
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, throwingRequest, {
          now: BASE_TIME + 110_000,
        })
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      const throwingProxy = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error(`secret-proxy-${accountId}`)
          },
        }
      ) as ContinuityRecoveryHandoffAuthorityRequest
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, throwingProxy, {
          now: BASE_TIME + 110_000,
        })
      ).toEqual({ authorized: false, code: 'binding_mismatch' })

      // Verify env.ACCOUNTS_DB is read at most once per call
      let dbReads = 0
      const countedEnv: ContinuityEnv = {
        get ACCOUNTS_DB() {
          dbReads++
          return d1
        },
      }
      const okRes = await authorizeRecoveryBaselineHandoff(
        countedEnv,
        auth,
        request,
        { now: BASE_TIME + 110_000 }
      )
      expect(okRes.authorized).toBe(true)
      expect(dbReads).toBe(1)

      // Throwing getters must not leak into Sentry or console
      expect(await recorder.events()).toEqual([])
      expect(consoleErrors).toEqual([])
    })

    it('rejects desynced assignment outcomes and inconsistent lastIncidentClass (Finding 3)', async () => {
      const { accountId, auth, request } = await setupStandardHandoff({
        seed: 97,
      })
      const now = BASE_TIME + 110_000

      for (const badOutcome of [
        'not_started',
        'start_failed',
        'stalled',
        'failed',
      ]) {
        d1.db
          .prepare(
            'UPDATE continuity_assignments SET outcome = ? WHERE account_id = ?'
          )
          .run(badOutcome, accountId)
        expect(
          await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
        ).toEqual({ authorized: false, code: 'not_authorized' })
      }
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET outcome = 'in_progress' WHERE account_id = ?`
        )
        .run(accountId)

      // last_incident_class set while had_incident = 0 and 0 incident rows -> sticky_incident_blocked
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET had_incident = 0, last_incident_class = 'data_loss' WHERE account_id = ?`
        )
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // last_incident_class set with valid remediated incident row, yet had_incident = 0 -> sticky_incident_blocked
      const asgRow = d1.db
        .prepare('SELECT id FROM continuity_assignments WHERE account_id = ?')
        .get(accountId) as { id: number }
      d1.db
        .prepare(
          `INSERT INTO continuity_incidents
            (incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
           VALUES ('data_loss', 'test_inc', 'stage-1', ?, 2, 'ios', '1.61.0+1', 1, 'inc-97-1', 1, ?)`
        )
        .run(asgRow.id, BASE_TIME + 1_000)
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1 WHERE id = 1'
        )
        .run()
      const incRow = d1.db
        .prepare('SELECT id FROM continuity_incidents WHERE dedup_key = ?')
        .get('inc-97-1') as { id: number }
      d1.db
        .prepare(
          `INSERT INTO continuity_remediations
            (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
           VALUES (?, 'rem_97', '1.61.0+1', '000001.000061.000000+000000001', ?)`
        )
        .run(incRow.id, BASE_TIME + 2_000)
      d1.db
        .prepare(
          'UPDATE continuity_attempts SET remediation_watermark = ? WHERE account_id = ?'
        )
        .run(incRow.id, accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
    })

    it('validates activeCohortId, frozenMemberCount, and frozen/start timestamps (Finding 4)', async () => {
      const { accountId, auth, request } = await setupStandardHandoff({
        seed: 98,
      })
      const now = BASE_TIME + 110_000

      // active rollout with NULL active_cohort_id
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET active_cohort_id = NULL WHERE id = 1'
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      d1.db
        .prepare(
          `UPDATE continuity_rollout_state SET active_cohort_id = 'stage-1' WHERE id = 1`
        )
        .run()

      // frozen_at = 0
      d1.db
        .prepare(
          `UPDATE continuity_cohorts SET frozen_at = 0 WHERE cohort_id = 'stage-1'`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      d1.db
        .prepare(
          `UPDATE continuity_cohorts SET frozen_at = ? WHERE cohort_id = 'stage-1'`
        )
        .run(BASE_TIME)

      // frozen_member_count = 0
      d1.db
        .prepare(
          `UPDATE continuity_cohorts SET frozen_member_count = 0 WHERE cohort_id = 'stage-1'`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      d1.db
        .prepare(
          `UPDATE continuity_cohorts SET frozen_member_count = 1 WHERE cohort_id = 'stage-1'`
        )
        .run()

      // population_frozen_at = 0
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET population_frozen_at = 0 WHERE id = 1'
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET population_frozen_at = ? WHERE id = 1'
        )
        .run(BASE_TIME)

      // first_started_at = 0
      d1.db
        .prepare(
          'UPDATE continuity_assignments SET first_started_at = 0 WHERE account_id = ?'
        )
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
    })

    it('uses O(1) aggregate SQL across many incidents/remediations and catches corrupted non-top remediation sort keys', async () => {
      const { auth, request } = await setupStandardHandoff({
        seed: 99,
        appBuild: '1.65.0+1',
      })
      const now = BASE_TIME + 110_000

      // Seed 25 remediated incidents on an unrelated cohort (including semver-only build without +build)
      for (let i = 1; i <= 25; i++) {
        d1.db
          .prepare(
            `INSERT INTO continuity_incidents
              (incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
             VALUES ('checksum_mismatch', 'hist_inc', 'other-cohort', NULL, 2, 'android', '1.60.0+1', 1, ?, 1, ?)`
          )
          .run(`hist-inc-${i}`, BASE_TIME + i)
        const inc = d1.db
          .prepare('SELECT id FROM continuity_incidents WHERE dedup_key = ?')
          .get(`hist-inc-${i}`) as { id: number }
        const fixedBuild = i === 25 ? '1.65.0' : `1.61.0+${i}`
        const fixedSortKey =
          i === 25
            ? '000001.000065.000000+000000000'
            : `000001.000061.000000+${String(i).padStart(9, '0')}`
        d1.db
          .prepare(
            `INSERT INTO continuity_remediations
              (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
             VALUES (?, 'rem_hist', ?, ?, ?)`
          )
          .run(inc.id, fixedBuild, fixedSortKey, BASE_TIME + i + 100)
      }
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 25 WHERE id = 1'
        )
        .run()

      // Capture exact batch result row counts — every query must return <= 1 row!
      const origBatch = d1.batch.bind(d1)
      let maxRowsPerStatement = 0
      vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
        const results = await origBatch(stmts)
        for (const r of results) {
          if (Array.isArray(r.results) && r.results.length > maxRowsPerStatement) {
            maxRowsPerStatement = r.results.length
          }
        }
        return results
      })

      const okRes = await authorizeRecoveryBaselineHandoff(env, auth, request, {
        now,
      })
      expect(okRes.authorized).toBe(true)
      expect(maxRowsPerStatement).toBeLessThanOrEqual(1)

      // Corrupt a non-top remediation row's sort key (claims 2.0.0+1 with 000000... sort key) -> caught in SQL!
      d1.db
        .prepare(
          `UPDATE continuity_remediations
           SET fixed_app_build = '2.0.0+1', fixed_app_build_sort_key = '000000.000000.000000+000000000'
           WHERE incident_id = (SELECT id FROM continuity_incidents WHERE dedup_key = 'hist-inc-1')`
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'build_below_minimum' })
    })

    it('permits demonstrably unaffected in_progress returning-device recovery during an incident pause while keeping global starts paused and blocking affected, group, dest-platform, unscoped, ambiguous, malformed, and verified-recheck cases', async () => {
      const db = continuityDb(d1)
      const iosAccountId = syntheticId(0x11, 101)
      const iosSessionId = syntheticId(0x22, 101)
      const androidAccountId = syntheticId(0x11, 102)
      const androidSessionId = syntheticId(0x22, 102)
      const androidSiblingId = syntheticId(0x11, 103)
      const androidSiblingSessionId = syntheticId(0x22, 103)
      const crossDestAccountId = syntheticId(0x11, 104)
      const crossDestSessionId = syntheticId(0x22, 104)
      const unstartedIosId = syntheticId(0x11, 105)

      seedAccountWithProof({ accountId: iosAccountId, seed: 101 })
      const iosAuth = seedSession({
        accountId: iosAccountId,
        sessionId: iosSessionId,
        seed: 101,
        platform: 'ios',
      })
      seedAccountWithProof({ accountId: androidAccountId, seed: 102 })
      const androidAuth = seedSession({
        accountId: androidAccountId,
        sessionId: androidSessionId,
        seed: 102,
        platform: 'android',
      })
      seedAccountWithProof({ accountId: androidSiblingId, seed: 103 })
      const androidSiblingAuth = seedSession({
        accountId: androidSiblingId,
        sessionId: androidSiblingSessionId,
        seed: 103,
        platform: 'android',
      })
      seedAccountWithProof({ accountId: crossDestAccountId, seed: 104 })
      const crossDestAuth = seedSession({
        accountId: crossDestAccountId,
        sessionId: crossDestSessionId,
        seed: 104,
        platform: 'android',
      })
      seedAccountWithProof({ accountId: unstartedIosId, seed: 105 })

      await setupActiveCohort([
        {
          accountId: iosAccountId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
        {
          accountId: androidAccountId,
          priorData: true,
          isCanary: true,
          platform: 'android',
          appBuild: '1.61.0+1',
        },
        {
          accountId: androidSiblingId,
          priorData: true,
          isCanary: true,
          platform: 'android',
          appBuild: '1.61.0+1',
        },
        {
          accountId: crossDestAccountId,
          priorData: true,
          isCanary: true,
          platform: 'ios', // frozen assignment is ios, attempts run on android
          appBuild: '1.61.0+1',
        },
        {
          accountId: unstartedIosId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
      ])

      // Stage in-flight attempts at BASE_TIME + 100 (exact joint repro timing).
      const iosSrc = await stageReturning({
        accountId: iosAccountId,
        platform: 'ios',
        idempotencyKey: 'joint-ios-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100,
      })
      const androidSrc = await stageReturning({
        accountId: androidAccountId,
        platform: 'android',
        idempotencyKey: 'joint-and-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100,
      })
      const androidSiblingSrc = await stageReturning({
        accountId: androidSiblingId,
        platform: 'android',
        idempotencyKey: 'joint-andsib-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100,
      })
      const crossDestSrc = await stageReturning({
        accountId: crossDestAccountId,
        platform: 'android',
        idempotencyKey: 'joint-cross-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100,
      })

      // Real writer: Android-scoped checksum_mismatch auto-pauses rollout at +500.
      const andInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'android_probe_mismatch',
        dedupKey: 'joint-and-inc-1',
        accountId: androidAccountId,
        attemptId: androidSrc.attemptId,
        now: BASE_TIME + 500,
      })
      expect(andInc.ok && andInc.rolloutStatus).toBe('paused')
      if (!andInc.ok) throw new Error('expected android incident')

      // Global new starts remain paused!
      expect(await canStartMigration(env, unstartedIosId)).toEqual({
        allowed: false,
        reason: 'rollout_paused',
      })

      // Expired iOS attempt opens recovery at +100000 via real guard.ts.
      const iosDest = await openRecovery({
        accountId: iosAccountId,
        platform: 'ios',
        idempotencyKey: 'joint-ios-rec-2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100_000,
      })

      // Positive control: unaffected in_progress iOS recovery is AUTHORIZED during pause!
      const iosRes = await authorizeRecoveryBaselineHandoff(
        env,
        iosAuth,
        makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
        { now: BASE_TIME + 110_000 }
      )
      expect(iosRes).toEqual<ContinuityRecoveryHandoffAuthorization>({
        authorized: true,
        accountId: iosAccountId,
        migrationVersion: V2,
        sessionId: iosSessionId,
        source: bindingOf(iosSrc),
        destination: bindingOf(iosDest),
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        targetKeyGeneration: 1,
        isRecovery: true,
        isCurrentAttempt: true,
        attemptStatus: 'started',
        deadlineAt: iosDest.deadlineAt,
        rolloutStatus: 'paused',
        verificationAndRecoveryOpen: true,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
        unremediatedIncidentBlocking: false,
      })

      // Negative control 1: affected Android assignment is BLOCKED.
      const androidDest = await openRecovery({
        accountId: androidAccountId,
        platform: 'android',
        idempotencyKey: 'joint-and-rec-2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          androidAuth,
          makeRequest({
            auth: androidAuth,
            source: androidSrc,
            destination: androidDest,
          }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Negative control 2: matching (cohort, platform) Android sibling is BLOCKED.
      const androidSiblingDest = await openRecovery({
        accountId: androidSiblingId,
        platform: 'android',
        idempotencyKey: 'joint-andsib-rec-2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          androidSiblingAuth,
          makeRequest({
            auth: androidSiblingAuth,
            source: androidSiblingSrc,
            destination: androidSiblingDest,
          }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Negative control 3: frozen assignment is ios, but destination platform is android -> BLOCKED.
      const crossDest = await openRecovery({
        accountId: crossDestAccountId,
        platform: 'android',
        idempotencyKey: 'joint-cross-rec-2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          crossDestAuth,
          makeRequest({
            auth: crossDestAuth,
            source: crossDestSrc,
            destination: crossDest,
          }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Negative control 4: ambiguous cohort incident with omitted platform (defaults to 'dev') -> BLOCKS iOS!
      const ambigInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'lockout',
        summaryCode: 'ambig_cohort_lockout',
        dedupKey: 'joint-ambig-1',
        cohortId: 'stage-1',
        now: BASE_TIME + 101_000,
      })
      expect(ambigInc.ok).toBe(true)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          iosAuth,
          makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
      // Clean up ambiguous incident + decrement sticky_incident_total to test unscoped independently
      if (!ambigInc.ok) throw new Error('expected ambigInc')
      d1.db
        .prepare('DELETE FROM continuity_owner_alerts WHERE incident_id = ?')
        .run(ambigInc.incidentNumber)
      d1.db
        .prepare('DELETE FROM continuity_incidents WHERE id = ?')
        .run(ambigInc.incidentNumber)
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1, pause_incident_id = ? WHERE id = 1'
        )
        .run(andInc.incidentNumber)

      // Negative control 5: unscoped incident -> BLOCKS iOS!
      const unscopedInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'accepted_downgrade',
        summaryCode: 'global_downgrade',
        dedupKey: 'joint-unscoped-1',
        now: BASE_TIME + 102_000,
      })
      expect(unscopedInc.ok).toBe(true)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          iosAuth,
          makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
      if (!unscopedInc.ok) throw new Error('expected unscopedInc')
      d1.db
        .prepare('DELETE FROM continuity_owner_alerts WHERE incident_id = ?')
        .run(unscopedInc.incidentNumber)
      d1.db
        .prepare('DELETE FROM continuity_incidents WHERE id = ?')
        .run(unscopedInc.incidentNumber)
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1, pause_incident_id = ? WHERE id = 1'
        )
        .run(andInc.incidentNumber)

      // Negative control 6: malformed incident row (invalid cohort_id) -> BLOCKS iOS!
      d1.db
        .prepare(
          `UPDATE continuity_incidents SET cohort_id = 'INVALID COHORT' WHERE id = ?`
        )
        .run(andInc.incidentNumber)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          iosAuth,
          makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
      d1.db
        .prepare(
          `UPDATE continuity_incidents SET cohort_id = 'stage-1' WHERE id = ?`
        )
        .run(andInc.incidentNumber)

      // Negative control 7: once Android incident IS remediated with higher fixedAppBuild,
      // build floor still blocks iOS on old 1.61.0+1!
      await recordRemediation(db, {
        incidentNumber: andInc.incidentNumber,
        remediationCode: 'fix_android_162',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 105_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          iosAuth,
          makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'build_below_minimum' })
    })

    it('preserves strict pause-wide remediation gate for verified assignment rechecks even when only another platform incident remains unremediated', async () => {
      const db = continuityDb(d1)
      const verifiedIosId = syntheticId(0x11, 110)
      const verifiedIosSessionId = syntheticId(0x22, 110)
      seedAccountWithProof({ accountId: verifiedIosId, seed: 110 })
      const verifiedIosAuth = seedSession({
        accountId: verifiedIosId,
        sessionId: verifiedIosSessionId,
        seed: 110,
        platform: 'ios',
      })
      await setupActiveCohort([
        {
          accountId: verifiedIosId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
      ])

      const att1 = await stageReturning({
        accountId: verifiedIosId,
        platform: 'ios',
        idempotencyKey: 'ver-wide-1',
        now: BASE_TIME + 100,
      })
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'verified', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 1_000, att1.attemptId)
      d1.db
        .prepare(
          `UPDATE continuity_assignments
           SET outcome = 'verified', verified_at = ?, verified_app_build = '1.61.0+1', verified_device_mode = 'returning_device'
           WHERE account_id = ?`
        )
        .run(BASE_TIME + 1_000, verifiedIosId)

      // Incident #1 affects (stage-1, ios); remediate it so guard.ts lets verifiedIosId open att2.
      const iosInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'permission_regression',
        summaryCode: 'ios_perm',
        dedupKey: 'ver-wide-ios-inc',
        cohortId: 'stage-1',
        platform: 'ios',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 2_000,
      })
      if (!iosInc.ok) throw new Error('expected iosInc')
      await recordRemediation(db, {
        incidentNumber: iosInc.incidentNumber,
        remediationCode: 'rem_ios',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 3_000,
      })

      const att2 = await openRecovery({
        accountId: verifiedIosId,
        platform: 'ios',
        appBuild: '1.62.0+1',
        idempotencyKey: 'ver-wide-2',
        now: BASE_TIME + 4_000,
      })

      // Before any second incident, verified recheck is authorized.
      const okBefore = await authorizeRecoveryBaselineHandoff(
        env,
        verifiedIosAuth,
        makeRequest({ auth: verifiedIosAuth, source: att1, destination: att2 }),
        { now: BASE_TIME + 5_000 }
      )
      expect(okBefore.authorized).toBe(true)

      // Now an unrelated Android incident arrives in the SAME pause window (unremediated).
      // Verified assignment rechecks MUST remain blocked pause-wide!
      const andInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'android_second_inc',
        dedupKey: 'ver-wide-and-inc',
        cohortId: 'stage-1',
        platform: 'android',
        appBuild: '1.62.0+1',
        hadPriorData: true,
        now: BASE_TIME + 6_000,
      })
      expect(andInc.ok).toBe(true)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          verifiedIosAuth,
          makeRequest({ auth: verifiedIosAuth, source: att1, destination: att2 }),
          { now: BASE_TIME + 7_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
    })
  })

  describe('state-integrity review regressions (post-#1680)', () => {
    it('fails closed when sticky_incident_total disagrees in either direction with actual v2 count while ignoring non-v2 rows', async () => {
      const db = continuityDb(d1)
      const { auth, request } = await setupStandardHandoff({
        seed: 120,
        appBuild: '1.62.0+1',
      })
      const now = BASE_TIME + 110_000

      // Seed one remediated unrelated v2 incident with matching sticky_incident_total = 1.
      d1.db
        .prepare(
          `INSERT INTO continuity_incidents
            (incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
           VALUES ('checksum_mismatch', 'other_v2_inc', 'other-cohort', NULL, 2, 'android', '1.61.0+1', 1, 'sticky-dir-v2-1', 1, ?)`
        )
        .run(BASE_TIME + 1_000)
      const inc1 = d1.db
        .prepare('SELECT id FROM continuity_incidents WHERE dedup_key = ?')
        .get('sticky-dir-v2-1') as { id: number }
      await recordRemediation(db, {
        incidentNumber: inc1.id,
        remediationCode: 'rem_sticky_dir_1',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 2_000,
      })

      // Undercounted sticky_incident_total (0 < 1 actual v2 row) -> fails closed!
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Exact match (1 === 1) -> authorized!
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1 WHERE id = 1'
        )
        .run()
      const okExact = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        request,
        { now }
      )
      expect(okExact.authorized).toBe(true)

      // Overcounted sticky_incident_total (2 > 1 actual v2 row) -> fails closed!
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 2 WHERE id = 1'
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Non-v2 row (migration_version = 1) does not break exact v2 count match.
      d1.db
        .prepare(
          `INSERT INTO continuity_incidents
            (incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
           VALUES ('checksum_mismatch', 'v1_row', 'other-cohort', NULL, 1, 'android', '1.61.0+1', 1, 'sticky-dir-v1-1', 1, ?)`
        )
        .run(BASE_TIME + 3_000)
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1 WHERE id = 1'
        )
        .run()
      const okWithV1 = await authorizeRecoveryBaselineHandoff(
        env,
        auth,
        request,
        { now }
      )
      expect(okWithV1.authorized).toBe(true)

      // Undercounted sticky_incident_total during an incident pause (1 < 2 v2 rows) -> fails closed!
      const inc2 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'other_v2_inc_2',
        dedupKey: 'sticky-dir-v2-2',
        cohortId: 'other-cohort',
        platform: 'android',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 4_000,
      })
      expect(inc2.ok).toBe(true)
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1 WHERE id = 1'
        )
        .run()
      expect(
        await authorizeRecoveryBaselineHandoff(env, auth, request, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
    })

    it('fails closed when incident pause pause_incident_id differs from MAX v2 incident id (even unrelated or remediated) while preserving actual legacy paused rows', async () => {
      const db = continuityDb(d1)
      const iosAccountId = syntheticId(0x11, 121)
      const iosSessionId = syntheticId(0x22, 121)
      const verifiedIosId = syntheticId(0x11, 122)
      const verifiedIosSessionId = syntheticId(0x22, 122)
      seedAccountWithProof({ accountId: iosAccountId, seed: 121 })
      const iosAuth = seedSession({
        accountId: iosAccountId,
        sessionId: iosSessionId,
        seed: 121,
        platform: 'ios',
      })
      seedAccountWithProof({ accountId: verifiedIosId, seed: 122 })
      const verifiedIosAuth = seedSession({
        accountId: verifiedIosId,
        sessionId: verifiedIosSessionId,
        seed: 122,
        platform: 'ios',
      })

      await setupActiveCohort([
        {
          accountId: iosAccountId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
        {
          accountId: verifiedIosId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
      ])

      const iosSrc = await stageReturning({
        accountId: iosAccountId,
        platform: 'ios',
        appBuild: '1.61.0+1',
        idempotencyKey: 'pause-max-ios-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100,
      })
      const verSrc = await stageReturning({
        accountId: verifiedIosId,
        platform: 'ios',
        appBuild: '1.61.0+1',
        idempotencyKey: 'pause-max-ver-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100,
      })
      d1.db
        .prepare(
          `UPDATE continuity_attempts SET status = 'verified', completed_at = ? WHERE id = ?`
        )
        .run(BASE_TIME + 500, verSrc.attemptId)
      d1.db
        .prepare(
          `UPDATE continuity_assignments
           SET outcome = 'verified', verified_at = ?, verified_app_build = '1.61.0+1', verified_device_mode = 'returning_device'
           WHERE account_id = ?`
        )
        .run(BASE_TIME + 500, verifiedIosId)

      // Two unrelated Android incidents in the same pause window.
      const inc1 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'and_inc_1',
        dedupKey: 'pause-max-inc-1',
        cohortId: 'stage-1',
        platform: 'android',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 1_000,
      })
      const inc2 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'and_inc_2',
        dedupKey: 'pause-max-inc-2',
        cohortId: 'stage-1',
        platform: 'android',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 2_000,
      })
      if (!inc1.ok || !inc2.ok) throw new Error('expected incidents')

      const iosDest = await openRecovery({
        accountId: iosAccountId,
        platform: 'ios',
        appBuild: '1.62.0+1',
        idempotencyKey: 'pause-max-ios-rec-2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100_000,
      })

      // Positive control: consistent pause_incident_id === MAX (inc2) allows unaffected in_progress iOS recovery.
      const okConsistent = await authorizeRecoveryBaselineHandoff(
        env,
        iosAuth,
        makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
        { now: BASE_TIME + 110_000 }
      )
      expect(okConsistent.authorized).toBe(true)

      // Corrupted pause_incident_id rewound to inc1 (< MAX inc2, unrelated unremediated) -> fails closed!
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET pause_incident_id = ? WHERE id = 1'
        )
        .run(inc1.incidentNumber)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          iosAuth,
          makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Even if BOTH incidents are remediated, stale pause_incident_id = inc1 (< MAX inc2) still fails closed!
      await recordRemediation(db, {
        incidentNumber: inc1.incidentNumber,
        remediationCode: 'rem_pmax_1',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 3_000,
      })
      await recordRemediation(db, {
        incidentNumber: inc2.incidentNumber,
        remediationCode: 'rem_pmax_2',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 4_000,
      })
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          iosAuth,
          makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Legacy paused row (pause_first_incident_id = NULL) with stale pause_incident_id = inc1 (< MAX inc2) -> fails closed!
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET pause_first_incident_id = NULL, pause_incident_id = ? WHERE id = 1'
        )
        .run(inc1.incidentNumber)
      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          iosAuth,
          makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
          { now: BASE_TIME + 110_000 }
        )
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Positive control: actual legacy paused row (pause_first_incident_id = NULL, pause_incident_id = MAX inc2) IS PRESERVED!
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET pause_first_incident_id = NULL, pause_incident_id = ? WHERE id = 1'
        )
        .run(inc2.incidentNumber)
      const okLegacyInProgress = await authorizeRecoveryBaselineHandoff(
        env,
        iosAuth,
        makeRequest({ auth: iosAuth, source: iosSrc, destination: iosDest }),
        { now: BASE_TIME + 110_000 }
      )
      expect(okLegacyInProgress.authorized).toBe(true)

      // Positive control: actual legacy paused row also works for verified affected recheck once all pause incidents are remediated!
      const iosInc3 = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'permission_regression',
        summaryCode: 'ios_inc_3',
        dedupKey: 'pause-max-inc-3',
        cohortId: 'stage-1',
        platform: 'ios',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 5_000,
      })
      if (!iosInc3.ok) throw new Error('expected iosInc3')
      await recordRemediation(db, {
        incidentNumber: iosInc3.incidentNumber,
        remediationCode: 'rem_pmax_3',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 6_000,
      })
      // Keep legacy NULL pause_first_incident_id with accurate MAX pause_incident_id = iosInc3.
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET pause_first_incident_id = NULL, pause_incident_id = ? WHERE id = 1'
        )
        .run(iosInc3.incidentNumber)
      const verDest = await openRecovery({
        accountId: verifiedIosId,
        platform: 'ios',
        appBuild: '1.62.0+1',
        idempotencyKey: 'pause-max-ver-rec-2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100_000,
      })
      const okLegacyVerified = await authorizeRecoveryBaselineHandoff(
        env,
        verifiedIosAuth,
        makeRequest({
          auth: verifiedIosAuth,
          source: verSrc,
          destination: verDest,
        }),
        { now: BASE_TIME + 110_000 }
      )
      expect(okLegacyVerified.authorized).toBe(true)

      // Positive control: non-v2 row with higher id does NOT break v2 pause_incident_id === MAX(v2 id).
      d1.db
        .prepare(
          `INSERT INTO continuity_incidents
            (incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
           VALUES ('checksum_mismatch', 'v1_higher', 'other-cohort', NULL, 1, 'android', '1.61.0+1', 1, 'pause-max-v1-higher', 1, ?)`
        )
        .run(BASE_TIME + 7_000)
      const okLegacyWithV1 = await authorizeRecoveryBaselineHandoff(
        env,
        verifiedIosAuth,
        makeRequest({
          auth: verifiedIosAuth,
          source: verSrc,
          destination: verDest,
        }),
        { now: BASE_TIME + 110_000 }
      )
      expect(okLegacyWithV1.authorized).toBe(true)
    })

    it('fails closed on invalid assignment.platform while preserving legitimate cross-platform assignment and stronger denial on either platform', async () => {
      const accountId = syntheticId(0x11, 123)
      const sessionId = syntheticId(0x22, 123)
      seedAccountWithProof({ accountId, seed: 123 })
      const androidAuth = seedSession({
        accountId,
        sessionId,
        seed: 123,
        platform: 'android',
      })

      // Frozen assignment platform is 'ios'; attempts run legitimately on 'android'.
      await setupActiveCohort([
        {
          accountId,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
      ])
      const src = await stageReturning({
        accountId,
        platform: 'android',
        appBuild: '1.61.0+1',
        idempotencyKey: 'xplat-src-1',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100,
      })
      const dest = await openRecovery({
        accountId,
        platform: 'android',
        appBuild: '1.61.0+1',
        idempotencyKey: 'xplat-dest-2',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 100_000,
      })
      const req = makeRequest({
        auth: androidAuth,
        source: src,
        destination: dest,
      })
      const now = BASE_TIME + 110_000

      // Positive control 1: legitimate cross-platform assignment (frozen ios, attempts android) is AUTHORIZED under active rollout.
      const okActive = await authorizeRecoveryBaselineHandoff(
        env,
        androidAuth,
        req,
        { now }
      )
      expect(okActive.authorized).toBe(true)

      // Regression: corrupted assignment.platform fails closed!
      for (const badPlatform of ['windows', '', 'IOS', 'ios ', 'mac']) {
        d1.db
          .prepare(
            'UPDATE continuity_assignments SET platform = ? WHERE account_id = ?'
          )
          .run(badPlatform, accountId)
        expect(
          await authorizeRecoveryBaselineHandoff(env, androidAuth, req, { now })
        ).toEqual({ authorized: false, code: 'not_authorized' })
      }
      // Restore valid frozen platform 'ios'.
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET platform = 'ios' WHERE account_id = ?`
        )
        .run(accountId)

      // Positive control 2: during an incident pause with an unremediated 'web' incident (neither frozen 'ios' nor dest 'android'),
      // legitimate cross-platform in_progress recovery remains AUTHORIZED.
      const webInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'web_only_inc',
        dedupKey: 'xplat-web-inc',
        cohortId: 'stage-1',
        platform: 'web',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 101_000,
      })
      if (!webInc.ok) throw new Error('expected webInc')
      const okPausedUnrelated = await authorizeRecoveryBaselineHandoff(
        env,
        androidAuth,
        req,
        { now }
      )
      expect(okPausedUnrelated.authorized).toBe(true)

      // Corrupted assignment.platform also fails closed during incident pause!
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET platform = 'corrupted' WHERE account_id = ?`
        )
        .run(accountId)
      expect(
        await authorizeRecoveryBaselineHandoff(env, androidAuth, req, { now })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET platform = 'ios' WHERE account_id = ?`
        )
        .run(accountId)

      // Stronger denial preserved 1: unremediated incident on frozen platform ('ios') BLOCKS cross-platform 'android' attempt!
      const iosInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'lockout',
        summaryCode: 'frozen_ios_inc',
        dedupKey: 'xplat-ios-inc',
        cohortId: 'stage-1',
        platform: 'ios',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 102_000,
      })
      if (!iosInc.ok) throw new Error('expected iosInc')
      expect(
        await authorizeRecoveryBaselineHandoff(env, androidAuth, req, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

      // Remove iosInc and test stronger denial preserved 2: unremediated incident on destination platform ('android') BLOCKS!
      d1.db
        .prepare('DELETE FROM continuity_owner_alerts WHERE incident_id = ?')
        .run(iosInc.incidentNumber)
      d1.db
        .prepare('DELETE FROM continuity_incidents WHERE id = ?')
        .run(iosInc.incidentNumber)
      d1.db
        .prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 1, pause_incident_id = ? WHERE id = 1'
        )
        .run(webInc.incidentNumber)

      const andInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'dest_and_inc',
        dedupKey: 'xplat-and-inc',
        cohortId: 'stage-1',
        platform: 'android',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 103_000,
      })
      if (!andInc.ok) throw new Error('expected andInc')
      expect(
        await authorizeRecoveryBaselineHandoff(env, androidAuth, req, { now })
      ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
    })

    it('matches guard.ts frozen-platform-only + own-assignment affectedByPauseIncident eligibility for verified assignment rechecks (not expanded by destination platform)', async () => {
      const db = continuityDb(d1)
      const unaffectedVerId = syntheticId(0x11, 124)
      const unaffectedVerSessId = syntheticId(0x22, 124)
      const frozenAffectedVerId = syntheticId(0x11, 125)
      const frozenAffectedVerSessId = syntheticId(0x22, 125)
      const ownAssignVerId = syntheticId(0x11, 126)
      const ownAssignVerSessId = syntheticId(0x22, 126)

      seedAccountWithProof({ accountId: unaffectedVerId, seed: 124 })
      const unaffectedVerAuth = seedSession({
        accountId: unaffectedVerId,
        sessionId: unaffectedVerSessId,
        seed: 124,
        platform: 'android',
      })
      seedAccountWithProof({ accountId: frozenAffectedVerId, seed: 125 })
      const frozenAffectedVerAuth = seedSession({
        accountId: frozenAffectedVerId,
        sessionId: frozenAffectedVerSessId,
        seed: 125,
        platform: 'android',
      })
      seedAccountWithProof({ accountId: ownAssignVerId, seed: 126 })
      const ownAssignVerAuth = seedSession({
        accountId: ownAssignVerId,
        sessionId: ownAssignVerSessId,
        seed: 126,
        platform: 'android',
      })

      await setupActiveCohort([
        {
          accountId: unaffectedVerId,
          priorData: true,
          isCanary: true,
          platform: 'ios', // frozen ios; incident will be android-only!
          appBuild: '1.61.0+1',
        },
        {
          accountId: frozenAffectedVerId,
          priorData: true,
          isCanary: true,
          platform: 'web', // frozen web; incident will be on (stage-1, web)
          appBuild: '1.61.0+1',
        },
        {
          accountId: ownAssignVerId,
          priorData: true,
          isCanary: true,
          platform: 'ios', // frozen ios; own assignment_id will be on incident
          appBuild: '1.61.0+1',
        },
      ])

      // Stage and verify all three assignments on android (legitimate cross-platform attempts).
      const src1 = await stageReturning({
        accountId: unaffectedVerId,
        platform: 'android',
        appBuild: '1.61.0+1',
        idempotencyKey: 'ver-elig-1-src',
        now: BASE_TIME + 100,
      })
      const src2 = await stageReturning({
        accountId: frozenAffectedVerId,
        platform: 'android',
        appBuild: '1.61.0+1',
        idempotencyKey: 'ver-elig-2-src',
        now: BASE_TIME + 100,
      })
      const src3 = await stageReturning({
        accountId: ownAssignVerId,
        platform: 'android',
        appBuild: '1.61.0+1',
        idempotencyKey: 'ver-elig-3-src',
        now: BASE_TIME + 100,
      })

      for (const [accId, src] of [
        [unaffectedVerId, src1],
        [frozenAffectedVerId, src2],
        [ownAssignVerId, src3],
      ] as const) {
        d1.db
          .prepare(
            `UPDATE continuity_attempts SET status = 'verified', completed_at = ? WHERE id = ?`
          )
          .run(BASE_TIME + 500, src.attemptId)
        d1.db
          .prepare(
            `UPDATE continuity_assignments
             SET outcome = 'verified', verified_at = ?, verified_app_build = '1.61.0+1', verified_device_mode = 'returning_device'
             WHERE account_id = ?`
          )
          .run(BASE_TIME + 500, accId)
      }

      // Case 1 (Regression): Remediated incident scoped to (stage-1, android) ONLY.
      const andInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'permission_regression',
        summaryCode: 'and_only_recheck',
        dedupKey: 'ver-elig-and-inc',
        cohortId: 'stage-1',
        platform: 'android',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 1_000,
      })
      if (!andInc.ok) throw new Error('expected andInc')
      const rem1 = await recordRemediation(db, {
        incidentNumber: andInc.incidentNumber,
        remediationCode: 'rem_ver_elig_and',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 2_000,
      })
      if (!rem1.ok) throw new Error('expected rem1')

      // Real guard.ts refuses verified recheck for unaffectedVerId (frozen platform is 'ios', NOT 'android').
      const guardRefusal = await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: unaffectedVerId,
        idempotencyKey: 'ver-elig-1-guard-check',
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        platform: 'android',
        appBuild: '1.62.0+1',
        now: BASE_TIME + 3_000,
      })
      expect(guardRefusal).toEqual({ ok: false, code: 'already_verified' })

      // Synthesize a crafted/stray recovery attempt #2 on platform='android' for unaffectedVerId
      // with valid watermark and build — previously authorized because affectedByPauseIncident
      // erroneously expanded eligibility by destPlatformSql ('android')!
      const asg1 = d1.db
        .prepare('SELECT id FROM continuity_assignments WHERE account_id = ?')
        .get(unaffectedVerId) as { id: number }
      const rem1Row = d1.db
        .prepare('SELECT id FROM continuity_remediations WHERE incident_id = ?')
        .get(andInc.incidentNumber) as { id: number }
      const craftedDestId = 'craftedDestAttempt0001'
      const craftedChallenge = 'craftedChallengeToken0000000001'
      const craftedProbeToken = 'craftedProbeToken00001'
      d1.db
        .prepare(
          `INSERT INTO continuity_attempts (
            id, assignment_id, account_id, cohort_id, migration_version,
            attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
            had_prior_data, platform, app_build, app_build_sort_key,
            idempotency_key, challenge, probe_object_token, status,
            started_at, deadline_at, remediation_watermark
          ) VALUES (?, ?, ?, 'stage-1', 2, 2, 1, 1, 'returning_device', 1, 1, 'android', '1.62.0+1', '000001.000062.000000+000000001', 'crafted-idem-1', ?, ?, 'started', ?, ?, ?)`
        )
        .run(
          craftedDestId,
          asg1.id,
          unaffectedVerId,
          craftedChallenge,
          craftedProbeToken,
          BASE_TIME + 3_000,
          BASE_TIME + 63_000,
          rem1Row.id
        )
      d1.db
        .prepare(
          `UPDATE continuity_assignments
           SET current_attempt_id = ?, attempt_count = 2
           WHERE id = ?`
        )
        .run(craftedDestId, asg1.id)

      expect(
        await authorizeRecoveryBaselineHandoff(
          env,
          unaffectedVerAuth,
          makeRequest({
            auth: unaffectedVerAuth,
            source: src1,
            destination: {
              attemptId: craftedDestId,
              challenge: craftedChallenge,
              probeObjectToken: craftedProbeToken,
            },
          }),
          { now: BASE_TIME + 5_000 }
        )
      ).toEqual({ authorized: false, code: 'not_authorized' })

      // Case 2 (Positive control): Remediated incident on frozen platform (stage-1, web)
      // makes frozenAffectedVerId eligible in guard.ts AND recoveryAuthority.ts even when rechecked on android!
      const webInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'web_frozen_recheck',
        dedupKey: 'ver-elig-web-inc',
        cohortId: 'stage-1',
        platform: 'web',
        appBuild: '1.61.0+1',
        hadPriorData: true,
        now: BASE_TIME + 6_000,
      })
      if (!webInc.ok) throw new Error('expected webInc')
      await recordRemediation(db, {
        incidentNumber: webInc.incidentNumber,
        remediationCode: 'rem_ver_elig_web',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 7_000,
      })

      const dest2 = await openRecovery({
        accountId: frozenAffectedVerId,
        platform: 'android', // cross-platform recheck of frozen 'web' assignment
        appBuild: '1.62.0+1',
        idempotencyKey: 'ver-elig-2-dest',
        now: BASE_TIME + 8_000,
      })
      const okFrozenPlatform = await authorizeRecoveryBaselineHandoff(
        env,
        frozenAffectedVerAuth,
        makeRequest({
          auth: frozenAffectedVerAuth,
          source: src2,
          destination: dest2,
        }),
        { now: BASE_TIME + 9_000 }
      )
      expect(okFrozenPlatform.authorized).toBe(true)

      // Case 3 (Positive control): Remediated incident directly linked to own assignment_id
      // (even with incident platform='android' while frozen assignment.platform='ios') makes ownAssignVerId eligible!
      const ownInc = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'lockout',
        summaryCode: 'own_assign_recheck',
        dedupKey: 'ver-elig-own-inc',
        accountId: ownAssignVerId,
        attemptId: src3.attemptId, // records assignment_id = ownAssignVerId's id, platform = 'android'
        now: BASE_TIME + 10_000,
      })
      if (!ownInc.ok) throw new Error('expected ownInc')
      // Restore outcome='verified' (recordConfirmedIncident flips it to 'failed') to exercise verified-recheck path.
      d1.db
        .prepare(
          `UPDATE continuity_assignments SET outcome = 'verified' WHERE account_id = ?`
        )
        .run(ownAssignVerId)
      await recordRemediation(db, {
        incidentNumber: ownInc.incidentNumber,
        remediationCode: 'rem_ver_elig_own',
        fixedAppBuild: '1.62.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 11_000,
      })

      const dest3 = await openRecovery({
        accountId: ownAssignVerId,
        platform: 'android',
        appBuild: '1.62.0+1',
        idempotencyKey: 'ver-elig-3-dest',
        now: BASE_TIME + 12_000,
      })

      // Also assert single db.batch call (zero extra round trips) and <= 1 row per statement!
      const origBatch = d1.batch.bind(d1)
      let batchCalls = 0
      let maxRowsPerStatement = 0
      vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
        batchCalls++
        const results = await origBatch(stmts)
        for (const r of results) {
          if (
            Array.isArray(r.results) &&
            r.results.length > maxRowsPerStatement
          ) {
            maxRowsPerStatement = r.results.length
          }
        }
        return results
      })

      const okOwnAssign = await authorizeRecoveryBaselineHandoff(
        env,
        ownAssignVerAuth,
        makeRequest({
          auth: ownAssignVerAuth,
          source: src3,
          destination: dest3,
        }),
        { now: BASE_TIME + 13_000 }
      )
      expect(okOwnAssign.authorized).toBe(true)
      expect(batchCalls).toBe(1)
      expect(maxRowsPerStatement).toBeLessThanOrEqual(1)
    })
  })
})

describe('authorizeRecoveryHandoffWire', () => {
  const MIGRATIONS_DIR = fileURLToPath(
    new URL('../../migrations/accounts', import.meta.url)
  )

  const makeWireRequest = (params: {
    auth: AccountAuth
    source: { attemptId: string; challenge: string; probeObjectToken: string }
    destination: {
      attemptId: string
      challenge: string
      probeObjectToken: string
    }
    targetKeyEpoch?: number
    targetKeyGeneration?: number
  }): ContinuityRecoveryHandoffWireRequest => ({
    accountId: params.auth.accountId,
    migrationVersion: V2,
    sessionId: params.auth.sessionId,
    source: bindingOf(params.source),
    destination: bindingOf(params.destination),
    deviceMode: 'returning_device',
    targetKeyEpoch: params.targetKeyEpoch ?? params.auth.keyEpoch ?? 1,
    targetKeyGeneration: params.targetKeyGeneration ?? 1,
  })

  const setupGapHandoff = async (options: {
    seed: number
    skippedCount: number
    platform?: ContinuityPlatform
    keyEpoch?: number
    proofGeneration?: number
    appBuild?: string
    useSweepTimeout?: boolean
  }) => {
    const platform = options.platform ?? 'ios'
    const keyEpoch = options.keyEpoch ?? 1
    const proofGeneration = options.proofGeneration ?? 1
    const appBuild = options.appBuild ?? '1.61.0+1'
    const accountId = syntheticId(0x41, options.seed)
    const sessionId = syntheticId(0x51, options.seed)

    seedAccountWithProof({
      accountId,
      seed: options.seed + 500,
      keyEpoch,
      proofGeneration,
    })
    const auth = seedSession({
      accountId,
      sessionId,
      seed: options.seed + 500,
      platform,
      keyEpoch,
    })
    await setupActiveCohort([
      {
        accountId,
        priorData: true,
        isCanary: true,
        platform,
        appBuild,
      },
    ])

    let t = BASE_TIME + 1_000
    const source = await stageReturning({
      accountId,
      keyEpoch,
      platform,
      appBuild,
      idempotencyKey: `wire-src-${options.seed}`,
      attemptTimeoutMs: 60_000,
      now: t,
    })

    const skipped: RecoveryAttempt[] = []
    for (let i = 0; i < options.skippedCount; i++) {
      t += 70_000
      if (options.useSweepTimeout) {
        const swept = await sweepTimedOutAttempts(env, { now: t - 5_000 })
        expect(swept.ok).toBe(true)
      }
      const rec = await openRecovery({
        accountId,
        keyEpoch,
        platform,
        appBuild,
        idempotencyKey: `wire-skip-${options.seed}-${i + 1}`,
        attemptTimeoutMs: 60_000,
        now: t,
      })
      skipped.push(rec)
    }

    t += 70_000
    if (options.useSweepTimeout) {
      const swept = await sweepTimedOutAttempts(env, { now: t - 5_000 })
      expect(swept.ok).toBe(true)
    }
    const destination = await openRecovery({
      accountId,
      keyEpoch,
      platform,
      appBuild,
      idempotencyKey: `wire-dest-${options.seed}`,
      attemptTimeoutMs: 60_000,
      now: t,
    })

    const now = t + 10_000
    const request = makeWireRequest({
      auth,
      source,
      destination,
      targetKeyEpoch: keyEpoch,
      targetKeyGeneration: proofGeneration,
    })

    return { accountId, sessionId, auth, source, skipped, destination, request, now }
  }

  const createUpgradedPre0016Db = () => {
    const migrationFiles = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const pre0016Files = migrationFiles.filter((name) => name < '0016_')
    const mig0016File = migrationFiles.find((name) => name.startsWith('0016_'))
    if (!mig0016File) throw new Error('expected 0016 migration file')
    const mig0016Sql = readFileSync(join(MIGRATIONS_DIR, mig0016File), 'utf8')

    const rawDb = new DatabaseSync(':memory:')
    rawDb.exec('PRAGMA foreign_keys = ON')
    for (const file of pre0016Files) {
      rawDb.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
    }
    const mem = makeMemoryD1()
    ;(mem as unknown as { db: DatabaseSync }).db.close()
    ;(mem as unknown as { db: DatabaseSync }).db = rawDb
    return {
      d1: mem,
      apply0016: () => rawDb.exec(mig0016Sql),
      close: () => rawDb.close(),
    }
  }

  const syntheticCiphertext = (length: number, seed = 1): Uint8Array => {
    const bytes = new Uint8Array(length)
    for (let i = 0; i < length; i++) {
      bytes[i] = (seed * 31 + i * 17 + 0x2b) & 0xff
    }
    return bytes
  }

  it.each([0, 1])('requires an already live wire session with %i skips', async (skippedCount) => {
    const { sessionId, auth, request, now } = await setupGapHandoff({
      seed: 730,
      skippedCount,
    })
    const changeStart = d1.db.prepare(
      'UPDATE account_sessions SET created_at = ? WHERE id = ?'
    )
    changeStart.run(now + 1, sessionId)
    expect(await authorizeRecoveryHandoffWire(env, auth, request, { now }))
      .toEqual({ authorized: false, code: 'session_invalid' })
    changeStart.run(now, sessionId)
    expect(await authorizeRecoveryHandoffWire(env, auth, request, { now }))
      .toMatchObject({ authorized: true })
  })

  it('rejects malformed adjacent endpoints before SQLite values are coerced', async () => {
    const { auth, request, source, destination, now } = await setupGapHandoff({
      seed: 731,
      skippedCount: 0,
    })
    const authorize = () => authorizeRecoveryHandoffWire(env, auth, request, { now })
    expect(await authorize()).toMatchObject({ authorized: true })
    d1.db.prepare(
      'UPDATE continuity_attempts SET started_at = started_at + 0.5 WHERE id = ?'
    ).run(destination.attemptId)
    expect(await authorize()).toMatchObject({ authorized: false })
    d1.db.prepare(
      'UPDATE continuity_attempts SET started_at = CAST(started_at AS INTEGER) WHERE id = ?'
    ).run(destination.attemptId)
    expect(await authorize()).toMatchObject({ authorized: true })
    d1.db.prepare(
      'UPDATE continuity_attempts SET completed_at = completed_at + 0.5 WHERE id = ?'
    ).run(source.attemptId)
    expect(await authorize()).toMatchObject({ authorized: false })
  })

  it('authorizes adjacent wire handoffs with skippedAttemptIds=[], canonical wire shape, single read-only batch, and keeps legacy API unchanged', async () => {
    const { accountId, sessionId, auth, source, destination, request } =
      await setupStandardHandoff({ seed: 201, keyEpoch: 2, proofGeneration: 3 })
    const now = BASE_TIME + 110_000
    const wireRequest = makeWireRequest({
      auth,
      source,
      destination,
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
    })

    const beforeDb = snapshotAllTables()
    const batchSpy = vi.spyOn(d1, 'batch')
    const prepareSpy = vi.spyOn(d1, 'prepare')

    const res = await authorizeRecoveryHandoffWire(env, auth, wireRequest, {
      now,
    })

    expect(res).toEqual<ContinuityRecoveryHandoffWireResponse>({
      authorized: true,
      accountId,
      migrationVersion: V2,
      sessionId,
      source: bindingOf(source),
      destination: bindingOf(destination),
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
      isRecovery: true,
      isCurrentAttempt: true,
      attemptStatus: 'started',
      deadlineAt: destination.deadlineAt,
      rolloutStatus: 'active',
      verificationAndRecoveryOpen: true,
      stickyIncidentPresent: false,
      stickyIncidentCount: 0,
      unremediatedIncidentBlocking: false,
      skippedAttemptIds: [],
      verificationStarted: false,
    })
    expect(
      parseContinuityRecoveryHandoffResponse(res, wireRequest, { now })
    ).toEqual({ ok: true, response: res })
    expect(Object.keys(res).sort()).toEqual([
      'accountId',
      'attemptStatus',
      'authorized',
      'deadlineAt',
      'destination',
      'deviceMode',
      'isCurrentAttempt',
      'isRecovery',
      'migrationVersion',
      'rolloutStatus',
      'sessionId',
      'skippedAttemptIds',
      'source',
      'stickyIncidentCount',
      'stickyIncidentPresent',
      'targetKeyEpoch',
      'targetKeyGeneration',
      'unremediatedIncidentBlocking',
      'verificationAndRecoveryOpen',
      'verificationStarted',
    ])

    // Strictly one atomic read-only db.batch snapshot, zero mutations.
    expect(batchSpy).toHaveBeenCalledTimes(1)
    for (const [query] of prepareSpy.mock.calls) {
      expect(query.trim().toUpperCase().startsWith('SELECT')).toBe(true)
    }
    expect(snapshotAllTables()).toEqual(beforeDb)

    // Legacy method stays strict 18-key API without new wire fields.
    const legacy = await authorizeRecoveryBaselineHandoff(env, auth, request, {
      now,
    })
    expect(legacy.authorized).toBe(true)
    expect('skippedAttemptIds' in legacy).toBe(false)
    expect('verificationStarted' in legacy).toBe(false)
  })

  it('authorizes 1 and 8 consecutive unused expired gaps (including sweepTimedOutAttempts and chained recovery), rejects 9, and leaves legacy adjacent-only', async () => {
    // 1 consecutive gap
    const gap1 = await setupGapHandoff({ seed: 202, skippedCount: 1 })
    const before1 = snapshotAllTables()
    const batchSpy1 = vi.spyOn(d1, 'batch')
    const res1 = await authorizeRecoveryHandoffWire(
      env,
      gap1.auth,
      gap1.request,
      { now: gap1.now }
    )
    expect(res1.authorized).toBe(true)
    if (res1.authorized) {
      expect(res1.skippedAttemptIds).toEqual([gap1.skipped[0]!.attemptId])
      expect(res1.verificationStarted).toBe(false)
      expect(
        parseContinuityRecoveryHandoffResponse(res1, gap1.request, {
          now: gap1.now,
        })
      ).toEqual({ ok: true, response: res1 })
    }
    expect(batchSpy1).toHaveBeenCalledTimes(1)
    expect(snapshotAllTables()).toEqual(before1)

    // Legacy method still denies 1-gap as stale_attempt.
    expect(
      await authorizeRecoveryBaselineHandoff(env, gap1.auth, gap1.request, {
        now: gap1.now,
      })
    ).toEqual({ authorized: false, code: 'stale_attempt' })

    // 8 consecutive gaps (exact upper bound, via sweepTimedOutAttempts)
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const gap8 = await setupGapHandoff({
      seed: 203,
      skippedCount: 8,
      useSweepTimeout: true,
    })
    const before8 = snapshotAllTables()
    const batchSpy8 = vi.spyOn(d1, 'batch')
    const res8 = await authorizeRecoveryHandoffWire(
      env,
      gap8.auth,
      gap8.request,
      { now: gap8.now }
    )
    expect(res8.authorized).toBe(true)
    if (res8.authorized) {
      expect(res8.skippedAttemptIds).toEqual(
        gap8.skipped.map((attempt) => attempt.attemptId)
      )
      expect(res8.skippedAttemptIds).toHaveLength(8)
      expect(res8.verificationStarted).toBe(false)
      expect(
        parseContinuityRecoveryHandoffResponse(res8, gap8.request, {
          now: gap8.now,
        })
      ).toEqual({ ok: true, response: res8 })
    }
    expect(batchSpy8).toHaveBeenCalledTimes(1)
    expect(snapshotAllTables()).toEqual(before8)

    // Chained recovery gap from skipped[0] (attempt #2) -> dest (attempt #10) skips #3..#9 (7 attempts)
    const chainedReq = makeWireRequest({
      auth: gap8.auth,
      source: gap8.skipped[0]!,
      destination: gap8.destination,
    })
    const resChained = await authorizeRecoveryHandoffWire(
      env,
      gap8.auth,
      chainedReq,
      { now: gap8.now }
    )
    expect(resChained.authorized).toBe(true)
    if (resChained.authorized) {
      expect(resChained.skippedAttemptIds).toEqual(
        gap8.skipped.slice(1).map((attempt) => attempt.attemptId)
      )
    }

    // Legacy method still denies 8-gap as stale_attempt.
    expect(
      await authorizeRecoveryBaselineHandoff(env, gap8.auth, gap8.request, {
        now: gap8.now,
      })
    ).toEqual({ authorized: false, code: 'stale_attempt' })

    // 9 consecutive gaps -> REJECTED as stale_attempt
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const gap9 = await setupGapHandoff({ seed: 204, skippedCount: 9 })
    expect(
      await authorizeRecoveryHandoffWire(env, gap9.auth, gap9.request, {
        now: gap9.now,
      })
    ).toEqual({ authorized: false, code: 'stale_attempt' })
    expect(
      await authorizeRecoveryBaselineHandoff(env, gap9.auth, gap9.request, {
        now: gap9.now,
      })
    ).toEqual({ authorized: false, code: 'stale_attempt' })
  })

  it('reflects destination 0016 verification_started across ACK-lost retries (adjacent and gap) and denies missing/invalid evidence with zero backfill', async () => {
    // 1. Adjacent ACK-lost verification_started outcome (0 -> 1 before and after probe write)
    const adj = await setupStandardHandoff({ seed: 205 })
    const adjNow = BASE_TIME + 110_000
    const adjReq = makeWireRequest({
      auth: adj.auth,
      source: adj.source,
      destination: adj.destination,
    })

    const adjBefore = await authorizeRecoveryHandoffWire(
      env,
      adj.auth,
      adjReq,
      { now: adjNow }
    )
    expect(adjBefore.authorized && adjBefore.verificationStarted).toBe(false)

    // Probe written while verification_started = 0 -> reflects actual integer (false)
    expect(
      await putContinuityProbe(env, adj.auth, {
        migrationVersion: V2,
        attemptId: adj.destination.attemptId,
        challenge: adj.destination.challenge,
        probeObjectToken: adj.destination.probeObjectToken,
        blob: syntheticCiphertext(48, 5),
        now: adjNow + 500,
      })
    ).toMatchObject({ ok: true })
    const adjProbeOnly = await authorizeRecoveryHandoffWire(
      env,
      adj.auth,
      adjReq,
      { now: adjNow + 1_000 }
    )
    expect(adjProbeOnly.authorized && adjProbeOnly.verificationStarted).toBe(
      false
    )

    // Simulate lost ACK after start-verification latched verification_started = 1
    d1.db
      .prepare(
        'UPDATE continuity_recovery_evidence SET verification_started = 1 WHERE attempt_id = ?'
      )
      .run(adj.destination.attemptId)
    const adjAfterAckLoss = await authorizeRecoveryHandoffWire(
      env,
      adj.auth,
      adjReq,
      { now: adjNow + 2_000 }
    )
    expect(adjAfterAckLoss.authorized).toBe(true)
    if (adjAfterAckLoss.authorized) {
      expect(adjAfterAckLoss.skippedAttemptIds).toEqual([])
      expect(adjAfterAckLoss.verificationStarted).toBe(true)
      expect(
        parseContinuityRecoveryHandoffResponse(adjAfterAckLoss, adjReq, {
          now: adjNow + 2_000,
        })
      ).toEqual({ ok: true, response: adjAfterAckLoss })
    }

    // 2. Non-adjacent gap ACK-lost verification_started outcome (probe_created = 0, verification_started = 1)
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const gap = await setupGapHandoff({ seed: 206, skippedCount: 2 })
    d1.db
      .prepare(
        'UPDATE continuity_recovery_evidence SET verification_started = 1 WHERE attempt_id = ?'
      )
      .run(gap.destination.attemptId)
    const gapAfterAckLoss = await authorizeRecoveryHandoffWire(
      env,
      gap.auth,
      gap.request,
      { now: gap.now }
    )
    expect(gapAfterAckLoss.authorized).toBe(true)
    if (gapAfterAckLoss.authorized) {
      expect(gapAfterAckLoss.skippedAttemptIds).toEqual(
        gap.skipped.map((s) => s.attemptId)
      )
      expect(gapAfterAckLoss.verificationStarted).toBe(true)
    }

    // 3. Invalid/corrupted destination 0016 evidence fails closed
    // Recreate an unguarded evidence table copy in SQLite to simulate storage corruption
    d1.db.exec(`
      DROP TRIGGER IF EXISTS continuity_recovery_evidence_guard_insert;
      DROP TRIGGER IF EXISTS continuity_recovery_evidence_monotonic_update;
      DROP TRIGGER IF EXISTS continuity_recovery_evidence_no_direct_delete;
      DROP TRIGGER IF EXISTS continuity_recovery_evidence_probe_insert;
      ALTER TABLE continuity_recovery_evidence RENAME TO continuity_recovery_evidence_orig;
      CREATE TABLE continuity_recovery_evidence (
        attempt_id text PRIMARY KEY NOT NULL,
        probe_created,
        verification_started
      );
      INSERT INTO continuity_recovery_evidence SELECT * FROM continuity_recovery_evidence_orig;
      DROP TABLE continuity_recovery_evidence_orig;
    `)
    for (const [probeCreated, verificationStarted] of [
      [0, '1'],
      [2, 0],
      [1.0, 0],
      [0, -1],
      [null, 0],
    ] as const) {
      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET probe_created = ?, verification_started = ? WHERE attempt_id = ?'
        )
        .run(probeCreated, verificationStarted, gap.destination.attemptId)
      expect(
        await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
          now: gap.now,
        })
      ).toEqual({ authorized: false, code: 'not_authorized' })
    }
    // probe_created = 0 while a probe actually exists in continuity_probes -> denied
    d1.db
      .prepare(
        'UPDATE continuity_recovery_evidence SET probe_created = 0, verification_started = 0 WHERE attempt_id = ?'
      )
      .run(gap.destination.attemptId)
    expect(
      await putContinuityProbe(env, gap.auth, {
        migrationVersion: V2,
        attemptId: gap.destination.attemptId,
        challenge: gap.destination.challenge,
        probeObjectToken: gap.destination.probeObjectToken,
        blob: syntheticCiphertext(32, 9),
        now: gap.now - 100,
      })
    ).toMatchObject({ ok: true })
    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: gap.now,
      })
    ).toEqual({ authorized: false, code: 'not_authorized' })

    // 4. Real 0000..0015 -> 0016 upgrade: pre-0016 destination (missing evidence) denied with ZERO backfill,
    //    while legacy authorizeRecoveryBaselineHandoff still authorizes the adjacent handoff.
    const upgraded = createUpgradedPre0016Db()
    try {
      d1 = upgraded.d1
      env = { ACCOUNTS_DB: d1 }
      const pre0016Adj = await setupStandardHandoff({ seed: 207 })
      upgraded.apply0016()

      const preAdjReq = makeWireRequest({
        auth: pre0016Adj.auth,
        source: pre0016Adj.source,
        destination: pre0016Adj.destination,
      })
      const preNow = BASE_TIME + 110_000
      expect(
        await authorizeRecoveryHandoffWire(env, pre0016Adj.auth, preAdjReq, {
          now: preNow,
        })
      ).toEqual({ authorized: false, code: 'not_authorized' })
      expect(
        d1.db
          .prepare('SELECT COUNT(*) AS n FROM continuity_recovery_evidence')
          .get()
      ).toEqual({ n: 0 })

      // Legacy adjacent API remains unaffected on pre-0016 destination
      expect(
        (
          await authorizeRecoveryBaselineHandoff(
            env,
            pre0016Adj.auth,
            pre0016Adj.request,
            { now: preNow }
          )
        ).authorized
      ).toBe(true)

      // Post-0016 attempt C after pre-0016 skipped attempt B -> denied as stale_attempt (unknown skipped), zero backfill
      const postDest = await openRecovery({
        accountId: pre0016Adj.accountId,
        idempotencyKey: 'post-0016-dest-c',
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 200_000,
      })
      expect(
        d1.db
          .prepare(
            'SELECT attempt_id, probe_created, verification_started FROM continuity_recovery_evidence'
          )
          .all()
      ).toEqual([
        {
          attempt_id: postDest.attemptId,
          probe_created: 0,
          verification_started: 0,
        },
      ])
      const preGapReq = makeWireRequest({
        auth: pre0016Adj.auth,
        source: pre0016Adj.source,
        destination: postDest,
      })
      expect(
        await authorizeRecoveryHandoffWire(env, pre0016Adj.auth, preGapReq, {
          now: BASE_TIME + 210_000,
        })
      ).toEqual({ authorized: false, code: 'stale_attempt' })
      // Still only postDest in evidence table (pre-0016 attempt B was never backfilled)
      expect(
        d1.db
          .prepare('SELECT COUNT(*) AS n FROM continuity_recovery_evidence')
          .get()
      ).toEqual({ n: 1 })
    } finally {
      upgraded.close()
    }
  })

  it('rejects touched skipped attempts (login, probe including pruned tombstone, verification_started, observation, active/failed) and incident-linked gaps', async () => {
    // 1. Skipped attempt had a probe written, deleted, and tombstone pruned -> STILL rejected via 0016 probe_created = 1
    const acct = syntheticId(0x42, 208)
    const sess = syntheticId(0x52, 208)
    seedAccountWithProof({ accountId: acct, seed: 708 })
    const auth = seedSession({ accountId: acct, sessionId: sess, seed: 708 })
    await setupActiveCohort([{ accountId: acct }])
    const src = await stageReturning({
      accountId: acct,
      idempotencyKey: 'probe-gap-src',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 1_000,
    })
    const skipB = await openRecovery({
      accountId: acct,
      idempotencyKey: 'probe-gap-skip',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 70_000,
    })
    const putRes = await putContinuityProbe(env, auth, {
      migrationVersion: V2,
      attemptId: skipB.attemptId,
      challenge: skipB.challenge,
      probeObjectToken: skipB.probeObjectToken,
      blob: syntheticCiphertext(40, 2),
      now: BASE_TIME + 75_000,
    })
    if (!putRes.ok) throw new Error(putRes.code)
    expect(
      await deleteContinuityProbe(env, auth, {
        migrationVersion: V2,
        attemptId: skipB.attemptId,
        challenge: skipB.challenge,
        probeObjectToken: skipB.probeObjectToken,
        objectGeneration: putRes.objectGeneration,
        now: BASE_TIME + 76_000,
      })
    ).toMatchObject({ ok: true, deleted: true })
    const afterRetention =
      skipB.deadlineAt +
      CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs +
      10_000
    expect(
      await cleanupExpiredContinuityProbes(env, {
        now: afterRetention,
        tombstoneRetentionMs:
          CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs,
      })
    ).toMatchObject({ ok: true, tombstonesPruned: 1 })
    const destAfterPrune = await openRecovery({
      accountId: acct,
      idempotencyKey: 'probe-gap-dest',
      attemptTimeoutMs: 60_000,
      now: afterRetention + 1_000,
    })
    expect(
      await authorizeRecoveryHandoffWire(
        env,
        auth,
        makeWireRequest({ auth, source: src, destination: destAfterPrune }),
        { now: afterRetention + 5_000 }
      )
    ).toEqual({ authorized: false, code: 'stale_attempt' })

    // 2. Skipped attempt had verification_started = 1 (with probe_created = 0 and untouched attempt row)
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const vsGap = await setupGapHandoff({ seed: 209, skippedCount: 1 })
    d1.db
      .prepare(
        'UPDATE continuity_recovery_evidence SET verification_started = 1 WHERE attempt_id = ?'
      )
      .run(vsGap.skipped[0]!.attemptId)
    expect(
      await authorizeRecoveryHandoffWire(env, vsGap.auth, vsGap.request, {
        now: vsGap.now,
      })
    ).toEqual({ authorized: false, code: 'stale_attempt' })

    // 3. Skipped attempt had a fresh v2 login failure observation
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const loginAcct = syntheticId(0x42, 210)
    const loginSess = syntheticId(0x52, 210)
    seedAccountWithProof({ accountId: loginAcct, seed: 710 })
    const loginAuth = seedSession({
      accountId: loginAcct,
      sessionId: loginSess,
      seed: 710,
    })
    await setupActiveCohort([{ accountId: loginAcct }])
    const loginSrc = await stageReturning({
      accountId: loginAcct,
      idempotencyKey: 'login-gap-src',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 1_000,
    })
    const loginSkip = await openRecovery({
      accountId: loginAcct,
      idempotencyKey: 'login-gap-skip',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 70_000,
    })
    expect(
      await observeFreshV2Login(env, {
        migrationVersion: V2,
        accountId: loginAcct,
        attemptId: loginSkip.attemptId,
        dedupKey: 'login-fail-on-skip',
        outcome: 'failed',
        observedProtocolVersion: 2,
        observedKeyEpoch: 1,
        freshSignIn: true,
        now: BASE_TIME + 75_000,
      })
    ).toMatchObject({ ok: true })
    const loginDest = await openRecovery({
      accountId: loginAcct,
      idempotencyKey: 'login-gap-dest',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 140_000,
    })
    expect(
      await authorizeRecoveryHandoffWire(
        env,
        loginAuth,
        makeWireRequest({
          auth: loginAuth,
          source: loginSrc,
          destination: loginDest,
        }),
        { now: BASE_TIME + 150_000 }
      )
    ).toEqual({ authorized: false, code: 'stale_attempt' })

    // 4. Skipped attempt not expired yet / non-timeout failure / metadata drift
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const driftGap = await setupGapHandoff({ seed: 211, skippedCount: 1 })
    d1.db
      .prepare(
        "UPDATE continuity_attempts SET status = 'failed', failure_code = 'client_error' WHERE id = ?"
      )
      .run(driftGap.skipped[0]!.attemptId)
    expect(
      await authorizeRecoveryHandoffWire(env, driftGap.auth, driftGap.request, {
        now: driftGap.now,
      })
    ).toEqual({ authorized: false, code: 'stale_attempt' })

    d1.db
      .prepare(
        "UPDATE continuity_attempts SET status = 'timed_out', failure_code = 'attempt_timed_out', platform = 'android' WHERE id = ?"
      )
      .run(driftGap.skipped[0]!.attemptId)
    expect(
      await authorizeRecoveryHandoffWire(env, driftGap.auth, driftGap.request, {
        now: driftGap.now,
      })
    ).toEqual({ authorized: false, code: 'binding_mismatch' })

    // 5. Incident linked to skipped attempt blocks even after remediation & rollout resume
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const incGap = await setupGapHandoff({ seed: 212, skippedCount: 1 })
    const db = continuityDb(d1)
    const inc = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'data_loss',
      summaryCode: 'gap_skip_incident',
      dedupKey: `inc-${incGap.skipped[0]!.attemptId}`,
      accountId: incGap.accountId,
      attemptId: incGap.skipped[0]!.attemptId,
      now: incGap.now - 20_000,
    })
    if (!inc.ok) throw new Error(inc.code)
    expect(
      await authorizeRecoveryHandoffWire(env, incGap.auth, incGap.request, {
        now: incGap.now,
      })
    ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

    // Even after remediating and updating watermark on destination, the incident on skipped B keeps the gap blocked!
    const ack = await acknowledgeIncident(db, {
      incidentNumber: inc.incidentNumber,
      acknowledgedCode: 'ack_gap',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: incGap.now - 15_000,
    })
    if (!ack.ok) throw new Error(ack.code)
    const rem = await recordRemediation(db, {
      incidentNumber: inc.incidentNumber,
      remediationCode: 'rem_gap',
      fixedAppBuild: '1.61.0+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: incGap.now - 12_000,
    })
    if (!rem.ok) throw new Error(rem.code)
    const remRow = d1.db
      .prepare('SELECT id FROM continuity_remediations WHERE incident_id = ?')
      .get(inc.incidentNumber) as { id: number }
    d1.db
      .prepare(
        "UPDATE continuity_assignments SET outcome = 'in_progress' WHERE account_id = ?"
      )
      .run(incGap.accountId)
    d1.db
      .prepare(
        'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
      )
      .run(remRow.id, incGap.destination.attemptId)
    expect(
      await authorizeRecoveryHandoffWire(env, incGap.auth, incGap.request, {
        now: incGap.now,
      })
    ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })
  })

  it('enforces canonical shared validation, live session/generation/build/endpoint drift, preserves 426 and paused recovery, and guarantees single atomic snapshot isolation', async () => {
    const gap = await setupGapHandoff({
      seed: 213,
      skippedCount: 1,
      keyEpoch: 2,
      proofGeneration: 4,
    })

    // Canonical shared validation rejects non-canonical IDs, clean_device_restore, extra fields, -0, mutating getters
    expect(
      await authorizeRecoveryHandoffWire(
        env,
        gap.auth,
        {
          ...gap.request,
          deviceMode: 'clean_device_restore' as 'returning_device',
        },
        { now: gap.now }
      )
    ).toEqual({ authorized: false, code: 'clean_device_disallowed' })

    expect(
      await authorizeRecoveryHandoffWire(
        env,
        gap.auth,
        {
          ...gap.request,
          accountId: syntheticId(0x99, 999),
          deviceMode: 'clean_device_restore' as 'returning_device',
        },
        { now: gap.now }
      )
    ).toEqual({ authorized: false, code: 'binding_mismatch' })

    // Non-canonical 22-char base64url trailing bit (last char 'B' instead of A/Q/g/w)
    expect(
      await authorizeRecoveryHandoffWire(
        env,
        gap.auth,
        {
          ...gap.request,
          destination: {
            ...gap.request.destination,
            attemptId: gap.request.destination.attemptId.slice(0, 21) + 'B',
          },
        },
        { now: gap.now }
      )
    ).toEqual({ authorized: false, code: 'binding_mismatch' })

    // Negative zero epoch & invalid options.now
    expect(
      await authorizeRecoveryHandoffWire(
        env,
        gap.auth,
        { ...gap.request, targetKeyEpoch: -0 },
        { now: gap.now }
      )
    ).toEqual({ authorized: false, code: 'binding_mismatch' })
    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: 8_640_000_000_000_001,
      })
    ).toEqual({ authorized: false, code: 'authority_error' })

    // Single-read / throwing getter protection
    let reads = 0
    const mutatingReq = {
      ...gap.request,
      get sessionId() {
        reads += 1
        return reads === 1 ? gap.sessionId : syntheticId(0xee, 1)
      },
    }
    const singleReadRes = await authorizeRecoveryHandoffWire(
      env,
      gap.auth,
      mutatingReq,
      { now: gap.now }
    )
    expect(singleReadRes.authorized).toBe(true)
    expect(reads).toBe(1)

    // Session, proof generation, epoch, endpoint expiry, and build-floor drift
    expect(
      await authorizeRecoveryHandoffWire(
        env,
        gap.auth,
        { ...gap.request, targetKeyGeneration: 5 },
        { now: gap.now }
      )
    ).toEqual({ authorized: false, code: 'binding_mismatch' })

    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: gap.destination.deadlineAt,
      })
    ).toEqual({ authorized: false, code: 'attempt_expired' })

    // Preserves 426 upgrade_required policy at proofPolicy while failing closed with session_invalid here
    expect(
      liveSessionProofRefusal({ proofVersion: 1, minimumVersion: 2 }, 1)
    ).toBe('upgrade_required')
    expect(
      liveSessionProofRefusal({ proofVersion: 2, minimumVersion: 3 }, 2)
    ).toBe('upgrade_required')

    d1.db
      .prepare(
        'UPDATE account_proofs SET minimum_version = 3 WHERE account_id = ?'
      )
      .run(gap.accountId)
    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: gap.now,
      })
    ).toEqual({ authorized: false, code: 'session_invalid' })
    d1.db
      .prepare(
        'UPDATE account_proofs SET minimum_version = 2 WHERE account_id = ?'
      )
      .run(gap.accountId)

    d1.db
      .prepare(
        "UPDATE account_sessions SET revoked_at = ?, ended_reason = 'revoked' WHERE id = ?"
      )
      .run(gap.now - 1, gap.sessionId)
    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: gap.now,
      })
    ).toEqual({ authorized: false, code: 'session_invalid' })
    d1.db
      .prepare(
        'UPDATE account_sessions SET revoked_at = NULL, ended_reason = NULL WHERE id = ?'
      )
      .run(gap.sessionId)

    d1.db
      .prepare(
        "UPDATE continuity_rollout_state SET min_app_build = '1.62.0+1', min_app_build_sort_key = '000001.000062.000000+000000001' WHERE id = 1"
      )
      .run()
    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: gap.now,
      })
    ).toEqual({ authorized: false, code: 'build_below_minimum' })
    d1.db
      .prepare(
        'UPDATE continuity_rollout_state SET min_app_build = NULL, min_app_build_sort_key = NULL WHERE id = 1'
      )
      .run()

    // Paused recovery preserved: manual pause permits both adjacent and non-adjacent gap
    const db = continuityDb(d1)
    const stateRow = d1.db
      .prepare('SELECT state_version FROM continuity_rollout_state WHERE id = 1')
      .get() as { state_version: number }
    const paused = await pauseRollout(db, {
      expectedStateVersion: stateRow.state_version,
      reason: 'operator_maintenance',
      now: gap.now - 1_000,
    })
    if (!paused.ok) throw new Error(paused.code)
    const pausedGapRes = await authorizeRecoveryHandoffWire(
      env,
      gap.auth,
      gap.request,
      { now: gap.now }
    )
    expect(pausedGapRes.authorized).toBe(true)
    if (pausedGapRes.authorized) {
      expect(pausedGapRes.rolloutStatus).toBe('paused')
      expect(pausedGapRes.verificationAndRecoveryOpen).toBe(true)
      expect(pausedGapRes.skippedAttemptIds).toEqual([
        gap.skipped[0]!.attemptId,
      ])
    }

    // Single atomic db.batch snapshot isolation: concurrent mutation right after the single batch
    // cannot cause a torn read, and the next call observes the mutated state cleanly.
    const origBatch = d1.batch.bind(d1)
    let batchCount = 0
    const batchSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      batchCount += 1
      const results = await origBatch(stmts)
      // Simulate concurrent session revocation + verification_started latch right after snapshot read
      d1.db
        .prepare(
          'UPDATE continuity_recovery_evidence SET verification_started = 1 WHERE attempt_id = ?'
        )
        .run(gap.destination.attemptId)
      d1.db
        .prepare(
          "UPDATE account_sessions SET revoked_at = ?, ended_reason = 'revoked' WHERE id = ?"
        )
        .run(gap.now, gap.sessionId)
      return results
    })

    const snapRes = await authorizeRecoveryHandoffWire(
      env,
      gap.auth,
      gap.request,
      { now: gap.now }
    )
    expect(batchCount).toBe(1)
    expect(snapRes.authorized).toBe(true)
    if (snapRes.authorized) {
      // Reflects pre-mutation snapshot (verificationStarted: false) with zero follow-up queries
      expect(snapRes.verificationStarted).toBe(false)
    }

    batchSpy.mockRestore()
    // Next call sees the revoked session and denies cleanly
    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: gap.now,
      })
    ).toEqual({ authorized: false, code: 'session_invalid' })

    // DB failure fails closed with authority_error and reports sanitized Sentry event
    d1.db
      .prepare(
        'UPDATE account_sessions SET revoked_at = NULL, ended_reason = NULL WHERE id = ?'
      )
      .run(gap.sessionId)
    const restoreFail = failQueries(
      d1,
      /continuity_recovery_evidence/i,
      `D1_ERROR: SQLITE_BUSY for ${gap.accountId} ${gap.destination.challenge} ${gap.destination.probeObjectToken}`
    )
    const failRes = await authorizeRecoveryHandoffWire(
      env,
      gap.auth,
      gap.request,
      { now: gap.now }
    )
    restoreFail.mockRestore()
    expect(failRes).toEqual({ authorized: false, code: 'authority_error' })
    const sentryEvents = await recorder.events()
    expect(sentryEvents.length).toBeGreaterThan(0)
    const serializedEvents = JSON.stringify(sentryEvents)
    expect(serializedEvents).not.toContain(gap.accountId)
    expect(serializedEvents).not.toContain(gap.destination.challenge)
    expect(serializedEvents).not.toContain(gap.destination.probeObjectToken)
  })

  it('preserves incident pause semantics across unaffected cohort, same-cohort other-platform, and remediated pre-gap sticky history', async () => {
    const gap = await setupGapHandoff({
      seed: 214,
      skippedCount: 1,
      platform: 'ios',
    })

    // Incident pause on an unrelated cohort (stage-2) keeps both adjacent and gap recovery open
    const otherCohortInc = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'data_loss',
      summaryCode: 'other_cohort_inc',
      dedupKey: 'wire-other-cohort-inc',
      cohortId: 'stage-2',
      platform: 'ios',
      appBuild: '1.61.0+1',
      hadPriorData: true,
      now: gap.now - 5_000,
    })
    if (!otherCohortInc.ok) throw new Error(otherCohortInc.code)
    const otherCohortRes = await authorizeRecoveryHandoffWire(
      env,
      gap.auth,
      gap.request,
      { now: gap.now }
    )
    expect(otherCohortRes.authorized).toBe(true)
    if (otherCohortRes.authorized) {
      expect(otherCohortRes.rolloutStatus).toBe('paused')
      expect(otherCohortRes.skippedAttemptIds).toEqual([
        gap.skipped[0]!.attemptId,
      ])
    }

    // Incident on same cohort (stage-1) different platform ('android'):
    // - adjacent wire stays open (unaffected in_progress recovery during incident pause)
    // - non-adjacent gap fails closed (sticky_incident_blocked per recoveryGap cohort incident guard)
    const sameCohortOtherPlatInc = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'same_cohort_android',
      dedupKey: 'wire-same-cohort-android',
      cohortId: 'stage-1',
      platform: 'android',
      appBuild: '1.61.0+1',
      hadPriorData: true,
      now: gap.now - 2_000,
    })
    if (!sameCohortOtherPlatInc.ok) {
      throw new Error(sameCohortOtherPlatInc.code)
    }
    expect(
      await authorizeRecoveryHandoffWire(env, gap.auth, gap.request, {
        now: gap.now,
      })
    ).toEqual({ authorized: false, code: 'sticky_incident_blocked' })

    const adjReq = makeWireRequest({
      auth: gap.auth,
      source: gap.skipped[0]!,
      destination: gap.destination,
    })
    const adjPausedRes = await authorizeRecoveryHandoffWire(
      env,
      gap.auth,
      adjReq,
      { now: gap.now }
    )
    expect(adjPausedRes.authorized).toBe(true)
    if (adjPausedRes.authorized) {
      expect(adjPausedRes.rolloutStatus).toBe('paused')
      expect(adjPausedRes.skippedAttemptIds).toEqual([])
      expect(adjPausedRes.stickyIncidentPresent).toBe(false)
      expect(adjPausedRes.stickyIncidentCount).toBe(0)
    }

    // Remediated account incident BEFORE the gap preserves stickyIncidentPresent: true & stickyIncidentCount: 1
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const acct = syntheticId(0x43, 215)
    const sess = syntheticId(0x53, 215)
    seedAccountWithProof({ accountId: acct, seed: 715 })
    const auth = seedSession({ accountId: acct, sessionId: sess, seed: 715 })
    await setupActiveCohort([{ accountId: acct }])
    const src = await stageReturning({
      accountId: acct,
      appBuild: '1.61.0+1',
      idempotencyKey: 'sticky-pre-src',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 1_000,
    })
    const preInc = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'lockout',
      summaryCode: 'pre_gap_sticky',
      dedupKey: 'sticky-pre-gap-inc',
      accountId: acct,
      attemptId: src.attemptId,
      now: BASE_TIME + 5_000,
    })
    if (!preInc.ok) throw new Error(preInc.code)
    const db2 = continuityDb(d1)
    await acknowledgeIncident(db2, {
      incidentNumber: preInc.incidentNumber,
      acknowledgedCode: 'ack_pre_gap',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 10_000,
    })
    await recordRemediation(db2, {
      incidentNumber: preInc.incidentNumber,
      remediationCode: 'rem_pre_gap',
      fixedAppBuild: '1.62.0+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 15_000,
    })

    // Open skipped attempt B AFTER remediation (carries remediationWatermark >= rem.id), let it expire unused, then open dest C
    const skipB = await openRecovery({
      accountId: acct,
      appBuild: '1.62.0+1',
      idempotencyKey: 'sticky-pre-skip',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 70_000,
    })
    const destC = await openRecovery({
      accountId: acct,
      appBuild: '1.62.0+1',
      idempotencyKey: 'sticky-pre-dest',
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 140_000,
    })
    const preGapReq = makeWireRequest({
      auth,
      source: src,
      destination: destC,
    })
    const preGapRes = await authorizeRecoveryHandoffWire(
      env,
      auth,
      preGapReq,
      { now: BASE_TIME + 150_000 }
    )
    expect(preGapRes.authorized).toBe(true)
    if (preGapRes.authorized) {
      expect(preGapRes.rolloutStatus).toBe('paused')
      expect(preGapRes.skippedAttemptIds).toEqual([skipB.attemptId])
      expect(preGapRes.stickyIncidentPresent).toBe(true)
      expect(preGapRes.stickyIncidentCount).toBe(1)
      expect(preGapRes.unremediatedIncidentBlocking).toBe(false)
      expect(preGapRes.verificationStarted).toBe(false)
    }
  })
})
