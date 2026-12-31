import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountAuth } from '../accounts/auth'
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
  continuityDb,
  createDraftCohort,
  deleteContinuityProbe,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  getContinuityProbe,
  observeCleanDeviceRecovery,
  observeFreshV2Login,
  observeIsolatedProbe,
  observeMembershipCheck,
  observeReadRevisions,
  pauseRollout,
  putContinuityProbe,
  recordClientVerificationResult,
  recordRemediation,
  stageMigrationStart,
  type ContinuityEnv,
  type SanitizedOwnerAlert,
  type StageMigrationStartResult,
} from './index'
import {
  CONTINUITY_PROBE_LOCAL_COMPARISONS,
  isContinuityProbeLocalComparison,
  reconcileContinuityProbe,
  type ReconcileContinuityProbeEvidence,
} from './probeReconciliation'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const V2 = CONTINUITY_MIGRATION_VERSION

let d1: MemoryD1 & D1Database
let env: ContinuityEnv
let recorder: SentryRecorder
let consoleErrors: string[]
let fetchSpy: ReturnType<typeof vi.spyOn>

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

const syntheticCiphertext = (length: number, seed = 1): Uint8Array => {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 31 + i * 17 + 0x5c) & 0xff
  }
  return bytes
}

const seedAccountWithProof = (params: {
  accountId: string
  seed: number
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
       VALUES (?, ?, 'active', ?, ?, 'app')`
    )
    .run(params.accountId, syntheticPubKey(params.seed), BASE_TIME, keyEpoch)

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
  platform?: 'ios' | 'android' | 'web' | 'dev'
  proofVersion?: 1 | 2
  keyEpoch?: number
  revokedAt?: number | null
  expiresAt?: number
}): AccountAuth => {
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

type StagedAttempt = Extract<StageMigrationStartResult, { ok: true }>

const setupActiveCohortWithAccounts = async (
  accountsToAdd: {
    accountId: string
    isCanary?: boolean
    priorData?: boolean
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
  return cohortId
}

const stageAttemptForAccount = async (params: {
  accountId: string
  keyEpoch?: number
  idempotencyKey?: string
  attemptTimeoutMs?: number
  now?: number
  deviceMode?: 'clean_device_restore' | 'returning_device'
}): Promise<StagedAttempt> => {
  const now = params.now ?? BASE_TIME
  const staged = await stageMigrationStart(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    idempotencyKey: params.idempotencyKey ?? `start-${params.accountId}`,
    deviceMode: params.deviceMode ?? 'clean_device_restore',
    targetKeyEpoch: params.keyEpoch ?? 1,
    attemptTimeoutMs: params.attemptTimeoutMs,
    now: now + 10,
  })
  if (!staged.ok) throw new Error(`stage start failed: ${staged.code}`)
  return staged
}

const bindingOf = (attempt: {
  attemptId: string
  challenge: string
  probeObjectToken: string
}) => ({
  migrationVersion: V2,
  attemptId: attempt.attemptId,
  challenge: attempt.challenge,
  probeObjectToken: attempt.probeObjectToken,
})

const runFullProbeStoreRoundtrip = async (params: {
  writeAuth: AccountAuth
  readAuth: AccountAuth
  attempt: {
    attemptId: string
    challenge: string
    probeObjectToken: string
  }
  seed?: number
  now?: number
}) => {
  const now = params.now ?? BASE_TIME + 100
  const blob = syntheticCiphertext(192, params.seed ?? 1)
  const putRes = await putContinuityProbe(env, params.writeAuth, {
    ...bindingOf(params.attempt),
    blob,
    now,
  })
  if (!putRes.ok) throw new Error(`put failed: ${putRes.code}`)
  const rawObjectGeneration = putRes.objectGeneration

  const getRes = await getContinuityProbe(env, params.readAuth, {
    ...bindingOf(params.attempt),
    objectGeneration: rawObjectGeneration,
    now: now + 10,
  })
  if (!getRes.ok || !getRes.found) throw new Error('distinct get failed')

  const delRes = await deleteContinuityProbe(env, params.writeAuth, {
    ...bindingOf(params.attempt),
    objectGeneration: rawObjectGeneration,
    now: now + 20,
  })
  if (!delRes.ok || !delRes.deleted) throw new Error('delete failed')

  const absRes = await getContinuityProbe(env, params.writeAuth, {
    ...bindingOf(params.attempt),
    objectGeneration: rawObjectGeneration,
    now: now + 30,
  })
  if (!absRes.ok || absRes.found || !absRes.absenceConfirmed) {
    throw new Error('post-delete absence confirmation failed')
  }

  return { rawObjectGeneration, completedAt: now + 30 }
}

const passNonProbeChecks = async (params: {
  accountId: string
  attempt: StagedAttempt
  includeClientResult: boolean
  expectVerifiedOnClientResult?: boolean
  now?: number
}) => {
  const now = params.now ?? BASE_TIME + 200
  expect(
    await observeFreshV2Login(env, {
      migrationVersion: V2,
      accountId: params.accountId,
      attemptId: params.attempt.attemptId,
      dedupKey: `login-${params.attempt.attemptNumber}`,
      outcome: 'passed',
      observedProtocolVersion: 2,
      observedKeyEpoch: params.attempt.targetKeyEpoch,
      freshSignIn: true,
      now,
    })
  ).toMatchObject({ ok: true, verified: false })

  if (params.attempt.deviceMode === 'clean_device_restore') {
    expect(
      await observeCleanDeviceRecovery(env, {
        migrationVersion: V2,
        accountId: params.accountId,
        attemptId: params.attempt.attemptId,
        challenge: params.attempt.challenge,
        dedupKey: `recovery-${params.attempt.attemptNumber}`,
        observedKeyEpoch: params.attempt.targetKeyEpoch,
        noCachedKeysConfirmed: true,
        recoveryProofVerified: true,
        freshV2SignInVerified: true,
        recoveryMethod: 'recovery_key',
        now: now + 10,
      })
    ).toMatchObject({ ok: true, verified: false })
  }

  expect(
    await observeReadRevisions(env, {
      migrationVersion: V2,
      accountId: params.accountId,
      attemptId: params.attempt.attemptId,
      dedupKey: `revisions-${params.attempt.attemptNumber}`,
      observedKeyEpoch: params.attempt.targetKeyEpoch,
      expectedRevisionCount: 4,
      observedRevisionCount: 4,
      expectedRevisionSetMatched: true,
      generationMatched: true,
      checksumMatched: true,
      inventoryComplete: true,
      now: now + 20,
    })
  ).toMatchObject({ ok: true, verified: false })

  expect(
    await observeMembershipCheck(env, {
      migrationVersion: V2,
      accountId: params.accountId,
      attemptId: params.attempt.attemptId,
      dedupKey: `membership-${params.attempt.attemptNumber}`,
      observedKeyEpoch: params.attempt.targetKeyEpoch,
      expectedMembershipCount: 2,
      observedMembershipCount: 2,
      expectedMemberSetMatched: true,
      generationMatched: true,
      permissionSetMatched: true,
      coverageComplete: true,
      now: now + 30,
    })
  ).toMatchObject({ ok: true, verified: false })

  if (params.includeClientResult) {
    expect(
      await recordClientVerificationResult(env, {
        migrationVersion: V2,
        accountId: params.accountId,
        attemptId: params.attempt.attemptId,
        challenge: params.attempt.challenge,
        dedupKey: `client-${params.attempt.attemptNumber}`,
        observedKeyEpoch: params.attempt.targetKeyEpoch,
        outcome: 'passed',
        now: now + 40,
      })
    ).toMatchObject({
      ok: true,
      verified: params.expectVerifiedOnClientResult ?? false,
    })
  }
}

const readAttemptRow = (attemptId: string) =>
  d1.db
    .prepare(
      `SELECT status, probe_write_status, probe_read_status, probe_delete_status,
              probe_generation, probe_completed_at, client_result_status, failure_code
       FROM continuity_attempts WHERE id = ?`
    )
    .get(attemptId) as {
    status: string
    probe_write_status: string
    probe_read_status: string
    probe_delete_status: string
    probe_generation: number | null
    probe_completed_at: number | null
    client_result_status: string
    failure_code: string | null
  }

const readRolloutRow = () =>
  d1.db
    .prepare(
      `SELECT status, pause_reason, sticky_incident_total, pause_first_incident_id, pause_incident_id
       FROM continuity_rollout_state WHERE id = 1`
    )
    .get() as {
    status: string
    pause_reason: string | null
    sticky_incident_total: number
    pause_first_incident_id: number | null
    pause_incident_id: number | null
  }

const readIncidentCount = () =>
  (
    d1.db
      .prepare('SELECT COUNT(*) AS c FROM continuity_incidents')
      .get() as { c: number }
  ).c

beforeEach(() => {
  d1 = makeMemoryD1()
  env = { ACCOUNTS_DB: d1 }
  recorder = recordSentryEvents()
  consoleErrors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args.map(String).join(' '))
  })
  fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('unexpected outbound fetch'))
})

afterEach(() => {
  recorder.stop()
  vi.restoreAllMocks()
})

describe('continuity probeReconciliation (dormant internal API bridge)', () => {
  it('reconciles valid write -> distinct read -> delete using public attemptNumber generation, rejects raw autoincrement id, and never infers overall account success', async () => {
    const acctA = syntheticId(0x10, 1)
    const acctB = syntheticId(0x10, 2)
    seedAccountWithProof({ accountId: acctA, seed: 1, keyEpoch: 1, proofGeneration: 2 })
    seedAccountWithProof({ accountId: acctB, seed: 2, keyEpoch: 1, proofGeneration: 4 })

    const writeA = seedSession({ accountId: acctA, sessionId: syntheticId(0x20, 1), seed: 1 })
    const writeB = seedSession({ accountId: acctB, sessionId: syntheticId(0x20, 2), seed: 2 })
    const readB = seedSession({ accountId: acctB, sessionId: syntheticId(0x20, 3), seed: 3 })

    await setupActiveCohortWithAccounts([{ accountId: acctA }, { accountId: acctB }])
    const attemptA = await stageAttemptForAccount({ accountId: acctA })
    const attemptB = await stageAttemptForAccount({ accountId: acctB })

    // Burn multiple raw autoincrement probe IDs on acctA (and via sqlite_sequence)
    // so acctB's raw continuity_probes.object_generation strictly differs from attemptNumber (1).
    const putA = await putContinuityProbe(env, writeA, {
      ...bindingOf(attemptA),
      blob: syntheticCiphertext(64, 1),
      now: BASE_TIME + 50,
    })
    expect(putA.ok).toBe(true)
    d1.db
      .prepare(`UPDATE sqlite_sequence SET seq = 41 WHERE name = 'continuity_probes'`)
      .run()

    const { rawObjectGeneration, completedAt } = await runFullProbeStoreRoundtrip({
      writeAuth: writeB,
      readAuth: readB,
      attempt: attemptB,
      seed: 9,
      now: BASE_TIME + 100,
    })
    expect(rawObjectGeneration).toBe(42)
    expect(attemptB.attemptNumber).toBe(1)

    // Raw autoincrement ID from client MUST be rejected fail-closed.
    expect(
      await reconcileContinuityProbe(
        env,
        writeB,
        {
          ...bindingOf(attemptB),
          objectGeneration: rawObjectGeneration,
          localComparison: 'matched',
        },
        { now: completedAt + 10 }
      )
    ).toEqual({ ok: false, code: 'generation_mismatch' })

    expect(readAttemptRow(attemptB.attemptId)).toMatchObject({
      status: 'started',
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
      probe_generation: null,
      client_result_status: 'pending',
    })

    // Public per-account objectGeneration (= attemptNumber 1) reconciles write -> read -> delete.
    const res = await reconcileContinuityProbe(
      env,
      readB,
      {
        ...bindingOf(attemptB),
        objectGeneration: attemptB.attemptNumber,
        localComparison: 'matched',
      },
      { now: completedAt + 20 }
    )

    expect(res).toEqual({
      ok: true,
      deduplicated: false,
      outcome: 'passed',
      objectGeneration: 1,
      probePassed: true,
      attemptStatus: 'verifying',
      assignmentOutcome: 'in_progress',
      verified: false,
      incidentTriggered: false,
      rolloutPaused: false,
      verificationAndRecoveryOpen: true,
    })

    // Never return raw autoincrement IDs or identifiers in response, logs, or Sentry.
    const serialized = JSON.stringify(res)
    expect(serialized).not.toContain(String(rawObjectGeneration))
    expect(serialized).not.toContain(acctB)
    expect(serialized).not.toContain(attemptB.attemptId)
    expect(serialized).not.toContain(attemptB.challenge)
    expect(serialized).not.toContain(attemptB.probeObjectToken)
    expect(serialized).not.toContain('incidentNumber')
    expect(serialized).not.toContain('assignmentId')

    // Ledger updated strictly for probe checkpoints; overall client result remains pending.
    expect(readAttemptRow(attemptB.attemptId)).toEqual({
      status: 'verifying',
      probe_write_status: 'passed',
      probe_read_status: 'passed',
      probe_delete_status: 'passed',
      probe_generation: 1,
      probe_completed_at: completedAt + 20,
      client_result_status: 'pending',
      failure_code: null,
    })

    // Deterministic server observation rows recorded for write, read, delete.
    const obsRows = d1.db
      .prepare(
        `SELECT observation_kind, dedup_key, outcome
         FROM continuity_observations
         WHERE scope_key = ?
         ORDER BY observation_kind ASC`
      )
      .all(`attempt:${attemptB.attemptId}`) as {
      observation_kind: string
      dedup_key: string
      outcome: string
    }[]
    expect(obsRows).toEqual([
      { observation_kind: 'probe_delete', dedup_key: 'probe_reconcile:d:1', outcome: 'passed' },
      { observation_kind: 'probe_read', dedup_key: 'probe_reconcile:r:1', outcome: 'passed' },
      { observation_kind: 'probe_write', dedup_key: 'probe_reconcile:w:1', outcome: 'passed' },
    ])

    // Idempotent retry while verifying returns deduplicated: true without mutating timestamps.
    const retry = await reconcileContinuityProbe(
      env,
      writeB,
      {
        ...bindingOf(attemptB),
        objectGeneration: 1,
        localComparison: 'matched',
      },
      { now: completedAt + 50 }
    )
    expect(retry).toEqual({ ...res, deduplicated: true })
    expect(readAttemptRow(attemptB.attemptId).probe_completed_at).toBe(completedAt + 20)

    // Passing all other non-probe server checks STILL does not verify without client confirmation.
    await passNonProbeChecks({
      accountId: acctB,
      attempt: attemptB,
      includeClientResult: false,
      now: completedAt + 60,
    })
    expect(readAttemptRow(attemptB.attemptId).status).toBe('verifying')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(consoleErrors).toEqual([])
    expect(await recorder.events()).toEqual([])
  })

  it('promotes to verified only when all other checks including client confirmation are already passed, and stays idempotent on retry after verification', async () => {
    const acct = syntheticId(0x10, 3)
    seedAccountWithProof({ accountId: acct, seed: 3, keyEpoch: 1, proofGeneration: 1 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 10), seed: 10 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 11), seed: 11 })
    await setupActiveCohortWithAccounts([{ accountId: acct }])
    const attempt = await stageAttemptForAccount({ accountId: acct })

    await passNonProbeChecks({
      accountId: acct,
      attempt,
      includeClientResult: true,
      now: BASE_TIME + 50,
    })
    const { completedAt } = await runFullProbeStoreRoundtrip({
      writeAuth,
      readAuth,
      attempt,
      seed: 3,
      now: BASE_TIME + 100,
    })

    const res = await reconcileContinuityProbe(
      env,
      writeAuth,
      {
        ...bindingOf(attempt),
        objectGeneration: attempt.attemptNumber,
        localComparison: 'matched',
      },
      { now: completedAt + 10 }
    )
    expect(res).toEqual({
      ok: true,
      deduplicated: false,
      outcome: 'passed',
      objectGeneration: 1,
      probePassed: true,
      attemptStatus: 'verified',
      assignmentOutcome: 'verified',
      verified: true,
      incidentTriggered: false,
      rolloutPaused: false,
      verificationAndRecoveryOpen: true,
    })

    const verifiedAtBefore = (
      d1.db
        .prepare('SELECT verified_at FROM continuity_assignments WHERE account_id = ?')
        .get(acct) as { verified_at: number }
    ).verified_at
    expect(verifiedAtBefore).toBe(completedAt + 10)

    // Retry after attempt reached terminal verified state stays idempotent and preserves verified_at.
    const retryAfterVerify = await reconcileContinuityProbe(
      env,
      readAuth,
      {
        ...bindingOf(attempt),
        objectGeneration: attempt.attemptNumber,
        localComparison: 'matched',
      },
      { now: completedAt + 500 }
    )
    expect(retryAfterVerify).toEqual({ ...res, deduplicated: true })
    const verifiedAtAfter = (
      d1.db
        .prepare('SELECT verified_at FROM continuity_assignments WHERE account_id = ?')
        .get(acct) as { verified_at: number }
    ).verified_at
    expect(verifiedAtAfter).toBe(verifiedAtBefore)
  })

  it('rejects strict validation failures, raw device booleans, unexpected fields, sensitive fields, and DB failures without leaking secrets', async () => {
    expect(CONTINUITY_PROBE_LOCAL_COMPARISONS).toEqual([
      'matched',
      'mismatch',
      'incomplete',
    ])
    expect(isContinuityProbeLocalComparison('matched')).toBe(true)
    expect(isContinuityProbeLocalComparison('mismatch')).toBe(true)
    expect(isContinuityProbeLocalComparison('incomplete')).toBe(true)
    expect(isContinuityProbeLocalComparison('ok')).toBe(false)
    expect(isContinuityProbeLocalComparison(true)).toBe(false)

    const acct = syntheticId(0x10, 4)
    seedAccountWithProof({ accountId: acct, seed: 4, keyEpoch: 1 })
    const auth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 12), seed: 12 })
    await setupActiveCohortWithAccounts([{ accountId: acct }])
    const attempt = await stageAttemptForAccount({ accountId: acct })

    const baseEvidence: ReconcileContinuityProbeEvidence = {
      ...bindingOf(attempt),
      objectGeneration: 1,
      localComparison: 'matched',
    }

    expect(await reconcileContinuityProbe({}, auth, baseEvidence)).toEqual({
      ok: false,
      code: 'db_unavailable',
    })

    // Migration version must be 2.
    expect(
      await reconcileContinuityProbe(env, auth, {
        ...baseEvidence,
        migrationVersion: 1 as unknown as 2,
      })
    ).toEqual({ ok: false, code: 'unsupported_migration_version' })

    // Reject missing objectGeneration on matched/mismatch and invalid numeric generations.
    for (const badGen of [undefined, 0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        await reconcileContinuityProbe(env, auth, {
          ...baseEvidence,
          objectGeneration: badGen as number,
        })
      ).toEqual({ ok: false, code: 'invalid_input' })
    }

    // Reject raw device-provided booleans and sensitive extra fields.
    for (const extra of [
      { checksumMatched: true },
      { cleanupConfirmed: true },
      { distinctSessionRead: true },
      { permissionDenied: false },
      { passed: true },
      { plaintext: 'sensitive-user-note' },
      { comparisonDigest: 'sha256:deadbeef' },
      { key: 'secret-key-material' },
      { dedupKey: 'attacker-controlled' },
    ]) {
      expect(
        await reconcileContinuityProbe(env, auth, {
          ...baseEvidence,
          ...extra,
        } as ReconcileContinuityProbeEvidence)
      ).toEqual({ ok: false, code: 'invalid_input' })
    }

    // Reject malformed auth or options.
    expect(
      await reconcileContinuityProbe(
        env,
        { ...auth, keyEpoch: undefined },
        baseEvidence
      )
    ).toEqual({ ok: false, code: 'unauthorized' })
    expect(
      await reconcileContinuityProbe(
        env,
        { ...auth, proofVersion: 3 as unknown as 2 },
        baseEvidence
      )
    ).toEqual({ ok: false, code: 'unauthorized' })
    expect(
      await reconcileContinuityProbe(env, auth, baseEvidence, { now: -1 })
    ).toEqual({ ok: false, code: 'invalid_input' })
    expect(
      await reconcileContinuityProbe(
        env,
        auth,
        baseEvidence,
        { extra: true } as unknown as { now: number }
      )
    ).toEqual({ ok: false, code: 'invalid_input' })

    // DB error on targeted SQL fails closed with guard_error and exact redacted DatabaseError in Sentry.
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 13), seed: 13 })
    const { completedAt } = await runFullProbeStoreRoundtrip({
      writeAuth: auth,
      readAuth,
      attempt,
      seed: 4,
      now: BASE_TIME + 100,
    })
    const failSpy = failQueries(
      d1,
      /continuity_observations/,
      `D1_ERROR: SQLITE_BUSY ${acct} ${attempt.challenge} ${attempt.probeObjectToken}`
    )
    let errRes: Awaited<ReturnType<typeof reconcileContinuityProbe>>
    let hitTargetedSql = false
    try {
      errRes = await reconcileContinuityProbe(env, auth, baseEvidence, {
        now: completedAt + 10,
      })
      hitTargetedSql = failSpy.mock.calls.some(([sqlText]) =>
        /continuity_observations/.test(String(sqlText))
      )
    } finally {
      failSpy.mockRestore()
    }
    expect(errRes).toEqual({ ok: false, code: 'guard_error' })
    expect(hitTargetedSql).toBe(true)
    expect(readAttemptRow(attempt.attemptId)).toMatchObject({
      status: 'started',
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
    })
    const sentryEvents = await recorder.events()
    expect(sentryEvents).toHaveLength(1)
    expect(sentryEvents[0]?.exception?.values).toHaveLength(1)
    expect(sentryEvents[0]?.exception?.values?.[0]).toMatchObject({
      type: 'DatabaseError',
      value: 'database query failed: continuity/probeReconciliation',
    })
    const serializedSentry = JSON.stringify(sentryEvents)
    expect(serializedSentry).not.toContain(acct)
    expect(serializedSentry).not.toContain(attempt.challenge)
    expect(serializedSentry).not.toContain(attempt.probeObjectToken)
    expect(serializedSentry).not.toContain('SQLITE_BUSY')
  })

  it('fails closed on missing probe, missing distinct read, tampered same-session read, pending deletion/absence, orphan cleanup, expired receipts, and incomplete local outcomes without passing or triggering incidents', async () => {
    const acct1 = syntheticId(0x10, 10)
    const acct2 = syntheticId(0x10, 11)
    const acct3 = syntheticId(0x10, 12)
    const acct4 = syntheticId(0x10, 13)
    const acct5 = syntheticId(0x10, 14)
    for (const [idx, accountId] of [acct1, acct2, acct3, acct4, acct5].entries()) {
      seedAccountWithProof({ accountId, seed: 10 + idx, keyEpoch: 1 })
    }
    const s1w = seedSession({ accountId: acct1, sessionId: syntheticId(0x20, 20), seed: 20 })
    const s2w = seedSession({ accountId: acct2, sessionId: syntheticId(0x20, 21), seed: 21 })
    const s2r = seedSession({ accountId: acct2, sessionId: syntheticId(0x20, 22), seed: 22 })
    const s3w = seedSession({ accountId: acct3, sessionId: syntheticId(0x20, 23), seed: 23 })
    const s3r = seedSession({ accountId: acct3, sessionId: syntheticId(0x20, 24), seed: 24 })
    const s4w = seedSession({ accountId: acct4, sessionId: syntheticId(0x20, 25), seed: 25 })
    const s4r = seedSession({ accountId: acct4, sessionId: syntheticId(0x20, 26), seed: 26 })
    const s5w = seedSession({ accountId: acct5, sessionId: syntheticId(0x20, 27), seed: 27 })
    const s5r = seedSession({ accountId: acct5, sessionId: syntheticId(0x20, 28), seed: 28 })

    await setupActiveCohortWithAccounts([
      { accountId: acct1 },
      { accountId: acct2 },
      { accountId: acct3 },
      { accountId: acct4 },
      { accountId: acct5 },
    ])
    const att1 = await stageAttemptForAccount({ accountId: acct1 })
    const att2 = await stageAttemptForAccount({ accountId: acct2 })
    const att3 = await stageAttemptForAccount({ accountId: acct3 })
    const att4 = await stageAttemptForAccount({ accountId: acct4 })
    const att5 = await stageAttemptForAccount({ accountId: acct5 })

    // 1. No probe written at all -> matched, mismatch, incomplete all fail closed (no incident).
    for (const localComparison of ['matched', 'mismatch', 'incomplete'] as const) {
      expect(
        await reconcileContinuityProbe(
          env,
          s1w,
          {
            ...bindingOf(att1),
            ...(localComparison === 'incomplete' ? {} : { objectGeneration: 1 }),
            localComparison,
          },
          { now: BASE_TIME + 100 }
        )
      ).toEqual({ ok: false, code: 'incomplete_evidence' })
    }
    // Incomplete with wrong generation still rejects generation_mismatch.
    expect(
      await reconcileContinuityProbe(
        env,
        s1w,
        { ...bindingOf(att1), objectGeneration: 99, localComparison: 'incomplete' },
        { now: BASE_TIME + 101 }
      )
    ).toEqual({ ok: false, code: 'generation_mismatch' })

    // 2. Written + orphan-deleted without distinct read -> never passes and never triggers incident.
    const put2 = await putContinuityProbe(env, s2w, {
      ...bindingOf(att2),
      blob: syntheticCiphertext(64, 2),
      now: BASE_TIME + 100,
    })
    expect(put2.ok).toBe(true)
    if (!put2.ok) throw new Error('expected put2')

    // Missing read while active:
    for (const localComparison of ['matched', 'mismatch', 'incomplete'] as const) {
      expect(
        await reconcileContinuityProbe(
          env,
          s2w,
          { ...bindingOf(att2), objectGeneration: 1, localComparison },
          { now: BASE_TIME + 110 }
        )
      ).toEqual({ ok: false, code: 'incomplete_evidence' })
    }

    // Tampered same-session read row in DB must STILL fail closed via SQL guard.
    d1.db
      .prepare(
        `UPDATE continuity_probes SET read_session_id = write_session_id, read_at = ? WHERE attempt_id = ?`
      )
      .run(BASE_TIME + 115, att2.attemptId)
    expect(
      await reconcileContinuityProbe(
        env,
        s2r,
        { ...bindingOf(att2), objectGeneration: 1, localComparison: 'mismatch' },
        { now: BASE_TIME + 116 }
      )
    ).toEqual({ ok: false, code: 'incomplete_evidence' })
    d1.db
      .prepare(
        `UPDATE continuity_probes SET read_session_id = NULL, read_at = NULL WHERE attempt_id = ?`
      )
      .run(att2.attemptId)

    // Orphan cleanup (DELETE + absence confirm without any distinct read):
    expect(
      await deleteContinuityProbe(env, s2r, { ...bindingOf(att2), now: BASE_TIME + 120 })
    ).toMatchObject({ ok: true, deleted: true })
    expect(
      await getContinuityProbe(env, s2r, { ...bindingOf(att2), now: BASE_TIME + 125 })
    ).toMatchObject({ ok: true, found: false, absenceConfirmed: true })
    for (const localComparison of ['matched', 'mismatch', 'incomplete'] as const) {
      expect(
        await reconcileContinuityProbe(
          env,
          s2w,
          { ...bindingOf(att2), objectGeneration: 1, localComparison },
          { now: BASE_TIME + 130 }
        )
      ).toEqual({ ok: false, code: 'incomplete_evidence' })
    }

    // 3. Written + distinct read, but deletion pending, then deleted without post-delete absence confirmation.
    const put3 = await putContinuityProbe(env, s3w, {
      ...bindingOf(att3),
      blob: syntheticCiphertext(64, 3),
      now: BASE_TIME + 100,
    })
    if (!put3.ok) throw new Error('expected put3')
    expect(
      await getContinuityProbe(env, s3r, {
        ...bindingOf(att3),
        objectGeneration: put3.objectGeneration,
        now: BASE_TIME + 110,
      })
    ).toMatchObject({ ok: true, found: true })

    // Cleanup pending: matched fails with probe_cleanup_incomplete (zero partial ledger writes).
    expect(
      await reconcileContinuityProbe(
        env,
        s3w,
        { ...bindingOf(att3), objectGeneration: 1, localComparison: 'matched' },
        { now: BASE_TIME + 120 }
      )
    ).toEqual({ ok: false, code: 'probe_cleanup_incomplete' })
    expect(readAttemptRow(att3.attemptId)).toMatchObject({
      status: 'started',
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
    })

    // Deleted, but post-delete absence not confirmed yet -> still probe_cleanup_incomplete.
    expect(
      await deleteContinuityProbe(env, s3w, {
        ...bindingOf(att3),
        objectGeneration: put3.objectGeneration,
        now: BASE_TIME + 130,
      })
    ).toMatchObject({ ok: true, deleted: true })
    expect(
      await reconcileContinuityProbe(
        env,
        s3w,
        { ...bindingOf(att3), objectGeneration: 1, localComparison: 'matched' },
        { now: BASE_TIME + 135 }
      )
    ).toEqual({ ok: false, code: 'probe_cleanup_incomplete' })

    // Confirm post-delete absence, then incomplete STILL cannot pass, while matched succeeds!
    expect(
      await getContinuityProbe(env, s3w, {
        ...bindingOf(att3),
        objectGeneration: put3.objectGeneration,
        now: BASE_TIME + 140,
      })
    ).toMatchObject({ ok: true, found: false, absenceConfirmed: true })
    expect(
      await reconcileContinuityProbe(
        env,
        s3w,
        { ...bindingOf(att3), objectGeneration: 1, localComparison: 'incomplete' },
        { now: BASE_TIME + 145 }
      )
    ).toEqual({ ok: false, code: 'incomplete_evidence' })
    expect(
      await reconcileContinuityProbe(
        env,
        s3w,
        { ...bindingOf(att3), objectGeneration: 1, localComparison: 'matched' },
        { now: BASE_TIME + 150 }
      )
    ).toMatchObject({ ok: true, outcome: 'passed', probePassed: true })

    // 4. Active probe past orphan TTL (expired receipt before sweep) -> probe_expired for all outcomes.
    const put4 = await putContinuityProbe(env, s4w, {
      ...bindingOf(att4),
      blob: syntheticCiphertext(64, 4),
      orphanTtlMs: 2_000,
      now: BASE_TIME + 100,
    })
    if (!put4.ok) throw new Error('expected put4')
    expect(
      await getContinuityProbe(env, s4r, {
        ...bindingOf(att4),
        objectGeneration: put4.objectGeneration,
        now: BASE_TIME + 200,
      })
    ).toMatchObject({ ok: true, found: true })
    for (const localComparison of ['matched', 'mismatch', 'incomplete'] as const) {
      expect(
        await reconcileContinuityProbe(
          env,
          s4w,
          { ...bindingOf(att4), objectGeneration: 1, localComparison },
          { now: BASE_TIME + 2_500 }
        )
      ).toEqual({ ok: false, code: 'probe_expired' })
    }

    // 5. Swept expired orphan probe -> probe_expired for all outcomes (never match or confirmed loss).
    const put5 = await putContinuityProbe(env, s5w, {
      ...bindingOf(att5),
      blob: syntheticCiphertext(64, 5),
      orphanTtlMs: 2_000,
      now: BASE_TIME + 100,
    })
    if (!put5.ok) throw new Error('expected put5')
    expect(
      await getContinuityProbe(env, s5r, {
        ...bindingOf(att5),
        objectGeneration: put5.objectGeneration,
        now: BASE_TIME + 200,
      })
    ).toMatchObject({ ok: true, found: true })
    expect(
      await cleanupExpiredContinuityProbes(env, { now: BASE_TIME + 3_000 })
    ).toMatchObject({ ok: true, expiredOrphansCleared: 2 })
    for (const localComparison of ['matched', 'mismatch', 'incomplete'] as const) {
      expect(
        await reconcileContinuityProbe(
          env,
          s5w,
          { ...bindingOf(att5), objectGeneration: 1, localComparison },
          { now: BASE_TIME + 3_100 }
        )
      ).toEqual({ ok: false, code: 'probe_expired' })
    }

    // Zero incidents triggered and rollout stayed active throughout all negative cases.
    expect(readIncidentCount()).toBe(0)
    expect(readRolloutRow()).toMatchObject({
      status: 'active',
      sticky_incident_total: 0,
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('triggers sticky automatic incident pause & sanitized owner alert on confirmed mismatch even while cleanup is pending, deduplicates retries, refuses hiding incidents, and emits zero analytics', async () => {
    const acct = syntheticId(0x10, 20)
    const acctOther = syntheticId(0x10, 21)
    seedAccountWithProof({ accountId: acct, seed: 20, keyEpoch: 1, proofGeneration: 2 })
    seedAccountWithProof({ accountId: acctOther, seed: 21, keyEpoch: 1, proofGeneration: 2 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 30), seed: 30 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 31), seed: 31 })

    await setupActiveCohortWithAccounts([{ accountId: acct }, { accountId: acctOther }])
    const attempt = await stageAttemptForAccount({ accountId: acct })

    // Advance raw probe autoincrement so raw ID != attemptNumber (1).
    d1.db.exec(
      `DELETE FROM sqlite_sequence WHERE name = 'continuity_probes';
       INSERT INTO sqlite_sequence (name, seq) VALUES ('continuity_probes', 18);`
    )

    // Write + distinct read; cleanup is intentionally STILL PENDING (probe remains active).
    const putRes = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      blob: syntheticCiphertext(128, 20),
      now: BASE_TIME + 100,
    })
    if (!putRes.ok) throw new Error(`put failed: ${putRes.code}`)
    expect(putRes.objectGeneration).toBe(19)
    expect(
      await getContinuityProbe(env, readAuth, {
        ...bindingOf(attempt),
        objectGeneration: putRes.objectGeneration,
        now: BASE_TIME + 110,
      })
    ).toMatchObject({ ok: true, found: true })

    const alerts: SanitizedOwnerAlert[] = []
    const mismatchRes = await reconcileContinuityProbe(
      env,
      readAuth,
      {
        ...bindingOf(attempt),
        objectGeneration: attempt.attemptNumber,
        localComparison: 'mismatch',
      },
      {
        now: BASE_TIME + 120,
        alertSink: (alert) => {
          alerts.push(alert)
        },
      }
    )

    expect(mismatchRes).toEqual({
      ok: true,
      deduplicated: false,
      outcome: 'incident_recorded',
      objectGeneration: 1,
      probePassed: false,
      attemptStatus: 'failed',
      assignmentOutcome: 'failed',
      verified: false,
      incidentTriggered: true,
      rolloutPaused: true,
      verificationAndRecoveryOpen: true,
    })

    // Rollout automatically paused with sticky incident total and latched bounds.
    expect(readRolloutRow()).toEqual({
      status: 'paused',
      pause_reason: 'incident_checksum_mismatch',
      sticky_incident_total: 1,
      pause_first_incident_id: 1,
      pause_incident_id: 1,
    })
    expect(readAttemptRow(attempt.attemptId)).toMatchObject({
      status: 'failed',
      probe_write_status: 'passed',
      probe_read_status: 'failed',
      probe_delete_status: 'pending',
      probe_generation: 1,
      failure_code: 'probe_read_checksum_mismatch',
    })

    // New migration starts are now blocked by pause.
    expect(await canStartMigration(env, acctOther)).toEqual({
      allowed: false,
      reason: 'rollout_paused',
    })

    // Sanitized owner alert delivered once with zero identifiers/secrets/raw probe IDs and zero analytics fetch.
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      event: 'continuity_rollout_auto_paused',
      incidentClass: 'checksum_mismatch',
      summaryCode: 'probe_read_checksum_mismatch',
      rolloutStatus: 'paused',
      stickyIncidentTotal: 1,
      verificationAndRecoveryOpen: true,
    })
    const leakSurface = JSON.stringify({ alerts, consoleErrors, mismatchRes })
    expect(leakSurface).not.toContain(acct)
    expect(leakSurface).not.toContain(writeAuth.sessionId)
    expect(leakSurface).not.toContain(readAuth.sessionId)
    expect(leakSurface).not.toContain(attempt.attemptId)
    expect(leakSurface).not.toContain(attempt.challenge)
    expect(leakSurface).not.toContain(attempt.probeObjectToken)
    expect(leakSurface).not.toContain('probe_reconcile')
    expect(fetchSpy).not.toHaveBeenCalled()

    // Exact retry of mismatch is idempotent (no duplicate incident, no second alert).
    const retryMismatch = await reconcileContinuityProbe(
      env,
      writeAuth,
      {
        ...bindingOf(attempt),
        objectGeneration: 1,
        localComparison: 'mismatch',
      },
      {
        now: BASE_TIME + 130,
        alertSink: (alert) => {
          alerts.push(alert)
        },
      }
    )
    expect(retryMismatch).toEqual({
      ...mismatchRes,
      deduplicated: true,
      incidentTriggered: false,
    })
    expect(alerts).toHaveLength(1)
    expect(readIncidentCount()).toBe(1)
    expect(readRolloutRow().sticky_incident_total).toBe(1)

    // Even after orphan cleanup sweeps the uncleaned active probe blob, exact mismatch retry remains idempotent.
    expect(
      await cleanupExpiredContinuityProbes(env, { now: BASE_TIME + 140 })
    ).toMatchObject({ ok: true, expiredOrphansCleared: 1 })
    expect(
      await reconcileContinuityProbe(
        env,
        readAuth,
        { ...bindingOf(attempt), objectGeneration: 1, localComparison: 'mismatch' },
        { now: BASE_TIME + 145 }
      )
    ).toEqual({
      ...mismatchRes,
      deduplicated: true,
      incidentTriggered: false,
    })

    // Cannot hide or overwrite the incident with a later matched or incomplete retry (nor raw autoincrement ID).
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...bindingOf(attempt), objectGeneration: 1, localComparison: 'matched' },
        { now: BASE_TIME + 150 }
      )
    ).toEqual({ ok: false, code: 'attempt_terminal' })
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...bindingOf(attempt), objectGeneration: 1, localComparison: 'incomplete' },
        { now: BASE_TIME + 151 }
      )
    ).toEqual({ ok: false, code: 'attempt_terminal' })
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...bindingOf(attempt), objectGeneration: 19, localComparison: 'mismatch' },
        { now: BASE_TIME + 152 }
      )
    ).toEqual({ ok: false, code: 'generation_mismatch' })
    expect(readRolloutRow().status).toBe('paused')
    expect(readAttemptRow(attempt.attemptId).probe_read_status).toBe('failed')
  })

  it('preserves recovery during pause, second-attempt public generation = 2, partial/legacy observeIsolatedProbe compatibility, and refuses mismatch after pass', async () => {
    const db = continuityDb(d1)
    const acct = syntheticId(0x10, 30)
    const acctLegacy = syntheticId(0x10, 31)
    seedAccountWithProof({ accountId: acct, seed: 30, keyEpoch: 1 })
    seedAccountWithProof({ accountId: acctLegacy, seed: 31, keyEpoch: 1 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 40), seed: 40 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 41), seed: 41 })

    await setupActiveCohortWithAccounts([
      { accountId: acct, isCanary: true, priorData: true },
      { accountId: acctLegacy, isCanary: true, priorData: true },
    ])

    // Attempt 1 fails with mismatch -> pauses rollout.
    const att1 = await stageAttemptForAccount({ accountId: acct, idempotencyKey: 'start-1' })
    const put1 = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(att1),
      blob: syntheticCiphertext(80, 1),
      now: BASE_TIME + 100,
    })
    if (!put1.ok) throw new Error('expected put1')
    expect(
      await getContinuityProbe(env, readAuth, {
        ...bindingOf(att1),
        objectGeneration: put1.objectGeneration,
        now: BASE_TIME + 110,
      })
    ).toMatchObject({ ok: true, found: true })
    expect(
      await reconcileContinuityProbe(
        env,
        readAuth,
        { ...bindingOf(att1), objectGeneration: 1, localComparison: 'mismatch' },
        { now: BASE_TIME + 120 }
      )
    ).toMatchObject({ ok: true, outcome: 'incident_recorded', rolloutPaused: true })

    // Acknowledge + remediate incident, then open recovery attempt #2 WHILE PAUSED.
    expect(
      await acknowledgeIncident(db, {
        incidentNumber: 1,
        acknowledgedCode: 'investigated',
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
        now: BASE_TIME + 200,
      })
    ).toMatchObject({ ok: true })
    expect(
      await recordRemediation(db, {
        incidentNumber: 1,
        remediationCode: 'probe_fix',
        fixedAppBuild: '1.61.1+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 210,
      })
    ).toMatchObject({ ok: true })

    const recovery = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acct,
      idempotencyKey: 'recover-2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.61.1+1',
      now: BASE_TIME + 220,
    })
    if (!recovery.ok) throw new Error(`recovery failed: ${recovery.code}`)
    expect(recovery.attemptNumber).toBe(2)

    // Superseded attempt #1 is now stale even for its original mismatch replay.
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...bindingOf(att1), objectGeneration: 1, localComparison: 'mismatch' },
        { now: BASE_TIME + 230 }
      )
    ).toEqual({ ok: false, code: 'stale_attempt' })

    // Recovery attempt #2 runs full probe roundtrip during pause (bump raw sequence so raw ID != 2).
    d1.db
      .prepare(`UPDATE sqlite_sequence SET seq = 70 WHERE name = 'continuity_probes'`)
      .run()
    const { rawObjectGeneration, completedAt } = await runFullProbeStoreRoundtrip({
      writeAuth,
      readAuth,
      attempt: recovery,
      seed: 2,
      now: BASE_TIME + 240,
    })
    expect(rawObjectGeneration).toBe(71)
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...bindingOf(recovery), objectGeneration: rawObjectGeneration, localComparison: 'matched' },
        { now: completedAt + 9 }
      )
    ).toEqual({ ok: false, code: 'generation_mismatch' })
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...bindingOf(recovery), objectGeneration: 1, localComparison: 'matched' },
        { now: completedAt + 10 }
      )
    ).toEqual({ ok: false, code: 'generation_mismatch' })

    // Prior external observeIsolatedProbe(write) with matching generation = 2 interoperates cleanly.
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: acct,
        attemptId: recovery.attemptId,
        probeObjectToken: recovery.probeObjectToken,
        dedupKey: 'external-write-2',
        observedKeyEpoch: 1,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 2,
        now: completedAt + 15,
      })
    ).toMatchObject({ ok: true, verified: false })

    // Reconcile passes read -> delete while rollout is paused!
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...bindingOf(recovery), objectGeneration: 2, localComparison: 'matched' },
        { now: completedAt + 20 }
      )
    ).toEqual({
      ok: true,
      deduplicated: false,
      outcome: 'passed',
      objectGeneration: 2,
      probePassed: true,
      attemptStatus: 'verifying',
      assignmentOutcome: 'in_progress',
      verified: false,
      incidentTriggered: false,
      rolloutPaused: true,
      verificationAndRecoveryOpen: true,
    })

    // A later mismatch after probe already passed must fail closed (cannot retroactively poison passed probe).
    expect(
      await reconcileContinuityProbe(
        env,
        readAuth,
        { ...bindingOf(recovery), objectGeneration: 2, localComparison: 'mismatch' },
        { now: completedAt + 25 }
      )
    ).toEqual({ ok: false, code: 'probe_out_of_order' })
    expect(readIncidentCount()).toBe(1)

    // Complete remaining non-probe checks + explicit client verification result -> verifies cleanly during pause!
    await passNonProbeChecks({
      accountId: acct,
      attempt: recovery,
      includeClientResult: true,
      expectVerifiedOnClientResult: true,
      now: completedAt + 30,
    })
    expect(readAttemptRow(recovery.attemptId).status).toBe('verified')

    // Rollout remains paused from incident #1; legacy direct observeIsolatedProbe path on
    // another account remains intact during pause.
    expect(readRolloutRow()).toMatchObject({
      status: 'paused',
      pause_reason: 'incident_checksum_mismatch',
    })
    const legacyAttempt = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acctLegacy,
      idempotencyKey: 'legacy-recover',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      appBuild: '1.61.1+1',
      now: completedAt + 100,
    })
    if (!legacyAttempt.ok) throw new Error(`legacy recovery failed: ${legacyAttempt.code}`)
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: acctLegacy,
        attemptId: legacyAttempt.attemptId,
        probeObjectToken: legacyAttempt.probeObjectToken,
        dedupKey: 'leg-w',
        observedKeyEpoch: 1,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 7,
        now: completedAt + 110,
      })
    ).toMatchObject({ ok: true })
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: acctLegacy,
        attemptId: legacyAttempt.attemptId,
        probeObjectToken: legacyAttempt.probeObjectToken,
        dedupKey: 'leg-r',
        observedKeyEpoch: 1,
        phase: 'read',
        outcome: 'passed',
        objectGeneration: 7,
        checksumMatched: true,
        now: completedAt + 120,
      })
    ).toMatchObject({ ok: true })
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: acctLegacy,
        attemptId: legacyAttempt.attemptId,
        probeObjectToken: legacyAttempt.probeObjectToken,
        dedupKey: 'leg-d',
        observedKeyEpoch: 1,
        phase: 'delete',
        outcome: 'passed',
        cleanupConfirmed: true,
        now: completedAt + 130,
      })
    ).toMatchObject({ ok: true })
  })

  it('enforces stale, revoked, detached, v1, cross-account, wrong-token, epoch-drift, committed-generation-drift, and timed-out guards', async () => {
    const acct = syntheticId(0x10, 40)
    const acctOther = syntheticId(0x10, 41)
    seedAccountWithProof({ accountId: acct, seed: 40, keyEpoch: 2, proofGeneration: 3 })
    seedAccountWithProof({ accountId: acctOther, seed: 41, keyEpoch: 2, proofGeneration: 1 })

    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 50), seed: 50, keyEpoch: 2 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 51), seed: 51, keyEpoch: 2 })
    const v1Auth = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 52),
      seed: 52,
      keyEpoch: 2,
      proofVersion: 1,
    })
    const revokedAuth = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 53),
      seed: 53,
      keyEpoch: 2,
      revokedAt: BASE_TIME + 5,
    })
    const expiredSessionAuth = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 54),
      seed: 54,
      keyEpoch: 2,
      expiresAt: BASE_TIME + 50,
    })
    const otherAuth = seedSession({ accountId: acctOther, sessionId: syntheticId(0x20, 55), seed: 55, keyEpoch: 2 })

    await setupActiveCohortWithAccounts([{ accountId: acct }, { accountId: acctOther }])
    const attempt = await stageAttemptForAccount({ accountId: acct, keyEpoch: 2 })
    const { completedAt } = await runFullProbeStoreRoundtrip({
      writeAuth,
      readAuth,
      attempt,
      seed: 40,
      now: BASE_TIME + 100,
    })
    const validEvidence: ReconcileContinuityProbeEvidence = {
      ...bindingOf(attempt),
      objectGeneration: 1,
      localComparison: 'matched',
    }
    const t = completedAt + 10

    // Revoked / expired / wrong-platform / v1 sessions.
    expect(await reconcileContinuityProbe(env, revokedAuth, validEvidence, { now: t })).toEqual({
      ok: false,
      code: 'unauthorized',
    })
    expect(await reconcileContinuityProbe(env, expiredSessionAuth, validEvidence, { now: t })).toEqual({
      ok: false,
      code: 'unauthorized',
    })
    expect(
      await reconcileContinuityProbe(env, { ...writeAuth, platform: 'android' }, validEvidence, { now: t })
    ).toEqual({ ok: false, code: 'unauthorized' })
    expect(await reconcileContinuityProbe(env, v1Auth, validEvidence, { now: t })).toEqual({
      ok: false,
      code: 'upgrade_required',
    })

    // Cross-account caller cannot observe or mutate another account's attempt.
    expect(await reconcileContinuityProbe(env, otherAuth, validEvidence, { now: t })).toEqual({
      ok: false,
      code: 'attempt_not_found',
    })

    // Wrong challenge / wrong probeObjectToken.
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...validEvidence, challenge: 'X'.repeat(attempt.challenge.length) },
        { now: t }
      )
    ).toEqual({ ok: false, code: 'invalid_challenge' })
    expect(
      await reconcileContinuityProbe(
        env,
        writeAuth,
        { ...validEvidence, probeObjectToken: 'Y'.repeat(attempt.probeObjectToken.length) },
        { now: t }
      )
    ).toEqual({ ok: false, code: 'probe_object_mismatch' })

    // Timed-out attempt.
    expect(
      await reconcileContinuityProbe(env, writeAuth, validEvidence, {
        now: attempt.deadlineAt,
      })
    ).toEqual({ ok: false, code: 'attempt_timed_out' })

    // Committed generation drift after probe write.
    d1.db
      .prepare('UPDATE account_proofs SET generation = 4 WHERE account_id = ?')
      .run(acct)
    expect(await reconcileContinuityProbe(env, writeAuth, validEvidence, { now: t })).toEqual({
      ok: false,
      code: 'committed_generation_mismatch',
    })
    d1.db
      .prepare('UPDATE account_proofs SET generation = 3 WHERE account_id = ?')
      .run(acct)

    // Key epoch drift.
    d1.db.prepare('UPDATE accounts SET key_epoch = 3 WHERE id = ?').run(acct)
    d1.db.prepare('UPDATE account_proofs SET key_epoch = 3 WHERE account_id = ?').run(acct)
    d1.db.prepare('UPDATE account_sessions SET key_epoch = 3 WHERE id = ?').run(writeAuth.sessionId)
    expect(
      await reconcileContinuityProbe(env, { ...writeAuth, keyEpoch: 3 }, validEvidence, { now: t })
    ).toEqual({ ok: false, code: 'epoch_mismatch' })
    d1.db.prepare('UPDATE accounts SET key_epoch = 2 WHERE id = ?').run(acct)
    d1.db.prepare('UPDATE account_proofs SET key_epoch = 2 WHERE account_id = ?').run(acct)
    d1.db.prepare('UPDATE account_sessions SET key_epoch = 2 WHERE id = ?').run(writeAuth.sessionId)

    // Detached account (proof removed).
    d1.db.prepare('DELETE FROM account_proofs WHERE account_id = ?').run(acct)
    expect(await reconcileContinuityProbe(env, writeAuth, validEvidence, { now: t })).toEqual({
      ok: false,
      code: 'unauthorized',
    })

    // Nothing mutated throughout all rejections.
    expect(readAttemptRow(attempt.attemptId)).toMatchObject({
      status: 'started',
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
    })
    expect(readIncidentCount()).toBe(0)
  })

  it('prevents pre-batch TOCTOU races on both matched and mismatch paths with zero partial mutations and clean concurrent deduplication', async () => {
    const setupRaceFixture = async (
      seed: number,
      mode: 'matched' | 'mismatch'
    ) => {
      d1 = makeMemoryD1()
      env = { ACCOUNTS_DB: d1 }
      const acct = syntheticId(0x10, seed)
      seedAccountWithProof({ accountId: acct, seed, keyEpoch: 1, proofGeneration: 2 })
      const writeAuth = seedSession({
        accountId: acct,
        sessionId: syntheticId(0x20, seed * 2),
        seed: seed * 2,
        keyEpoch: 1,
      })
      const readAuth = seedSession({
        accountId: acct,
        sessionId: syntheticId(0x20, seed * 2 + 1),
        seed: seed * 2 + 1,
        keyEpoch: 1,
      })
      await setupActiveCohortWithAccounts([{ accountId: acct }])
      const attempt = await stageAttemptForAccount({ accountId: acct })

      if (mode === 'matched') {
        await runFullProbeStoreRoundtrip({
          writeAuth,
          readAuth,
          attempt,
          seed,
          now: BASE_TIME + 100,
        })
      } else {
        const putRes = await putContinuityProbe(env, writeAuth, {
          ...bindingOf(attempt),
          blob: syntheticCiphertext(96, seed),
          now: BASE_TIME + 100,
        })
        if (!putRes.ok) throw new Error('put failed')
        expect(
          await getContinuityProbe(env, readAuth, {
            ...bindingOf(attempt),
            objectGeneration: putRes.objectGeneration,
            now: BASE_TIME + 110,
          })
        ).toMatchObject({ ok: true, found: true })
      }
      return { acct, writeAuth, readAuth, attempt }
    }

    const runWithPreBatchMutation = async (
      mode: 'matched' | 'mismatch',
      seed: number,
      mutateBeforeCommit: (ctx: {
        acct: string
        writeAuth: AccountAuth
        readAuth: AccountAuth
        attempt: StagedAttempt
      }) => void,
      expectedCode: string
    ) => {
      const ctx = await setupRaceFixture(seed, mode)
      const origBatch = d1.batch.bind(d1)
      let mutated = false
      const spy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
        // readContinuityProbeReceipt uses a 6-statement batch; mutation batch has > 10 statements.
        if (stmts.length > 10 && !mutated) {
          mutated = true
          mutateBeforeCommit(ctx)
        }
        return origBatch(stmts)
      })

      const res = await reconcileContinuityProbe(
        env,
        ctx.writeAuth,
        {
          ...bindingOf(ctx.attempt),
          objectGeneration: 1,
          localComparison: mode,
        },
        { now: BASE_TIME + 200 }
      )
      spy.mockRestore()
      expect(mutated).toBe(true)
      expect(res).toEqual({ ok: false, code: expectedCode })

      // Verify ZERO ledger mutations leaked across the failed atomic batch!
      expect(readAttemptRow(ctx.attempt.attemptId)).toMatchObject({
        probe_write_status: 'pending',
        probe_read_status: 'pending',
        probe_delete_status: 'pending',
      })
      const obsCount = (
        d1.db
          .prepare('SELECT COUNT(*) AS c FROM continuity_observations WHERE scope_key = ?')
          .get(`attempt:${ctx.attempt.attemptId}`) as { c: number }
      ).c
      expect(obsCount).toBe(0)
      expect(readIncidentCount()).toBe(0)
      expect(readRolloutRow()).toMatchObject({
        status: 'active',
        sticky_incident_total: 0,
      })
    }

    for (const [modeIdx, mode] of (['matched', 'mismatch'] as const).entries()) {
      const baseSeed = 60 + modeIdx * 20

      // 1. Session revoked right before mutation batch.
      await runWithPreBatchMutation(
        mode,
        baseSeed + 1,
        ({ writeAuth }) => {
          d1.db
            .prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
            .run(BASE_TIME + 195, writeAuth.sessionId)
        },
        'unauthorized'
      )

      // 2. Account key epoch rotated right before mutation batch.
      await runWithPreBatchMutation(
        mode,
        baseSeed + 2,
        ({ acct }) => {
          d1.db.prepare('UPDATE accounts SET key_epoch = 2 WHERE id = ?').run(acct)
        },
        'unauthorized'
      )

      // 3. Committed proof generation changed right before mutation batch.
      await runWithPreBatchMutation(
        mode,
        baseSeed + 3,
        ({ acct }) => {
          d1.db
            .prepare('UPDATE account_proofs SET generation = 9 WHERE account_id = ?')
            .run(acct)
        },
        'committed_generation_mismatch'
      )

      // 4. Attempt superseded by newer currentAttemptId right before mutation batch.
      await runWithPreBatchMutation(
        mode,
        baseSeed + 4,
        ({ acct }) => {
          d1.db
            .prepare(
              `UPDATE continuity_assignments SET current_attempt_id = 'superseded_new_attempt_id' WHERE account_id = ?`
            )
            .run(acct)
        },
        'stale_attempt'
      )

      // 5. Probe swept to expired right before mutation batch.
      await runWithPreBatchMutation(
        mode,
        baseSeed + 5,
        ({ attempt }) => {
          d1.db
            .prepare(
              `UPDATE continuity_probes SET state = 'expired', blob_b64 = NULL, blob_size = NULL, expired_at = ? WHERE attempt_id = ?`
            )
            .run(BASE_TIME + 195, attempt.attemptId)
        },
        'probe_expired'
      )

      // 6. Account detached (deleted from accounts) right before mutation batch.
      await runWithPreBatchMutation(
        mode,
        baseSeed + 6,
        ({ acct }) => {
          d1.db.prepare('DELETE FROM account_sessions WHERE account_id = ?').run(acct)
          d1.db.prepare('DELETE FROM account_proofs WHERE account_id = ?').run(acct)
          d1.db.prepare('DELETE FROM accounts WHERE id = ?').run(acct)
        },
        'unauthorized'
      )

      // 7. Attempt deadline elapsed right before mutation batch.
      await runWithPreBatchMutation(
        mode,
        baseSeed + 7,
        ({ attempt }) => {
          d1.db
            .prepare('UPDATE continuity_attempts SET deadline_at = ? WHERE id = ?')
            .run(BASE_TIME + 200, attempt.attemptId)
        },
        'attempt_timed_out'
      )
    }

    // 8. Post-delete absence confirmation cleared right before matched mutation batch.
    await runWithPreBatchMutation(
      'matched',
      110,
      ({ attempt }) => {
        d1.db
          .prepare(
            'UPDATE continuity_probes SET post_delete_absence_confirmed_at = NULL WHERE attempt_id = ?'
          )
          .run(attempt.attemptId)
      },
      'probe_cleanup_incomplete'
    )

    // 9. Concurrent identical mismatch race: winning call records incident once; loser deduplicates cleanly without double pause/alert.
    const raceMismatchCtx = await setupRaceFixture(111, 'mismatch')
    const alerts: SanitizedOwnerAlert[] = []
    const origBatchM = d1.batch.bind(d1)
    let injectedConcurrentMismatch = false
    const raceSpyM = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length > 10 && !injectedConcurrentMismatch) {
        injectedConcurrentMismatch = true
        raceSpyM.mockImplementation(origBatchM)
        const winner = await reconcileContinuityProbe(
          env,
          raceMismatchCtx.readAuth,
          {
            ...bindingOf(raceMismatchCtx.attempt),
            objectGeneration: 1,
            localComparison: 'mismatch',
          },
          {
            now: BASE_TIME + 205,
            alertSink: (a) => {
              alerts.push(a)
            },
          }
        )
        expect(winner).toMatchObject({
          ok: true,
          deduplicated: false,
          outcome: 'incident_recorded',
          incidentTriggered: true,
          rolloutPaused: true,
        })
      }
      return origBatchM(stmts)
    })
    const loserMismatch = await reconcileContinuityProbe(
      env,
      raceMismatchCtx.writeAuth,
      {
        ...bindingOf(raceMismatchCtx.attempt),
        objectGeneration: 1,
        localComparison: 'mismatch',
      },
      {
        now: BASE_TIME + 206,
        alertSink: (a) => {
          alerts.push(a)
        },
      }
    )
    raceSpyM.mockRestore()
    expect(loserMismatch).toMatchObject({
      ok: true,
      deduplicated: true,
      outcome: 'incident_recorded',
      incidentTriggered: false,
      rolloutPaused: true,
    })
    expect(readIncidentCount()).toBe(1)
    expect(readRolloutRow().sticky_incident_total).toBe(1)
    expect(alerts).toHaveLength(1)

    // 10. Concurrent identical matched race: winning call passes once; loser deduplicates cleanly.
    const raceMatchCtx = await setupRaceFixture(112, 'matched')
    const origBatchP = d1.batch.bind(d1)
    let injectedConcurrentMatch = false
    const raceSpyP = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length > 10 && !injectedConcurrentMatch) {
        injectedConcurrentMatch = true
        raceSpyP.mockImplementation(origBatchP)
        const winner = await reconcileContinuityProbe(
          env,
          raceMatchCtx.writeAuth,
          {
            ...bindingOf(raceMatchCtx.attempt),
            objectGeneration: 1,
            localComparison: 'matched',
          },
          { now: BASE_TIME + 205 }
        )
        expect(winner).toMatchObject({
          ok: true,
          deduplicated: false,
          outcome: 'passed',
          probePassed: true,
        })
      }
      return origBatchP(stmts)
    })
    const loserMatch = await reconcileContinuityProbe(
      env,
      raceMatchCtx.readAuth,
      {
        ...bindingOf(raceMatchCtx.attempt),
        objectGeneration: 1,
        localComparison: 'matched',
      },
      { now: BASE_TIME + 206 }
    )
    raceSpyP.mockRestore()
    expect(loserMatch).toMatchObject({
      ok: true,
      deduplicated: true,
      outcome: 'passed',
      probePassed: true,
    })
  })

  it('classifies terminal attempts with no probe row (failed pre-probe or pruned tombstone) as attempt_terminal consistently across matched, mismatch, and incomplete while preserving timeout precedence and manual pause recovery', async () => {
    const db = continuityDb(d1)
    const acctPreFail = syntheticId(0x10, 120)
    const acctVerifiedPruned = syntheticId(0x10, 121)
    const acctMismatchPruned = syntheticId(0x10, 122)
    const acctManualPause = syntheticId(0x10, 123)
    for (const [idx, accountId] of [
      acctPreFail,
      acctVerifiedPruned,
      acctMismatchPruned,
      acctManualPause,
    ].entries()) {
      seedAccountWithProof({ accountId, seed: 120 + idx, keyEpoch: 1, proofGeneration: 2 })
    }
    const sPreW = seedSession({ accountId: acctPreFail, sessionId: syntheticId(0x20, 220), seed: 220 })
    const sVerW = seedSession({ accountId: acctVerifiedPruned, sessionId: syntheticId(0x20, 221), seed: 221 })
    const sVerR = seedSession({ accountId: acctVerifiedPruned, sessionId: syntheticId(0x20, 222), seed: 222 })
    const sMisW = seedSession({ accountId: acctMismatchPruned, sessionId: syntheticId(0x20, 223), seed: 223 })
    const sMisR = seedSession({ accountId: acctMismatchPruned, sessionId: syntheticId(0x20, 224), seed: 224 })
    const sManW = seedSession({ accountId: acctManualPause, sessionId: syntheticId(0x20, 225), seed: 225 })
    const sManR = seedSession({ accountId: acctManualPause, sessionId: syntheticId(0x20, 226), seed: 226 })

    await setupActiveCohortWithAccounts([
      { accountId: acctPreFail },
      { accountId: acctVerifiedPruned },
      { accountId: acctMismatchPruned },
      { accountId: acctManualPause },
    ])

    const attPreFail = await stageAttemptForAccount({ accountId: acctPreFail })
    const attVerifiedPruned = await stageAttemptForAccount({ accountId: acctVerifiedPruned })
    const attMismatchPruned = await stageAttemptForAccount({ accountId: acctMismatchPruned })
    const attManualPause = await stageAttemptForAccount({ accountId: acctManualPause })

    // Explicit manual pause with expectedStateVersion succeeds and keeps reconciliation open.
    const paused = await pauseRollout(db, {
      expectedStateVersion: 2,
      reason: 'manual',
      now: BASE_TIME + 50,
    })
    expect(paused).toMatchObject({
      ok: true,
      rollout: { status: 'paused', pauseReason: 'manual' },
    })
    expect(readRolloutRow()).toMatchObject({
      status: 'paused',
      pause_reason: 'manual',
    })
    const manualRoundtrip = await runFullProbeStoreRoundtrip({
      writeAuth: sManW,
      readAuth: sManR,
      attempt: attManualPause,
      seed: 123,
      now: BASE_TIME + 60,
    })
    expect(
      await reconcileContinuityProbe(
        env,
        sManW,
        {
          ...bindingOf(attManualPause),
          objectGeneration: 1,
          localComparison: 'matched',
        },
        { now: manualRoundtrip.completedAt + 5 }
      )
    ).toMatchObject({
      ok: true,
      deduplicated: false,
      outcome: 'passed',
      probePassed: true,
      rolloutPaused: true,
      verificationAndRecoveryOpen: true,
    })

    // 1. Terminal attempt failed pre-probe (no continuity_probes row ever written):
    //    matched, mismatch, and incomplete MUST all return attempt_terminal (never incomplete_evidence).
    expect(
      await recordClientVerificationResult(env, {
        migrationVersion: V2,
        accountId: acctPreFail,
        attemptId: attPreFail.attemptId,
        challenge: attPreFail.challenge,
        dedupKey: 'pre-probe-fail',
        observedKeyEpoch: 1,
        outcome: 'failed',
        now: BASE_TIME + 100,
      })
    ).toMatchObject({ ok: true, attemptStatus: 'failed' })

    for (const localComparison of ['matched', 'mismatch', 'incomplete'] as const) {
      expect(
        await reconcileContinuityProbe(
          env,
          sPreW,
          {
            ...bindingOf(attPreFail),
            ...(localComparison === 'incomplete' ? {} : { objectGeneration: 1 }),
            localComparison,
          },
          { now: BASE_TIME + 110 }
        )
      ).toEqual({ ok: false, code: 'attempt_terminal' })
    }

    // 2. Verified attempt whose probe tombstone is later pruned:
    //    Before pruning: matched replay is idempotent (deduplicated: true).
    //    After pruning: matched, mismatch, and incomplete all return attempt_terminal.
    await passNonProbeChecks({
      accountId: acctVerifiedPruned,
      attempt: attVerifiedPruned,
      includeClientResult: true,
      now: BASE_TIME + 120,
    })
    const verRoundtrip = await runFullProbeStoreRoundtrip({
      writeAuth: sVerW,
      readAuth: sVerR,
      attempt: attVerifiedPruned,
      seed: 121,
      now: BASE_TIME + 180,
    })
    expect(
      await reconcileContinuityProbe(
        env,
        sVerW,
        { ...bindingOf(attVerifiedPruned), objectGeneration: 1, localComparison: 'matched' },
        { now: verRoundtrip.completedAt + 10 }
      )
    ).toMatchObject({ ok: true, deduplicated: false, verified: true, attemptStatus: 'verified' })

    // Exact idempotent replay while tombstone still exists:
    expect(
      await reconcileContinuityProbe(
        env,
        sVerR,
        { ...bindingOf(attVerifiedPruned), objectGeneration: 1, localComparison: 'matched' },
        { now: verRoundtrip.completedAt + 20 }
      )
    ).toMatchObject({ ok: true, deduplicated: true, verified: true, attemptStatus: 'verified' })

    // 3. Mismatch-failed attempt whose probe tombstone is later pruned:
    const putMis = await putContinuityProbe(env, sMisW, {
      ...bindingOf(attMismatchPruned),
      blob: syntheticCiphertext(96, 122),
      now: BASE_TIME + 250,
    })
    if (!putMis.ok) throw new Error('expected putMis')
    expect(
      await getContinuityProbe(env, sMisR, {
        ...bindingOf(attMismatchPruned),
        objectGeneration: putMis.objectGeneration,
        now: BASE_TIME + 260,
      })
    ).toMatchObject({ ok: true, found: true })
    expect(
      await reconcileContinuityProbe(
        env,
        sMisR,
        { ...bindingOf(attMismatchPruned), objectGeneration: 1, localComparison: 'mismatch' },
        { now: BASE_TIME + 270 }
      )
    ).toMatchObject({
      ok: true,
      deduplicated: false,
      outcome: 'incident_recorded',
      incidentTriggered: true,
    })

    // Prune both terminal tombstones (first expires uncleaned mismatch probe, second prunes tombstones).
    const pruneNow = BASE_TIME + 10_000
    expect(
      await cleanupExpiredContinuityProbes(env, {
        now: pruneNow,
        tombstoneRetentionMs: 0,
      })
    ).toMatchObject({ ok: true, expiredOrphansCleared: 1, tombstonesPruned: 2 })
    expect(
      d1.db
        .prepare('SELECT COUNT(*) AS c FROM continuity_probes WHERE attempt_id IN (?, ?)')
        .get(attVerifiedPruned.attemptId, attMismatchPruned.attemptId)
    ).toEqual({ c: 0 })

    for (const localComparison of ['matched', 'mismatch', 'incomplete'] as const) {
      expect(
        await reconcileContinuityProbe(
          env,
          sVerW,
          {
            ...bindingOf(attVerifiedPruned),
            ...(localComparison === 'incomplete' ? {} : { objectGeneration: 1 }),
            localComparison,
          },
          { now: pruneNow + 10 }
        )
      ).toEqual({ ok: false, code: 'attempt_terminal' })
      expect(
        await reconcileContinuityProbe(
          env,
          sMisW,
          {
            ...bindingOf(attMismatchPruned),
            ...(localComparison === 'incomplete' ? {} : { objectGeneration: 1 }),
            localComparison,
          },
          { now: pruneNow + 10 }
        )
      ).toEqual({ ok: false, code: 'attempt_terminal' })
    }

    // 4. Pre-batch race timeout precedence when both probe row disappears AND attempt times out:
    for (const mode of ['matched', 'mismatch'] as const) {
      d1 = makeMemoryD1()
      env = { ACCOUNTS_DB: d1 }
      const acctRaceTimeout = syntheticId(0x10, mode === 'matched' ? 124 : 125)
      seedAccountWithProof({
        accountId: acctRaceTimeout,
        seed: mode === 'matched' ? 124 : 125,
        keyEpoch: 1,
      })
      const sRtW = seedSession({
        accountId: acctRaceTimeout,
        sessionId: syntheticId(0x20, mode === 'matched' ? 227 : 229),
        seed: mode === 'matched' ? 227 : 229,
      })
      const sRtR = seedSession({
        accountId: acctRaceTimeout,
        sessionId: syntheticId(0x20, mode === 'matched' ? 228 : 230),
        seed: mode === 'matched' ? 228 : 230,
      })
      await setupActiveCohortWithAccounts([{ accountId: acctRaceTimeout }])
      const attRaceTimeout = await stageAttemptForAccount({ accountId: acctRaceTimeout })
      const rtRoundtrip = await runFullProbeStoreRoundtrip({
        writeAuth: sRtW,
        readAuth: sRtR,
        attempt: attRaceTimeout,
        seed: mode === 'matched' ? 124 : 125,
        now: BASE_TIME + 100,
      })

      const origBatch = d1.batch.bind(d1)
      let injected = false
      const spy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
        if (stmts.length > 10 && !injected) {
          injected = true
          d1.db
            .prepare('DELETE FROM continuity_probes WHERE attempt_id = ?')
            .run(attRaceTimeout.attemptId)
          d1.db
            .prepare(`UPDATE continuity_attempts SET status = 'timed_out' WHERE id = ?`)
            .run(attRaceTimeout.attemptId)
        }
        return origBatch(stmts)
      })
      const raceTimeoutRes = await reconcileContinuityProbe(
        env,
        sRtW,
        { ...bindingOf(attRaceTimeout), objectGeneration: 1, localComparison: mode },
        { now: rtRoundtrip.completedAt + 10 }
      )
      spy.mockRestore()
      expect(injected).toBe(true)
      expect(raceTimeoutRes).toEqual({ ok: false, code: 'attempt_timed_out' })
    }
  })
})
