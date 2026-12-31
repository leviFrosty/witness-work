import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configuredOwnerAlertSink } from './alerts'
import { maintainContinuity } from './maintenance'
import { bytesToBase64Url } from '../crypto'
import { failQueries, makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import { recordSentryEvents, type SentryRecorder } from '../test/sentry'
import {
  acknowledgeIncident,
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  canStartMigration,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  continuityDb,
  createDraftCohort,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  getContinuityDashboard,
  isUniqueConstraintError,
  observeCleanDeviceRecovery,
  observeFreshV2Login,
  observeIsolatedProbe,
  observeMembershipCheck,
  observeReadRevisions,
  pauseRollout,
  recordClientVerificationResult,
  recordConfirmedIncident,
  recordMigrationStartFailure,
  recordRemediation,
  reopenPreExistingIssue,
  resumeRollout,
  retryPendingOwnerAlerts,
  stageMigrationStart,
  sweepTimedOutAttempts,
  type ContinuityDeviceMode,
  type ContinuityEnv,
  type ContinuityPlatform,
  type SanitizedOwnerAlert,
} from './index'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const V2 = CONTINUITY_MIGRATION_VERSION

let d1: MemoryD1 & D1Database
let env: ContinuityEnv
let recorder: SentryRecorder
let alerts: SanitizedOwnerAlert[]
let errorLogs: string[]

const accountId = (seed: number): string => {
  const bytes = new Uint8Array(16)
  bytes[0] = (seed >> 8) & 0xff
  bytes[1] = seed & 0xff
  bytes.fill(0x5a, 2)
  return bytesToBase64Url(bytes)
}

const completeAllVerifications = async (
  acct: string,
  attempt: {
    attemptId: string
    challenge: string
    probeObjectToken: string
    deviceMode: ContinuityDeviceMode
    targetKeyEpoch: number
  },
  options: {
    priorData: boolean
    now?: number
    tag?: string
    clientFirst?: boolean
  }
) => {
  const t = options.now ?? BASE_TIME + 1_000
  const tag = options.tag ?? 'v1'
  const runClient = () =>
    recordClientVerificationResult(env, {
      migrationVersion: V2,
      accountId: acct,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      dedupKey: `${tag}-client`,
      observedKeyEpoch: attempt.targetKeyEpoch,
      outcome: 'passed',
      now: t + 60,
    })

  if (options.clientFirst) {
    const early = await runClient()
    expect(early).toMatchObject({ ok: true, verified: false })
  }

  expect(
    await observeFreshV2Login(env, {
      migrationVersion: V2,
      accountId: acct,
      attemptId: attempt.attemptId,
      dedupKey: `${tag}-login`,
      outcome: 'passed',
      observedProtocolVersion: 2,
      observedKeyEpoch: attempt.targetKeyEpoch,
      freshSignIn: true,
      now: t + 10,
    })
  ).toMatchObject({ ok: true, verified: false })

  if (attempt.deviceMode === 'clean_device_restore') {
    expect(
      await observeCleanDeviceRecovery(env, {
        migrationVersion: V2,
        accountId: acct,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        dedupKey: `${tag}-clean-proof`,
        observedKeyEpoch: attempt.targetKeyEpoch,
        noCachedKeysConfirmed: true,
        recoveryProofVerified: true,
        freshV2SignInVerified: true,
        recoveryMethod: 'recovery_key',
        now: t + 15,
      })
    ).toMatchObject({ ok: true, verified: false })
  }

  expect(
    await observeReadRevisions(env, {
      migrationVersion: V2,
      accountId: acct,
      attemptId: attempt.attemptId,
      dedupKey: `${tag}-rev`,
      observedKeyEpoch: attempt.targetKeyEpoch,
      expectedRevisionCount: options.priorData ? 12 : 0,
      observedRevisionCount: options.priorData ? 12 : 0,
      expectedRevisionSetMatched: true,
      generationMatched: true,
      checksumMatched: true,
      inventoryComplete: true,
      now: t + 20,
    })
  ).toMatchObject({ ok: true, verified: false })

  expect(
    await observeIsolatedProbe(env, {
      migrationVersion: V2,
      accountId: acct,
      attemptId: attempt.attemptId,
      probeObjectToken: attempt.probeObjectToken,
      dedupKey: `${tag}-pw`,
      observedKeyEpoch: attempt.targetKeyEpoch,
      phase: 'write',
      outcome: 'passed',
      objectGeneration: 7,
      now: t + 30,
    })
  ).toMatchObject({ ok: true, verified: false })

  expect(
    await observeIsolatedProbe(env, {
      migrationVersion: V2,
      accountId: acct,
      attemptId: attempt.attemptId,
      probeObjectToken: attempt.probeObjectToken,
      dedupKey: `${tag}-pr`,
      observedKeyEpoch: attempt.targetKeyEpoch,
      phase: 'read',
      outcome: 'passed',
      objectGeneration: 7,
      checksumMatched: true,
      now: t + 35,
    })
  ).toMatchObject({ ok: true, verified: false })

  expect(
    await observeIsolatedProbe(env, {
      migrationVersion: V2,
      accountId: acct,
      attemptId: attempt.attemptId,
      probeObjectToken: attempt.probeObjectToken,
      dedupKey: `${tag}-pd`,
      observedKeyEpoch: attempt.targetKeyEpoch,
      phase: 'delete',
      outcome: 'passed',
      cleanupConfirmed: true,
      now: t + 40,
    })
  ).toMatchObject({ ok: true, verified: false })

  const membership = await observeMembershipCheck(env, {
    migrationVersion: V2,
    accountId: acct,
    attemptId: attempt.attemptId,
    dedupKey: `${tag}-mem`,
    observedKeyEpoch: attempt.targetKeyEpoch,
    expectedMembershipCount: 2,
    observedMembershipCount: 2,
    expectedMemberSetMatched: true,
    generationMatched: true,
    permissionSetMatched: true,
    coverageComplete: true,
    now: t + 45,
  })
  if (options.clientFirst) {
    expect(membership).toMatchObject({
      ok: true,
      verified: true,
      attemptStatus: 'verified',
      assignmentOutcome: 'verified',
    })
    return membership
  }
  expect(membership).toMatchObject({ ok: true, verified: false })

  const final = await runClient()
  expect(final).toMatchObject({
    ok: true,
    verified: true,
    attemptStatus: 'verified',
    assignmentOutcome: 'verified',
  })
  return final
}

const setupPopulationAndActiveCohort = async (
  cohortId: string,
  plannedMemberCount: number,
  members: {
    accountId: string
    priorData: boolean
    isCanary?: boolean
    platform: ContinuityPlatform
    appBuild: string
  }[],
  options: {
    eligibleWithDataPopulation?: number
    eligibleNoDataPopulation?: number
    now?: number
  } = {}
) => {
  const db = continuityDb(d1)
  const now = options.now ?? BASE_TIME
  const pop = await freezeMigrationPopulation(db, {
    eligibleWithDataPopulation: options.eligibleWithDataPopulation ?? 100,
    eligibleNoDataPopulation: options.eligibleNoDataPopulation ?? 20,
    confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
    now,
  })
  expect(pop).toMatchObject({ ok: true })
  if (!pop.ok) throw new Error('population freeze failed')

  expect(
    await createDraftCohort(db, {
      cohortId,
      plannedMemberCount,
      now: now + 1,
    })
  ).toMatchObject({ ok: true })
  expect(
    await addDraftCohortMembers(db, { cohortId, members, now: now + 2 })
  ).toMatchObject({ ok: true, addedCount: members.length })
  expect(await freezeCohort(db, { cohortId, now: now + 3 })).toMatchObject({
    ok: true,
  })
  const expanded = await expandRolloutToCohort(db, {
    cohortId,
    expectedStateVersion: pop.population.stateVersion,
    confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
    now: now + 4,
  })
  expect(expanded).toMatchObject({ ok: true })
  return expanded
}

beforeEach(() => {
  d1 = makeMemoryD1()
  env = { ACCOUNTS_DB: d1 }
  alerts = []
  errorLogs = []
  recorder = recordSentryEvents()
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errorLogs.push(args.map(String).join(' '))
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  recorder.stop()
  vi.restoreAllMocks()
})

describe('continuity rollout guard, default DENY, and frozen migration-wide denominator', () => {
  it('fails closed in every unactivated state, requires frozen population, and redacts D1 errors', async () => {
    const a1 = accountId(1)
    expect(await canStartMigration({}, a1)).toEqual({
      allowed: false,
      reason: 'db_unavailable',
    })
    expect(await canStartMigration(env, 'bad-id')).toEqual({
      allowed: false,
      reason: 'invalid_account',
    })
    expect(await canStartMigration(env, a1)).toEqual({
      allowed: false,
      reason: 'rollout_disabled',
    })
    // Rejects wrong migrationVersion explicitly.
    expect(
      await stageMigrationStart(env, {
        migrationVersion: 1 as never,
        accountId: a1,
        idempotencyKey: 'wrong-version',
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        now: BASE_TIME,
      })
    ).toEqual({ ok: false, code: 'unsupported_migration_version' })

    // Cohort created & frozen BEFORE population freeze cannot expand.
    const db = continuityDb(d1)
    await createDraftCohort(db, {
      cohortId: 'canary-0',
      plannedMemberCount: 5,
      now: BASE_TIME,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'canary-0',
      members: [
        { accountId: a1, priorData: true, platform: 'ios', appBuild: '1.45.0+1' },
      ],
      now: BASE_TIME + 1,
    })
    await freezeCohort(db, { cohortId: 'canary-0', now: BASE_TIME + 2 })
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'canary-0',
        expectedStateVersion: 0,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 3,
      })
    ).toMatchObject({
      ok: false,
      code: 'expansion_blocked',
      expansionGate: {
        canExpand: false,
        blockedReasons: ['population_not_frozen'],
      },
    })

    // Freeze migration-wide population once; second attempt fails closed.
    expect(
      await freezeMigrationPopulation(db, {
        eligibleWithDataPopulation: 500,
        eligibleNoDataPopulation: 40,
        confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
        now: BASE_TIME + 4,
      })
    ).toMatchObject({
      ok: true,
      population: { eligibleWithDataPopulation: 500, stateVersion: 1 },
    })
    expect(
      await freezeMigrationPopulation(db, {
        eligibleWithDataPopulation: 999,
        confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
        now: BASE_TIME + 5,
      })
    ).toMatchObject({ ok: false, code: 'population_already_frozen' })

    // D1 error fails closed and redacts accountId from Sentry.
    const spy = failQueries(d1, /continuity_rollout_state/)
    expect(await canStartMigration(env, a1)).toEqual({
      allowed: false,
      reason: 'guard_error',
    })
    spy.mockRestore()
    const events = await recorder.events()
    expect(events).toHaveLength(1)
    expect(JSON.stringify(events[0])).not.toContain(a1)
    expect(JSON.stringify(events[0])).toContain(
      'database query failed: continuity/canStartMigration'
    )
  })

  it('prevents pre-activation pause deadlock by allowing guarded reset back to disabled', async () => {
    const db = continuityDb(d1)
    await freezeMigrationPopulation(db, {
      eligibleWithDataPopulation: 100,
      confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
      now: BASE_TIME,
    })

    // Manual pause before any cohort is activated.
    expect(
      await pauseRollout(db, {
        expectedStateVersion: 1,
        reason: 'pre_launch_hold',
        now: BASE_TIME + 10,
      })
    ).toMatchObject({ ok: true, rollout: { status: 'paused', stateVersion: 2 } })

    // Guarded resume resets cleanly to `disabled` (still default DENY).
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 2,
        expectedPauseIncidentNumber: null,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'hold_cleared',
        now: BASE_TIME + 20,
      })
    ).toEqual({
      ok: true,
      rollout: {
        status: 'disabled',
        stateVersion: 3,
        activeCohortId: null,
        minAppBuild: null,
        stickyIncidentTotal: 0,
      },
    })

    // Incident recorded before any cohort is activated also recovers cleanly
    // after acknowledgement + remediation (no permanent deadlock).
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'accepted_downgrade',
      summaryCode: 'pre_launch_downgrade',
      dedupKey: 'pre-act-inc-1',
      now: BASE_TIME + 30,
    })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'too_early',
        now: BASE_TIME + 40,
      })
    ).toMatchObject({ ok: false, code: 'unacknowledged_incidents' })

    await acknowledgeIncident(db, {
      incidentNumber: 1,
      acknowledgedCode: 'investigated',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 50,
    })
    // Still blocked without remediation.
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'still_missing_remediation',
        now: BASE_TIME + 60,
      })
    ).toMatchObject({ ok: false, code: 'remediation_required' })

    await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'fixed_v1_reject',
      fixedAppBuild: '1.51.0+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 70,
    })

    expect(
      await resumeRollout(db, {
        expectedStateVersion: 5,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'pre_activation_cleared',
        now: BASE_TIME + 80,
      })
    ).toEqual({
      ok: true,
      rollout: {
        status: 'disabled',
        stateVersion: 6,
        activeCohortId: null,
        minAppBuild: '1.51.0+1',
        stickyIncidentTotal: 1,
      },
    })
  })

  it('chunks >100 member batches under D1 param limits, handles Drizzle error.cause duplicates, and blocks concurrent cap races', async () => {
    const db = continuityDb(d1)
    await createDraftCohort(db, {
      cohortId: 'large-draft',
      plannedMemberCount: 120,
      now: BASE_TIME,
    })
    const batch110 = Array.from({ length: 110 }, (_, i) => ({
      accountId: accountId(1000 + i),
      priorData: true,
      platform: 'ios' as const,
      appBuild: '1.50.0+1',
    }))
    expect(
      await addDraftCohortMembers(db, {
        cohortId: 'large-draft',
        members: batch110,
        now: BASE_TIME + 1,
      })
    ).toEqual({
      ok: true,
      cohortId: 'large-draft',
      addedCount: 110,
      assignedCount: 110,
      plannedMemberCount: 120,
    })

    // Drizzle wraps SQLite UNIQUE constraint error inside `error.cause`.
    expect(
      isUniqueConstraintError(
        Object.assign(new Error('Failed query: insert into ...'), {
          cause: new Error('UNIQUE constraint failed: continuity_assignments.account_id'),
        })
      )
    ).toBe(true)

    // Concurrent cap race: cohort cap = 3, two parallel batches of 2 -> one lands (2), one fails atomically (0 partial writes).
    await createDraftCohort(db, {
      cohortId: 'cap-race',
      plannedMemberCount: 3,
      now: BASE_TIME,
    })
    const [rA, rB] = await Promise.all([
      addDraftCohortMembers(db, {
        cohortId: 'cap-race',
        members: [
          { accountId: accountId(2001), priorData: true, platform: 'ios', appBuild: '1.50.0+1' },
          { accountId: accountId(2002), priorData: true, platform: 'ios', appBuild: '1.50.0+1' },
        ],
        now: BASE_TIME + 10,
      }),
      addDraftCohortMembers(db, {
        cohortId: 'cap-race',
        members: [
          { accountId: accountId(2003), priorData: true, platform: 'ios', appBuild: '1.50.0+1' },
          { accountId: accountId(2004), priorData: true, platform: 'ios', appBuild: '1.50.0+1' },
        ],
        now: BASE_TIME + 10,
      }),
    ])
    const successes = [rA, rB].filter((r) => r.ok)
    const failures = [rA, rB].filter((r) => !r.ok)
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toMatchObject({ code: 'exceeds_planned_members' })

    const stored = d1.db
      .prepare('SELECT COUNT(*) AS c FROM continuity_assignments WHERE cohort_id = ?')
      .get('cap-race') as { c: number }
    expect(stored.c).toBe(2)
  })
})

describe('true atomic batches & rollback guarantees', () => {
  it('rolls back stageMigrationStart completely if the assignment update fails mid-batch', async () => {
    const a1 = accountId(20)
    await setupPopulationAndActiveCohort('atomic-1', 5, [
      {
        accountId: a1,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.45.0+1',
      },
    ])

    const spy = failQueries(
      d1,
      /^update "continuity_assignments" set .*"current_attempt_id"/
    )
    const res = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: a1,
      idempotencyKey: 'atomic-rollback-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      now: BASE_TIME + 100,
    })
    spy.mockRestore()
    expect(res).toEqual({ ok: false, code: 'guard_error' })

    const attempts = d1.db
      .prepare('SELECT COUNT(*) AS c FROM continuity_attempts')
      .get() as { c: number }
    const assignment = d1.db
      .prepare(
        'SELECT outcome, attempt_count, current_attempt_id FROM continuity_assignments WHERE account_id = ?'
      )
      .get(a1) as Record<string, unknown>
    expect(attempts.c).toBe(0)
    expect(assignment).toEqual({
      outcome: 'not_started',
      attempt_count: 0,
      current_attempt_id: null,
    })
  })

  it('rolls back incident auto-pause completely if owner-alert insert fails mid-batch', async () => {
    const a1 = accountId(21)
    await setupPopulationAndActiveCohort('atomic-2', 5, [
      {
        accountId: a1,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.45.0+1',
      },
    ])
    const started = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: a1,
      idempotencyKey: 'atomic-inc-start',
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      now: BASE_TIME + 100,
    })
    expect(started.ok).toBe(true)
    if (!started.ok) return

    const spy = failQueries(d1, /^insert into "continuity_owner_alerts"/)
    const res = await observeReadRevisions(env, {
      migrationVersion: V2,
      accountId: a1,
      attemptId: started.attemptId,
      dedupKey: 'rev-loss-rollback',
      observedKeyEpoch: 2,
      expectedRevisionCount: 5,
      observedRevisionCount: 2,
      expectedRevisionSetMatched: false,
      generationMatched: true,
      checksumMatched: true,
      inventoryComplete: true,
      now: BASE_TIME + 200,
      alertSink: (alert) => {
        alerts.push(alert)
      },
    })
    spy.mockRestore()
    expect(res).toEqual({ ok: false, code: 'guard_error' })

    const state = d1.db
      .prepare(
        'SELECT status, state_version, sticky_incident_total FROM continuity_rollout_state WHERE id = 1'
      )
      .get() as Record<string, unknown>
    const incCount = d1.db
      .prepare('SELECT COUNT(*) AS c FROM continuity_incidents')
      .get() as { c: number }
    expect(state).toEqual({
      status: 'active',
      state_version: 2,
      sticky_incident_total: 0,
    })
    expect(incCount.c).toBe(0)
    expect(alerts).toHaveLength(0)
  })
})

describe('authentic deviceMode, clean recovery proof, strict evidence, ordered probes, and concurrency races', () => {
  it('distinguishes returning_device on first attempt from clean_device_restore on retry and blocks missing clean recovery proof', async () => {
    const returningAcct = accountId(31)
    const cleanRetryAcct = accountId(32)
    await setupPopulationAndActiveCohort(
      'mode-1',
      5,
      [
        {
          accountId: returningAcct,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.50.0+1',
        },
        {
          accountId: cleanRetryAcct,
          priorData: true,
          isCanary: true,
          platform: 'android',
          appBuild: '1.50.0+1',
        },
      ],
      { eligibleWithDataPopulation: 10 }
    )

    // 1. Returning device succeeding on attempt #1 with ZERO retries MUST stay `returning_device` (never promoted to clean!).
    const sRet = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: returningAcct,
      idempotencyKey: 'ret-first-pass',
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      now: BASE_TIME + 100,
    })
    if (!sRet.ok) throw new Error('expected ok')
    await completeAllVerifications(returningAcct, sRet, {
      priorData: true,
      now: BASE_TIME + 200,
      tag: 'ret1',
    })

    // 2. Clean device restore: attempt #1 missing clean recovery proof MUST NOT verify and times out.
    const sClean1 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      idempotencyKey: 'clean-attempt-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 2,
      attemptTimeoutMs: 5_000,
      now: BASE_TIME + 100,
    })
    if (!sClean1.ok) throw new Error('expected ok')

    // Pass everything EXCEPT observeCleanDeviceRecovery -> MUST stay unverified!
    await observeFreshV2Login(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      attemptId: sClean1.attemptId,
      dedupKey: 'c1-login',
      outcome: 'passed',
      observedProtocolVersion: 2,
      observedKeyEpoch: 2,
      freshSignIn: true,
      now: BASE_TIME + 110,
    })
    await observeReadRevisions(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      attemptId: sClean1.attemptId,
      dedupKey: 'c1-rev',
      observedKeyEpoch: 2,
      expectedRevisionCount: 5,
      observedRevisionCount: 5,
      expectedRevisionSetMatched: true,
      generationMatched: true,
      checksumMatched: true,
      inventoryComplete: true,
      now: BASE_TIME + 120,
    })
    await observeIsolatedProbe(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      attemptId: sClean1.attemptId,
      probeObjectToken: sClean1.probeObjectToken,
      dedupKey: 'c1-pw',
      observedKeyEpoch: 2,
      phase: 'write',
      outcome: 'passed',
      objectGeneration: 1,
      now: BASE_TIME + 130,
    })
    await observeIsolatedProbe(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      attemptId: sClean1.attemptId,
      probeObjectToken: sClean1.probeObjectToken,
      dedupKey: 'c1-pr',
      observedKeyEpoch: 2,
      phase: 'read',
      outcome: 'passed',
      objectGeneration: 1,
      checksumMatched: true,
      now: BASE_TIME + 135,
    })
    await observeIsolatedProbe(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      attemptId: sClean1.attemptId,
      probeObjectToken: sClean1.probeObjectToken,
      dedupKey: 'c1-pd',
      observedKeyEpoch: 2,
      phase: 'delete',
      outcome: 'passed',
      cleanupConfirmed: true,
      now: BASE_TIME + 140,
    })
    await observeMembershipCheck(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      attemptId: sClean1.attemptId,
      dedupKey: 'c1-mem',
      observedKeyEpoch: 2,
      expectedMembershipCount: 1,
      observedMembershipCount: 1,
      expectedMemberSetMatched: true,
      generationMatched: true,
      permissionSetMatched: true,
      coverageComplete: true,
      now: BASE_TIME + 145,
    })
    const blockedNoProof = await recordClientVerificationResult(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      attemptId: sClean1.attemptId,
      challenge: sClean1.challenge,
      dedupKey: 'c1-client',
      observedKeyEpoch: 2,
      outcome: 'passed',
      now: BASE_TIME + 150,
    })
    expect(blockedNoProof).toMatchObject({
      ok: true,
      verified: false,
      attemptStatus: 'verifying',
      assignmentOutcome: 'in_progress',
    })

    // Cached keys present (`noCachedKeysConfirmed: false`) fails closed!
    expect(
      await observeCleanDeviceRecovery(env, {
        migrationVersion: V2,
        accountId: cleanRetryAcct,
        attemptId: sClean1.attemptId,
        challenge: sClean1.challenge,
        dedupKey: 'c1-bad-proof',
        observedKeyEpoch: 2,
        noCachedKeysConfirmed: false,
        recoveryProofVerified: true,
        freshV2SignInVerified: true,
        recoveryMethod: 'recovery_key',
        now: BASE_TIME + 160,
      })
    ).toEqual({ ok: false, code: 'incomplete_evidence' })

    // Retry attempt #2 on clean device succeeds with authentic recovery proof.
    const sClean2 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: cleanRetryAcct,
      idempotencyKey: 'clean-attempt-2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 2,
      now: BASE_TIME + 10_000,
    })
    if (!sClean2.ok) throw new Error('expected ok')
    expect(sClean2.attemptNumber).toBe(2)

    await completeAllVerifications(cleanRetryAcct, sClean2, {
      priorData: true,
      now: BASE_TIME + 10_100,
      tag: 'c2',
    })

    // Check dashboard: returning first pass vs clean retry tracked accurately and separately!
    const dash = await getContinuityDashboard(env, { now: BASE_TIME + 12_000 })
    expect(dash.totals).toMatchObject({
      eligibleWithDataPopulation: 10,
      assignedTotal: 2,
      verifiedTotal: 2,
      verifiedWithData: 2,
      // Migration-wide coverage = verifiedWithData / eligibleWithDataPopulation = 2/10 = 0.2!
      coverageRate: 0.2,
      // Separate group rate = verifiedWithData / assignedWithData = 2/2 = 1!
      verifiedWithDataRate: 1,
      cleanDeviceRestoreVerifiedCount: 1,
      returningDeviceVerifiedCount: 1,
      firstPassVerifiedCount: 1,
      retriedVerifiedCount: 1,
    })
  })

  it('rejects count-only false positives, requires revision reconciliation on growth, and enforces strict same-object probe order + cleanup', async () => {
    const a1 = accountId(40)
    const a2 = accountId(41)
    await setupPopulationAndActiveCohort('strict-1', 5, [
      {
        accountId: a1,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.50.0+1',
      },
      {
        accountId: a2,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.50.0+1',
      },
    ])

    const s1 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: a1,
      idempotencyKey: 'strict-s1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 3,
      now: BASE_TIME + 100,
    })
    if (!s1.ok) throw new Error('expected ok')

    // Revision growth (observed > expected) requires reconciliation rather than immediate pass.
    expect(
      await observeReadRevisions(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        dedupKey: 'rev-growth',
        observedKeyEpoch: 3,
        expectedRevisionCount: 5,
        observedRevisionCount: 6,
        expectedRevisionSetMatched: true,
        generationMatched: true,
        checksumMatched: true,
        inventoryComplete: true,
        now: BASE_TIME + 110,
      })
    ).toEqual({ ok: false, code: 'reconciliation_required' })

    // Legitimate revision identity change with reconciliationRequired fails closed.
    expect(
      await observeReadRevisions(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        dedupKey: 'rev-reconcile',
        observedKeyEpoch: 3,
        expectedRevisionCount: 5,
        observedRevisionCount: 5,
        expectedRevisionSetMatched: false,
        generationMatched: true,
        checksumMatched: true,
        inventoryComplete: true,
        reconciliationRequired: true,
        now: BASE_TIME + 115,
      })
    ).toEqual({ ok: false, code: 'reconciliation_required' })

    // Incomplete inventory fails closed.
    expect(
      await observeReadRevisions(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        dedupKey: 'rev-incomp',
        observedKeyEpoch: 3,
        expectedRevisionCount: 5,
        observedRevisionCount: 5,
        expectedRevisionSetMatched: true,
        generationMatched: true,
        checksumMatched: true,
        inventoryComplete: false,
        now: BASE_TIME + 120,
      })
    ).toEqual({ ok: false, code: 'incomplete_evidence' })

    // Ordered probe: read before write rejected; wrong token rejected; delete without cleanupConfirmed rejected.
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        probeObjectToken: s1.probeObjectToken,
        dedupKey: 'p-read-early',
        observedKeyEpoch: 3,
        phase: 'read',
        outcome: 'passed',
        objectGeneration: 1,
        checksumMatched: true,
        now: BASE_TIME + 130,
      })
    ).toEqual({ ok: false, code: 'probe_out_of_order' })

    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        probeObjectToken: 'wrong-probe-token-0123456789',
        dedupKey: 'p-wrong-obj',
        observedKeyEpoch: 3,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 1,
        now: BASE_TIME + 135,
      })
    ).toEqual({ ok: false, code: 'probe_object_mismatch' })

    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        probeObjectToken: s1.probeObjectToken,
        dedupKey: 'p-write-ok',
        observedKeyEpoch: 3,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 4,
        now: BASE_TIME + 140,
      })
    ).toMatchObject({ ok: true })

    // Delete before read rejected.
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        probeObjectToken: s1.probeObjectToken,
        dedupKey: 'p-del-early',
        observedKeyEpoch: 3,
        phase: 'delete',
        outcome: 'passed',
        cleanupConfirmed: true,
        now: BASE_TIME + 145,
      })
    ).toEqual({ ok: false, code: 'probe_out_of_order' })

    // Read with checksumMatched omitted (undefined) fails closed with checksum_mismatch incident!
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: a1,
        attemptId: s1.attemptId,
        probeObjectToken: s1.probeObjectToken,
        dedupKey: 'p-read-no-cs',
        observedKeyEpoch: 3,
        phase: 'read',
        outcome: 'passed',
        objectGeneration: 4,
        now: BASE_TIME + 150,
      })
    ).toMatchObject({
      ok: true,
      incidentTriggered: true,
      rolloutPaused: true,
    })

    // Equal membership counts with expectedMemberSetMatched: false triggers data_loss incident!
    const s2 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: a2,
      idempotencyKey: 'strict-s2',
      deviceMode: 'returning_device',
      targetKeyEpoch: 3,
      now: BASE_TIME + 160,
    })
    // Blocked because rollout just auto-paused on s1!
    expect(s2).toEqual({ ok: false, code: 'rollout_paused' })
  })

  it('catches parallel failed-login lockout race, protects verified assignments from concurrent failures, and rejects stale/paused idempotent start', async () => {
    const aLockout = accountId(50)
    const aVerified = accountId(51)
    await setupPopulationAndActiveCohort('race-1', 5, [
      {
        accountId: aLockout,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.50.0+1',
      },
      {
        accountId: aVerified,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.50.0+1',
      },
    ])

    const sVer = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aVerified,
      idempotencyKey: 'race-ver-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      now: BASE_TIME + 100,
    })
    if (!sVer.ok) throw new Error('expected ok')
    await completeAllVerifications(aVerified, sVer, {
      priorData: true,
      now: BASE_TIME + 120,
      tag: 'racever',
    })

    // Late/concurrent client failure cannot overwrite already verified assignment.
    expect(
      await recordClientVerificationResult(env, {
        migrationVersion: V2,
        accountId: aVerified,
        attemptId: sVer.attemptId,
        challenge: sVer.challenge,
        dedupKey: 'late-fail-after-verify',
        observedKeyEpoch: 2,
        outcome: 'failed',
        now: BASE_TIME + 200,
      })
    ).toEqual({ ok: false, code: 'attempt_terminal' })
    const verRow = d1.db
      .prepare('SELECT outcome FROM continuity_assignments WHERE account_id = ?')
      .get(aVerified) as { outcome: string }
    expect(verRow.outcome).toBe('verified')

    // 5 parallel failed logins with distinct dedupKeys MUST trigger exactly one lockout incident + auto-pause!
    const sLock = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aLockout,
      idempotencyKey: 'race-lock-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      now: BASE_TIME + 300,
    })
    if (!sLock.ok) throw new Error('expected ok')

    const lockResults = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        observeFreshV2Login(env, {
          migrationVersion: V2,
          accountId: aLockout,
          attemptId: sLock.attemptId,
          dedupKey: `par-fail-${i}`,
          outcome: 'failed',
          observedProtocolVersion: 2,
          observedKeyEpoch: 2,
          freshSignIn: true,
          now: BASE_TIME + 310 + i,
          alertSink: (a) => {
            alerts.push(a)
          },
        })
      )
    )
    expect(lockResults.some((r) => r.ok && r.incidentTriggered)).toBe(true)
    expect(alerts).toHaveLength(1)
    expect(alerts[0].incidentClass).toBe('lockout')

    // Retrying stageMigrationStart with same idempotencyKey AFTER pause fails closed (`rollout_paused`), NOT `ok: true`!
    expect(
      await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: aLockout,
        idempotencyKey: 'race-lock-1',
        deviceMode: 'returning_device',
        targetKeyEpoch: 2,
        now: BASE_TIME + 400,
      })
    ).toEqual({ ok: false, code: 'rollout_paused' })
  })
})

describe('denied early resume, durable post-incident gates, minAppBuild floor, and durable alert retry state', () => {
  it('denies early resume until remediation, affected account+group reverification, and fresh post-remediation clean-device canary all pass', async () => {
    const db = continuityDb(d1)
    const affectedAcct = accountId(60)
    const canaryAcct = accountId(61)
    const unstartedAcct = accountId(62)

    await setupPopulationAndActiveCohort(
      'post-inc-1',
      10,
      [
        {
          accountId: affectedAcct,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.50.0+1',
        },
        {
          accountId: canaryAcct,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.50.0+1',
        },
        {
          accountId: unstartedAcct,
          priorData: false,
          isCanary: true,
          platform: 'android',
          appBuild: '1.50.0+1',
        },
      ],
      { eligibleWithDataPopulation: 50 }
    )

    // Pre-incident clean canary verifies BEFORE the incident (stale canary must NOT satisfy post-remediation gate!).
    const sPreCanary = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: canaryAcct,
      idempotencyKey: 'pre-canary-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 2,
      now: BASE_TIME + 100,
    })
    if (!sPreCanary.ok) throw new Error('expected ok')
    await completeAllVerifications(canaryAcct, sPreCanary, {
      priorData: true,
      now: BASE_TIME + 150,
      tag: 'precan',
    })

    // Affected account triggers confirmed data_loss incident -> atomic pause!
    const sAff = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: affectedAcct,
      idempotencyKey: 'aff-start-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      now: BASE_TIME + 200,
    })
    if (!sAff.ok) throw new Error('expected ok')

    // Simulate failing alert sink on first delivery attempt so alert enters `retry_scheduled`.
    let sinkCalls = 0
    const incRes = await observeReadRevisions(env, {
      migrationVersion: V2,
      accountId: affectedAcct,
      attemptId: sAff.attemptId,
      dedupKey: 'aff-loss',
      observedKeyEpoch: 2,
      expectedRevisionCount: 10,
      observedRevisionCount: 8,
      expectedRevisionSetMatched: false,
      generationMatched: true,
      checksumMatched: true,
      inventoryComplete: true,
      now: BASE_TIME + 300,
      alertSink: () => {
        sinkCalls++
        throw new Error('webhook_503')
      },
    })
    expect(incRes).toMatchObject({
      ok: true,
      incidentTriggered: true,
      incidentNumber: 1,
      rolloutPaused: true,
    })
    expect(sinkCalls).toBe(1)

    // Verify durable retry state on owner alert: retry_scheduled -> retry succeeds later!
    const dashAfterInc = await getContinuityDashboard(env, {
      now: BASE_TIME + 305,
    })
    expect(dashAfterInc.rollout.pendingOwnerAlertCount).toBe(1)
    expect(dashAfterInc.alerts[0]).toMatchObject({
      deliveryStatus: 'retry_scheduled',
      attemptCount: 1,
      lastErrorCode: 'sink_delivery_failed',
    })
    expect(
      await retryPendingOwnerAlerts(env, {
        now: BASE_TIME + 300 + 35_000,
        alertSink: (a) => {
          alerts.push(a)
        },
      })
    ).toEqual({
      ok: true,
      processed: 1,
      delivered: 1,
      retryScheduled: 0,
      failed: 0,
      pending: 0,
    })
    expect(alerts).toHaveLength(1)

    // Gate 1: Denied early resume while unacknowledged.
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 3,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'early_attempt',
        now: BASE_TIME + 400,
      })
    ).toMatchObject({ ok: false, code: 'unacknowledged_incidents' })

    // Acknowledge incident -> STILL DENIED (no remediation yet!).
    await acknowledgeIncident(db, {
      incidentNumber: 1,
      acknowledgedCode: 'root_cause_found',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 410,
    })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 3,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'ack_only_must_fail',
        now: BASE_TIME + 420,
      })
    ).toMatchObject({ ok: false, code: 'remediation_required' })

    // Record remediation with fixedAppBuild '1.50.1+2' -> STILL DENIED (affected account not reverified & no fresh canary!).
    const rem = await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'patch_revision_sync',
      fixedAppBuild: '1.50.1+2',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 500,
    })
    expect(rem).toMatchObject({
      ok: true,
      remediation: { minAppBuild: '1.50.1+2', stateVersion: 4 },
    })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'remediation_only_must_fail',
        now: BASE_TIME + 510,
      })
    ).toMatchObject({ ok: false, code: 'affected_accounts_not_reverified' })

    // Affected account reverifies during pause on fixed build -> STILL DENIED (stale pre-incident canary does NOT count!).
    const recAff = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: affectedAcct,
      idempotencyKey: 'aff-recovery-fixed',
      deviceMode: 'returning_device',
      targetKeyEpoch: 2,
      appBuild: '1.50.1+2',
      now: BASE_TIME + 600,
    })
    if (!recAff.ok) throw new Error('expected recovery ok')
    await completeAllVerifications(affectedAcct, recAff, {
      priorData: true,
      now: BASE_TIME + 610,
      tag: 'affrec',
    })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'no_fresh_canary_must_fail',
        now: BASE_TIME + 700,
      })
    ).toMatchObject({ ok: false, code: 'clean_device_canary_rerun_required' })

    // Unstarted non-canary account STILL blocked during pause.
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: unstartedAcct,
        idempotencyKey: 'unstarted-sneak',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 2,
        appBuild: '1.50.1+2',
        now: BASE_TIME + 710,
      })
    ).toEqual({ ok: false, code: 'not_previously_started' })

    // Fresh post-remediation clean-device canary rerun on fixed build succeeds during pause!
    const freshCanary = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: canaryAcct,
      idempotencyKey: 'post-rem-canary',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 2,
      appBuild: '1.50.1+2',
      now: BASE_TIME + 800,
    })
    if (!freshCanary.ok) throw new Error(`expected canary rerun ok: ${freshCanary.code}`)
    await completeAllVerifications(canaryAcct, freshCanary, {
      priorData: true,
      now: BASE_TIME + 810,
      tag: 'postcan',
    })

    // Now guarded resume SUCCEEDS and keeps stickyIncidentTotal === 1!
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'post_fix_gates_verified',
        now: BASE_TIME + 900,
      })
    ).toEqual({
      ok: true,
      rollout: {
        status: 'active',
        stateVersion: 5,
        activeCohortId: 'post-inc-1',
        minAppBuild: '1.50.1+2',
        stickyIncidentTotal: 1,
      },
    })

    // Unstarted account on old build '1.50.0+1' is DENIED by minAppBuild floor; fixed build '1.50.1+2' is ALLOWED!
    expect(await canStartMigration(env, unstartedAcct)).toEqual({
      allowed: false,
      reason: 'build_below_minimum',
    })
    expect(
      await canStartMigration(env, unstartedAcct, { appBuild: '1.50.1+2' })
    ).toMatchObject({ allowed: true, appBuild: '1.50.1+2' })
  })
})

describe('expansion clean-device canary gate, enrolled-only breakdowns, and zero-PII dashboard', () => {
  it('blocks expansion without an actual clean_device_restore canary and excludes unenrolled cohorts from byBuild/byPlatform', async () => {
    const db = continuityDb(d1)
    const aRet = accountId(70)
    const aClean = accountId(71)
    const aNoData = accountId(72)
    const aStage2 = accountId(73)

    await setupPopulationAndActiveCohort(
      'stage-1',
      5,
      [
        {
          accountId: aRet,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.52.0+1',
        },
        {
          accountId: aNoData,
          priorData: false,
          isCanary: true,
          platform: 'web',
          appBuild: '1.52.0+1',
        },
      ],
      { eligibleWithDataPopulation: 20, eligibleNoDataPopulation: 5 }
    )

    // Prepare frozen stage-2 on a distinct platform/build ('android', '1.52.0+9').
    await createDraftCohort(db, {
      cohortId: 'stage-2',
      plannedMemberCount: 5,
      now: BASE_TIME + 10,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'stage-2',
      members: [
        {
          accountId: aStage2,
          priorData: true,
          platform: 'android',
          appBuild: '1.52.0+9',
        },
      ],
      now: BASE_TIME + 11,
    })
    await freezeCohort(db, { cohortId: 'stage-2', now: BASE_TIME + 12 })

    // Verify both stage-1 accounts (returning_device + no-data only -> NO clean-device with-data canary!).
    for (const [acct, priorData, key] of [
      [aRet, true, 's1-ret'],
      [aNoData, false, 's1-nodata'],
    ] as const) {
      const s = await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: acct,
        idempotencyKey: key,
        deviceMode: 'returning_device',
        targetKeyEpoch: 2,
        now: BASE_TIME + 100,
      })
      if (!s.ok) throw new Error('expected ok')
      await completeAllVerifications(acct, s, {
        priorData,
        now: BASE_TIME + 150,
        tag: key,
      })
    }

    // Dashboard breakdowns MUST NOT include unenrolled frozen stage-2's android/1.52.0+9!
    const dash = await getContinuityDashboard(env, { now: BASE_TIME + 200 })
    expect(dash.byPlatform.map((p) => p.platform)).toEqual(['ios', 'web'])
    expect(dash.byBuild.map((b) => b.appBuild)).toEqual(['1.52.0+1'])
    expect(dash.totals).toMatchObject({
      eligibleWithDataPopulation: 20,
      eligibleNoDataPopulation: 5,
      assignedTotal: 2,
      assignedWithData: 1,
      assignedNoData: 1,
      verifiedWithData: 1,
      verifiedNoData: 1,
      coverageRate: 1 / 20, // verifiedWithData / eligibleWithDataPopulation
      verifiedWithDataRate: 1, // verifiedWithData / assignedWithData
      verifiedNoDataRate: 1, // verifiedNoData / assignedNoData
    })
    // Cohort slices do NOT repeat/sum coverage denominator.
    expect(dash.byCohort[0].metrics.coverageRate).toBeNull()
    expect(dash.byCohort[0].metrics.verifiedWithDataRate).toBe(1)

    // Expansion to stage-2 is BLOCKED because no actual clean_device_restore with-data canary verified!
    expect(dash.rollout.expansionGate).toMatchObject({
      canExpand: false,
      blockedReasons: ['clean_device_canary_required'],
      blockingCounts: { cleanDeviceCanaryVerifiedWithData: 0 },
    })
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'stage-2',
        expectedStateVersion: 2,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 210,
      })
    ).toMatchObject({ ok: false, code: 'expansion_blocked' })

    // Now test a clean stage-1 WITH a verified clean_device_restore with-data canary -> expansion SUCCEEDS!
    d1 = makeMemoryD1()
    env = { ACCOUNTS_DB: d1 }
    const db2 = continuityDb(d1)
    await setupPopulationAndActiveCohort(
      'canary-pass-1',
      5,
      [
        {
          accountId: aClean,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.52.0+1',
        },
      ],
      { eligibleWithDataPopulation: 20 }
    )
    await createDraftCohort(db2, {
      cohortId: 'canary-pass-2',
      plannedMemberCount: 5,
      now: BASE_TIME + 10,
    })
    await addDraftCohortMembers(db2, {
      cohortId: 'canary-pass-2',
      members: [
        {
          accountId: aStage2,
          priorData: true,
          platform: 'android',
          appBuild: '1.52.0+1',
        },
      ],
      now: BASE_TIME + 11,
    })
    await freezeCohort(db2, { cohortId: 'canary-pass-2', now: BASE_TIME + 12 })

    const sCan = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aClean,
      idempotencyKey: 'can-ok-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 2,
      now: BASE_TIME + 100,
    })
    if (!sCan.ok) throw new Error('expected ok')
    await completeAllVerifications(aClean, sCan, {
      priorData: true,
      now: BASE_TIME + 150,
      tag: 'canok',
    })

    expect(
      await expandRolloutToCohort(db2, {
        cohortId: 'canary-pass-2',
        expectedStateVersion: 2,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 200,
      })
    ).toMatchObject({
      ok: true,
      rollout: {
        status: 'active',
        activeCohortId: 'canary-pass-2',
        stageOrder: 2,
      },
    })

    // Zero PII/tokens in dashboard JSON.
    const finalDash = await getContinuityDashboard(env, { now: BASE_TIME + 210 })
    const raw = JSON.stringify(finalDash)
    for (const secret of [
      aClean,
      aStage2,
      sCan.attemptId,
      sCan.challenge,
      sCan.probeObjectToken,
    ]) {
      expect(raw).not.toContain(secret)
    }

    // Sweep timeouts sanity check.
    expect(await sweepTimedOutAttempts(env, { now: BASE_TIME + 220 })).toEqual({
      ok: true,
      timedOutAttempts: 0,
      stalledAssignments: 0,
    })
  })
})

describe('round-3 & independent review hardening regressions', () => {
  it('restricts stage 1 to controlled canary cohorts, supports returning-first canary clean recheck, and completes mixed stage 2 with keyEpoch=0', async () => {
    const db = continuityDb(d1)
    const canaryData = accountId(301)
    const canaryNoData = accountId(302)
    const nonCanary = accountId(303)
    const stage2Data = accountId(304)
    const stage2NoData = accountId(305)

    await freezeMigrationPopulation(db, {
      eligibleWithDataPopulation: 10,
      eligibleNoDataPopulation: 4,
      confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
      now: BASE_TIME,
    })

    // Reject stage 0 cohort with a non-canary no-data member.
    await createDraftCohort(db, {
      cohortId: 'bad-first-mixed',
      plannedMemberCount: 5,
      now: BASE_TIME + 1,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'bad-first-mixed',
      members: [
        {
          accountId: accountId(390),
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.53.0+1',
        },
        {
          accountId: nonCanary,
          priorData: false,
          isCanary: false,
          platform: 'web',
          appBuild: '1.53.0+1',
        },
      ],
      now: BASE_TIME + 2,
    })
    await freezeCohort(db, { cohortId: 'bad-first-mixed', now: BASE_TIME + 3 })
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'bad-first-mixed',
        expectedStateVersion: 1,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 4,
      })
    ).toMatchObject({ ok: false, code: 'first_cohort_must_be_canary' })

    // Reject stage 0 cohort with zero prior-data canaries.
    await createDraftCohort(db, {
      cohortId: 'bad-first-nodata',
      plannedMemberCount: 5,
      now: BASE_TIME + 5,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'bad-first-nodata',
      members: [
        {
          accountId: accountId(391),
          priorData: false,
          isCanary: true,
          platform: 'web',
          appBuild: '1.53.0+1',
        },
      ],
      now: BASE_TIME + 6,
    })
    await freezeCohort(db, { cohortId: 'bad-first-nodata', now: BASE_TIME + 7 })
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'bad-first-nodata',
        expectedStateVersion: 1,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 8,
      })
    ).toMatchObject({ ok: false, code: 'first_cohort_must_be_canary' })

    // Controlled canary first cohort (all members isCanary: true, >= 1 priorData) succeeds!
    await createDraftCohort(db, {
      cohortId: 'controlled-canary-1',
      plannedMemberCount: 5,
      now: BASE_TIME + 10,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'controlled-canary-1',
      members: [
        {
          accountId: canaryData,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.53.0+1',
        },
        {
          accountId: canaryNoData,
          priorData: false,
          isCanary: true,
          platform: 'web',
          appBuild: '1.53.0+1',
        },
      ],
      now: BASE_TIME + 11,
    })
    await freezeCohort(db, { cohortId: 'controlled-canary-1', now: BASE_TIME + 12 })
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'controlled-canary-1',
        expectedStateVersion: 1,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 13,
      })
    ).toMatchObject({
      ok: true,
      rollout: { status: 'active', activeCohortId: 'controlled-canary-1', stageOrder: 1 },
    })

    // Stage 2 mixed non-canary cohort (with-data + no-data).
    await createDraftCohort(db, {
      cohortId: 'mixed-stage-2',
      plannedMemberCount: 5,
      now: BASE_TIME + 15,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'mixed-stage-2',
      members: [
        {
          accountId: stage2Data,
          priorData: true,
          isCanary: false,
          platform: 'android',
          appBuild: '1.53.0+1',
        },
        {
          accountId: stage2NoData,
          priorData: false,
          isCanary: false,
          platform: 'web',
          appBuild: '1.53.0+1',
        },
      ],
      now: BASE_TIME + 16,
    })
    await freezeCohort(db, { cohortId: 'mixed-stage-2', now: BASE_TIME + 17 })

    // Designated prior-data canary verifies FIRST on returning_device with keyEpoch = 0 (allowed!).
    expect(
      await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: canaryData,
        idempotencyKey: 'bad-neg-epoch',
        deviceMode: 'returning_device',
        targetKeyEpoch: -1,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'invalid_input' })

    const sRetCan = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: canaryData,
      idempotencyKey: 'can-ret-first',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      now: BASE_TIME + 100,
    })
    if (!sRetCan.ok) throw new Error('expected ok')
    // Probe objectGeneration = 0 must be rejected (> 0 required).
    expect(
      await observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: canaryData,
        attemptId: sRetCan.attemptId,
        probeObjectToken: sRetCan.probeObjectToken,
        dedupKey: 'bad-gen-0',
        observedKeyEpoch: 0,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 0,
        now: BASE_TIME + 105,
      })
    ).toEqual({ ok: false, code: 'invalid_input' })
    await completeAllVerifications(canaryData, sRetCan, {
      priorData: true,
      now: BASE_TIME + 110,
      tag: 'canret',
    })

    const sNoData = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: canaryNoData,
      idempotencyKey: 'can-nodata',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      now: BASE_TIME + 120,
    })
    if (!sNoData.ok) throw new Error('expected ok')
    await completeAllVerifications(canaryNoData, sNoData, {
      priorData: false,
      now: BASE_TIME + 130,
      tag: 'cannodata',
    })

    // Expansion STILL blocked because no clean_device_restore canary yet!
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'mixed-stage-2',
        expectedStateVersion: 2,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 200,
      })
    ).toMatchObject({ ok: false, code: 'expansion_blocked' })

    // Returning-first canary rechecks on clean_device_restore (NO already_verified deadlock!)
    // and preserves firstPassVerifiedCount (verifiedAfterRetry stays false!).
    const sCleanRecheck = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: canaryData,
      idempotencyKey: 'can-clean-recheck',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 0,
      now: BASE_TIME + 250,
    })
    if (!sCleanRecheck.ok) throw new Error(`expected clean recheck ok: ${sCleanRecheck.code}`)
    await completeAllVerifications(canaryData, sCleanRecheck, {
      priorData: true,
      now: BASE_TIME + 260,
      tag: 'canclean',
    })

    // Now expansion to mixed stage 2 succeeds!
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'mixed-stage-2',
        expectedStateVersion: 2,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 350,
      })
    ).toMatchObject({
      ok: true,
      rollout: { status: 'active', activeCohortId: 'mixed-stage-2', stageOrder: 2 },
    })

    // Verify mixed stage-2 members (non-canaries) cleanly.
    for (const [acct, priorData, key] of [
      [stage2Data, true, 's2-data'],
      [stage2NoData, false, 's2-nodata'],
    ] as const) {
      const s = await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: acct,
        idempotencyKey: key,
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        now: BASE_TIME + 400,
      })
      if (!s.ok) throw new Error('expected ok')
      await completeAllVerifications(acct, s, {
        priorData,
        now: BASE_TIME + 410,
        tag: key,
      })
    }

    const dash = await getContinuityDashboard(env, { now: BASE_TIME + 500 })
    expect(dash.totals).toMatchObject({
      eligibleWithDataPopulation: 10,
      eligibleNoDataPopulation: 4,
      assignedTotal: 4,
      assignedWithData: 2,
      assignedNoData: 2,
      verifiedWithData: 2,
      verifiedNoData: 2,
      coverageRate: 2 / 10,
      verifiedWithDataRate: 1,
      verifiedNoDataRate: 1,
      firstPassVerifiedCount: 4,
      retriedVerifiedCount: 0,
    })
  })

  it('rejects out-of-group clean restores as canaries, refuses frozen future cohorts during pause, and enforces cumulative population bounds', async () => {
    const db = continuityDb(d1)
    const stage1Canary = accountId(310)
    const stage2NonCanary = accountId(311)
    const futureCanary = accountId(312)
    const overPopAcct = accountId(313)

    // Tight frozen population: 2 with-data, 0 no-data.
    await setupPopulationAndActiveCohort(
      'pop-c1',
      5,
      [
        {
          accountId: stage1Canary,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.54.0+1',
        },
      ],
      { eligibleWithDataPopulation: 2, eligibleNoDataPopulation: 0 }
    )

    const s1 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: stage1Canary,
      idempotencyKey: 'pop-s1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 100,
    })
    if (!s1.ok) throw new Error('expected ok')
    await completeAllVerifications(stage1Canary, s1, {
      priorData: true,
      now: BASE_TIME + 110,
      tag: 'pops1',
    })

    // Stage 2 has 1 non-canary with-data member (cumulative 2 <= 2).
    await createDraftCohort(db, { cohortId: 'pop-c2', plannedMemberCount: 5, now: BASE_TIME + 120 })
    await addDraftCohortMembers(db, {
      cohortId: 'pop-c2',
      members: [
        {
          accountId: stage2NonCanary,
          priorData: true,
          isCanary: false,
          platform: 'android',
          appBuild: '1.54.0+1',
        },
      ],
      now: BASE_TIME + 121,
    })
    await freezeCohort(db, { cohortId: 'pop-c2', now: BASE_TIME + 122 })

    // Stage 3 (unenrolled frozen future cohort) has an explicit isCanary member + would exceed cumulative pop (3 > 2).
    await createDraftCohort(db, { cohortId: 'pop-c3-future', plannedMemberCount: 5, now: BASE_TIME + 123 })
    await addDraftCohortMembers(db, {
      cohortId: 'pop-c3-future',
      members: [
        {
          accountId: futureCanary,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.54.0+1',
        },
        {
          accountId: overPopAcct,
          priorData: true,
          isCanary: false,
          platform: 'ios',
          appBuild: '1.54.0+1',
        },
      ],
      now: BASE_TIME + 124,
    })
    await freezeCohort(db, { cohortId: 'pop-c3-future', now: BASE_TIME + 125 })

    // Expanding directly to pop-c3-future fails cumulative population bound (1 + 2 = 3 > 2).
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'pop-c3-future',
        expectedStateVersion: 2,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 130,
      })
    ).toMatchObject({ ok: false, code: 'exceeds_frozen_population' })

    // Expand to pop-c2 (cumulative 2 <= 2) succeeds.
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'pop-c2',
        expectedStateVersion: 2,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 140,
      })
    ).toMatchObject({ ok: true, rollout: { activeCohortId: 'pop-c2', stateVersion: 3 } })

    // Stage 2 non-canary triggers incident -> pause!
    const s2 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: stage2NonCanary,
      idempotencyKey: 'pop-s2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 150,
    })
    if (!s2.ok) throw new Error('expected ok')
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'stage2_mismatch',
      dedupKey: 'pop-inc-1',
      accountId: stage2NonCanary,
      attemptId: s2.attemptId,
      now: BASE_TIME + 160,
    })

    // Acknowledge + remediate.
    await acknowledgeIncident(db, {
      incidentNumber: 1,
      acknowledgedCode: 'fixed',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 170,
    })
    await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'patch_v1',
      fixedAppBuild: '1.54.1+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 180,
    })

    // 1. Unstarted canary in frozen FUTURE cohort is strictly REFUSED during pause (`cohort_not_enrolled`)!
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: futureCanary,
        idempotencyKey: 'future-sneak',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        appBuild: '1.54.1+1',
        now: BASE_TIME + 200,
      })
    ).toEqual({ ok: false, code: 'cohort_not_enrolled' })

    // 2. Non-canary affected account reverifies via clean_device_restore on fixed build:
    //    MUST NOT satisfy freshCleanDeviceCanaryVerified because isCanary === false!
    const recNonCan = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: stage2NonCanary,
      idempotencyKey: 'noncan-clean-rec',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.54.1+1',
      now: BASE_TIME + 210,
    })
    if (!recNonCan.ok) throw new Error('expected recovery ok')
    expect(recNonCan.assignmentAppBuild).toBe('1.54.0+1')
    expect(recNonCan.appBuild).toBe('1.54.1+1')
    await completeAllVerifications(stage2NonCanary, recNonCan, {
      priorData: true,
      now: BASE_TIME + 220,
      tag: 'noncanrec',
    })

    // Resume MUST still fail with clean_device_canary_rerun_required!
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 5,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'non_canary_must_not_count',
        now: BASE_TIME + 230,
      })
    ).toMatchObject({ ok: false, code: 'clean_device_canary_rerun_required' })

    // Check byBuild distinguishes upgraded verified build ('1.54.1+1') from frozen assignment build ('1.54.0+1')!
    const dash = await getContinuityDashboard(env, { now: BASE_TIME + 240 })
    const fixedSlice = dash.byBuild.find((b) => b.appBuild === '1.54.1+1')
    const oldSlice = dash.byBuild.find((b) => b.appBuild === '1.54.0+1')
    expect(fixedSlice?.metrics.verifiedTotal).toBe(1)
    expect(oldSlice?.metrics.stickyIncidentTotal).toBe(1)
  })

  it('prevents anchor-row overlap partial writes, enforces monotonic concurrent recordRemediation, rejects invalid builds, and deduplicates concurrent alert retries', async () => {
    const db = continuityDb(d1)

    // 1. Overlapping addDraftCohortMembers on cap=2 cohort: [A, B] vs [A, C] -> ZERO partial writes (never 3/2)!
    await createDraftCohort(db, {
      cohortId: 'overlap-race',
      plannedMemberCount: 2,
      now: BASE_TIME,
    })
    const acctA = accountId(320)
    const acctB = accountId(321)
    const acctC = accountId(322)
    const [o1, o2] = await Promise.all([
      addDraftCohortMembers(db, {
        cohortId: 'overlap-race',
        members: [
          { accountId: acctA, priorData: true, isCanary: true, platform: 'ios', appBuild: '1.55.0+1' },
          { accountId: acctB, priorData: true, isCanary: true, platform: 'ios', appBuild: '1.55.0+1' },
        ],
        now: BASE_TIME + 1,
      }),
      addDraftCohortMembers(db, {
        cohortId: 'overlap-race',
        members: [
          { accountId: acctA, priorData: true, isCanary: true, platform: 'ios', appBuild: '1.55.0+1' },
          { accountId: acctC, priorData: true, isCanary: true, platform: 'ios', appBuild: '1.55.0+1' },
        ],
        now: BASE_TIME + 1,
      }),
    ])
    expect([o1, o2].filter((r) => r.ok)).toHaveLength(1)
    expect([o1, o2].filter((r) => !r.ok)).toHaveLength(1)
    const storedOverlap = d1.db
      .prepare('SELECT COUNT(*) AS c FROM continuity_assignments WHERE cohort_id = ?')
      .get('overlap-race') as { c: number }
    expect(storedOverlap.c).toBe(2)

    // 2. Concurrent recordRemediation monotonic floor + reject unparseable builds.
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'data_loss',
      summaryCode: 'inc_a',
      dedupKey: 'mono-inc-a',
      now: BASE_TIME + 10,
    })
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'lockout',
      summaryCode: 'inc_b',
      dedupKey: 'mono-inc-b',
      now: BASE_TIME + 11,
    })

    for (const badBuild of ['1.0', '01.2.3', '1.2.3-beta', 'latest', '']) {
      expect(
        await recordRemediation(db, {
          incidentNumber: 1,
          remediationCode: 'bad_build_test',
          fixedAppBuild: badBuild,
          confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
          now: BASE_TIME + 15,
        })
      ).toMatchObject({ ok: false, code: 'invalid_fixed_app_build' })
    }

    const [remHigh, remLow] = await Promise.all([
      recordRemediation(db, {
        incidentNumber: 1,
        remediationCode: 'fix_high',
        fixedAppBuild: '1.55.2+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 20,
      }),
      recordRemediation(db, {
        incidentNumber: 2,
        remediationCode: 'fix_low',
        fixedAppBuild: '1.55.1+9',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 20,
      }),
    ])
    expect(remHigh.ok).toBe(true)
    expect(remLow.ok).toBe(true)

    const dash = await getContinuityDashboard(env, { now: BASE_TIME + 25 })
    expect(dash.rollout.minAppBuild).toBe('1.55.2+1')

    // 3. Concurrent retryPendingOwnerAlerts delivers each alert at most once!
    const deliveredIds: number[] = []
    const [ret1, ret2] = await Promise.all([
      retryPendingOwnerAlerts(env, {
        now: BASE_TIME + 30,
        alertSink: async (a) => {
          deliveredIds.push(a.incidentNumber)
        },
      }),
      retryPendingOwnerAlerts(env, {
        now: BASE_TIME + 30,
        alertSink: async (a) => {
          deliveredIds.push(a.incidentNumber)
        },
      }),
    ])
    expect(ret1.ok && ret2.ok).toBe(true)
    expect(deliveredIds.sort()).toEqual([1, 2])
  })

  it('closes all independent-review bypasses & deadlocks: pauseRollout during incident, pre_existing reopen, failed probe checksum auto-pause, membership excess, pre-remediation attempts, newer incident bypass, terminal recovery idempotency, and dedup replay after resume', async () => {
    const db = continuityDb(d1)
    const aCanary = accountId(330)
    const aAffected = accountId(331)
    const aPreExisting = accountId(332)

    await setupPopulationAndActiveCohort(
      'hard-1',
      10,
      [
        {
          accountId: aCanary,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.56.0+1',
        },
        {
          accountId: aAffected,
          priorData: true,
          isCanary: true,
          platform: 'android',
          appBuild: '1.56.0+1',
        },
        {
          accountId: aPreExisting,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.56.0+1',
        },
      ],
      { eligibleWithDataPopulation: 20 }
    )

    // 1. Pre-existing issue blocks expansion, then audited reopen transitions to 'failed' (still blocks!),
    //    allowing genuine v2 verification afterward.
    const sPre = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aPreExisting,
      idempotencyKey: 'pre-ex-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 100,
    })
    if (!sPre.ok) throw new Error('expected ok')
    await observeReadRevisions(env, {
      migrationVersion: V2,
      accountId: aPreExisting,
      attemptId: sPre.attemptId,
      dedupKey: 'pre-ex-rev',
      observedKeyEpoch: 1,
      expectedRevisionCount: 5,
      observedRevisionCount: 3,
      expectedRevisionSetMatched: false,
      generationMatched: true,
      checksumMatched: true,
      inventoryComplete: true,
      preExistingIssue: true,
      now: BASE_TIME + 110,
    })
    expect(await canStartMigration(env, aPreExisting)).toEqual({
      allowed: false,
      reason: 'pre_existing_issue',
    })
    const reopened = await reopenPreExistingIssue(db, {
      accountId: aPreExisting,
      repairCode: 'corrupt_rev_repaired',
      confirm: CONTINUITY_CONFIRMATIONS.reopenPreExisting,
      now: BASE_TIME + 120,
    })
    expect(reopened).toEqual({
      ok: true,
      cohortId: 'hard-1',
      outcome: 'failed',
      repairedAt: BASE_TIME + 120,
    })
    expect(JSON.stringify(reopened)).not.toContain(aPreExisting)
    // Reopened account can now run genuine verification and verify as retried!
    const sPreRetry = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aPreExisting,
      idempotencyKey: 'pre-ex-retry',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 130,
    })
    if (!sPreRetry.ok) throw new Error('expected ok')
    await completeAllVerifications(aPreExisting, sPreRetry, {
      priorData: true,
      now: BASE_TIME + 140,
      tag: 'preexok',
    })

    // 2. Verify aAffected on first pass, then test:
    //    - membership excess count returns reconciliation_required
    //    - probe read outcome: 'failed' with checksumMatched: false triggers checksum_mismatch + auto-pause!
    const sCan = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aCanary,
      idempotencyKey: 'hard-can-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 150,
    })
    if (!sCan.ok) throw new Error('expected ok')
    expect(
      await observeMembershipCheck(env, {
        migrationVersion: V2,
        accountId: aCanary,
        attemptId: sCan.attemptId,
        dedupKey: 'mem-excess',
        observedKeyEpoch: 1,
        expectedMembershipCount: 2,
        observedMembershipCount: 3,
        expectedMemberSetMatched: true,
        generationMatched: true,
        permissionSetMatched: true,
        coverageComplete: true,
        now: BASE_TIME + 155,
      })
    ).toEqual({ ok: false, code: 'reconciliation_required' })

    // Concurrent duplicate probe write with distinct dedupKeys: one passes, second returns probe_out_of_order!
    const [pw1, pw2] = await Promise.all([
      observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: aCanary,
        attemptId: sCan.attemptId,
        probeObjectToken: sCan.probeObjectToken,
        dedupKey: 'pw-race-1',
        observedKeyEpoch: 1,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 2,
        now: BASE_TIME + 160,
      }),
      observeIsolatedProbe(env, {
        migrationVersion: V2,
        accountId: aCanary,
        attemptId: sCan.attemptId,
        probeObjectToken: sCan.probeObjectToken,
        dedupKey: 'pw-race-2',
        observedKeyEpoch: 1,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 2,
        now: BASE_TIME + 160,
      }),
    ])
    expect([pw1, pw2].filter((r) => r.ok)).toHaveLength(1)
    expect([pw1, pw2].filter((r) => !r.ok)).toEqual([
      { ok: false, code: 'probe_out_of_order' },
    ])

    // Failed probe read with checksumMatched: false MUST trigger checksum_mismatch + auto-pause!
    const probeFailPause = await observeIsolatedProbe(env, {
      migrationVersion: V2,
      accountId: aCanary,
      attemptId: sCan.attemptId,
      probeObjectToken: sCan.probeObjectToken,
      dedupKey: 'pr-fail-cs',
      observedKeyEpoch: 1,
      phase: 'read',
      outcome: 'failed',
      objectGeneration: 2,
      checksumMatched: false,
      now: BASE_TIME + 170,
    })
    expect(probeFailPause).toMatchObject({
      ok: true,
      incidentTriggered: true,
      incidentNumber: 1,
      rolloutPaused: true,
    })

    // 3. Manual pauseRollout during an incident pause MUST fail with 409 rollout_already_paused
    //    (cannot overwrite pauseReason or advance pausedAt to drop earlier incidents!).
    expect(
      await pauseRollout(db, {
        expectedStateVersion: 3,
        reason: 'overwrite_attempt',
        now: BASE_TIME + 180,
      })
    ).toMatchObject({ ok: false, code: 'rollout_already_paused' })

    // 4. Start an attempt for aAffected BEFORE remediation, then remediate -> pre-remediation
    //    attempt finishing AFTER remediation must NOT satisfy post-remediation gates!
    await acknowledgeIncident(db, {
      incidentNumber: 1,
      acknowledgedCode: 'ack_1',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 190,
    })
    await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'fix_probe_1',
      fixedAppBuild: '1.56.1+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 200,
    })

    // Unfixed build (< 1.56.1+1) rejected unconditionally by beginRecoveryVerificationAttempt!
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aCanary,
        idempotencyKey: 'rec-old-build',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        appBuild: '1.56.0+1',
        now: BASE_TIME + 210,
      })
    ).toEqual({ ok: false, code: 'build_below_minimum' })

    // Fresh post-remediation canary succeeds on fixed build 1.56.1+1.
    const recCan1 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aCanary,
      idempotencyKey: 'rec-can-fixed-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.56.1+1',
      now: BASE_TIME + 220,
    })
    if (!recCan1.ok) throw new Error('expected ok')
    await completeAllVerifications(aCanary, recCan1, {
      priorData: true,
      now: BASE_TIME + 230,
      tag: 'reccan1',
    })

    // Reusing idempotencyKey of a TERMINAL recovery attempt MUST return attempt_terminal (never ok: true)!
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aCanary,
        idempotencyKey: 'rec-can-fixed-1',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        appBuild: '1.56.1+1',
        now: BASE_TIME + 240,
      })
    ).toEqual({ ok: false, code: 'attempt_terminal' })

    // 5. Newer incident #2 arrives AFTER remediation #1 & canary rerun #1 -> blocks resume until
    //    incident #2 is acknowledged, remediated, and followed by a NEWER canary rerun!
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'permission_regression',
      summaryCode: 'second_pause_incident',
      dedupKey: 'hard-inc-2',
      accountId: aAffected,
      cohortId: 'hard-1',
      platform: 'android',
      appBuild: '1.56.1+1',
      now: BASE_TIME + 300,
    })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'stale_incident_bypass',
        now: BASE_TIME + 310,
      })
    ).toMatchObject({ ok: false, code: 'state_version_conflict' })

    await acknowledgeIncident(db, {
      incidentNumber: 2,
      acknowledgedCode: 'ack_2',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 320,
    })
    await recordRemediation(db, {
      incidentNumber: 2,
      remediationCode: 'fix_perm_2',
      fixedAppBuild: '1.56.2+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 330,
    })

    // Affected account aAffected (never started before, referenced by incident #2) CAN reverify
    // post-remediation on fixed build 1.56.2+1 (no deadlock!).
    const recAff2 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aAffected,
      idempotencyKey: 'rec-aff-2',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      appBuild: '1.56.2+1',
      now: BASE_TIME + 340,
    })
    if (!recAff2.ok) throw new Error(`expected affected recovery ok: ${recAff2.code}`)
    await completeAllVerifications(aAffected, recAff2, {
      priorData: true,
      now: BASE_TIME + 350,
      tag: 'recaff2',
    })

    // Previous canary rerun (from 1.56.1+1 at t+220 < t+330) is STALE -> still denied
    // for BOTH stale affected-account verification and missing fresh post-inc2 canary!
    const staleBeforeInc2 = await resumeRollout(db, {
      expectedStateVersion: 6,
      expectedPauseIncidentNumber: 2,
      confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
      reason: 'stale_canary_before_inc2',
      now: BASE_TIME + 360,
    })
    expect(staleBeforeInc2.ok).toBe(false)
    if (!staleBeforeInc2.ok) {
      expect(staleBeforeInc2.resumeGate?.blockedReasons).toContain(
        'clean_device_canary_rerun_required'
      )
    }

    // Fresh canary rerun on 1.56.2+1 AFTER t+330 unlocks resume!
    const recCan2 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aCanary,
      idempotencyKey: 'rec-can-fixed-2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.56.2+1',
      now: BASE_TIME + 370,
    })
    if (!recCan2.ok) throw new Error('expected ok')
    await completeAllVerifications(aCanary, recCan2, {
      priorData: true,
      now: BASE_TIME + 380,
      tag: 'reccan2',
    })

    expect(
      await resumeRollout(db, {
        expectedStateVersion: 6,
        expectedPauseIncidentNumber: 2,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'both_incidents_remediated',
        now: BASE_TIME + 450,
      })
    ).toEqual({
      ok: true,
      rollout: {
        status: 'active',
        stateVersion: 7,
        activeCohortId: 'hard-1',
        minAppBuild: '1.56.2+1',
        stickyIncidentTotal: 2,
      },
    })

    // 6. Late dedup replay of resolved incident #2 after resume MUST NOT corrupt pause_incident_id!
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'permission_regression',
      summaryCode: 'second_pause_incident',
      dedupKey: 'hard-inc-2',
      accountId: aAffected,
      cohortId: 'hard-1',
      platform: 'android',
      appBuild: '1.56.1+1',
      now: BASE_TIME + 500,
    })
    const postReplayDash = await getContinuityDashboard(env, {
      now: BASE_TIME + 510,
    })
    expect(postReplayDash.rollout.status).toBe('active')
    expect(postReplayDash.rollout.pauseIncidentNumber).toBeNull()
    expect(postReplayDash.rollout.stickyIncidentTotal).toBe(2)
  })
})

describe('incident delivery and maintenance', () => {
  it('requires separate credentials and an HTTPS URL without inline credentials or queries', () => {
    const CONTINUITY_ALERT_TOKEN = 'synthetic'
    const send = vi.fn()
    for (const url of ['invalid', 'http://receiver.invalid/', 'https://user@receiver.invalid/', 'https://receiver.invalid/?key=x', 'https://receiver.invalid/#x']) {
      expect(configuredOwnerAlertSink({CONTINUITY_ALERT_URL:url,CONTINUITY_ALERT_TOKEN}, send)).toBeUndefined()
    }
    expect(configuredOwnerAlertSink({CONTINUITY_ALERT_URL:'https://receiver.invalid'},send)).toBeUndefined()
    expect(send).not.toHaveBeenCalled()
  })

  it('pauses before sending, retries after a failed delivery and sweeps overdue assignments while paused', async () => {
    const account = accountId(54)
    await setupPopulationAndActiveCohort('alert-ops', 1, [
      { accountId: account, priorData: true, isCanary:true, platform:'ios',appBuild:'1.45.0+1' },
    ])
    const started = await stageMigrationStart(env, {
      migrationVersion: V2, accountId: account, idempotencyKey:'alert-timeout',
      deviceMode:'returning_device', targetKeyEpoch:0, now:BASE_TIME+100,
    })
    if (!started.ok) throw new Error('Expected a test attempt')
    const requests: Request[] = []
    const send: typeof fetch = async (url, init) => {
      requests.push(new Request(url, init))
      return new Response(null, {status: requests.length === 1 ? 503 : 204})
    }
    const sink = configuredOwnerAlertSink({
      CONTINUITY_ALERT_TOKEN: 'synthetic-token', CONTINUITY_ALERT_URL: 'https://receiver.invalid/notify',
    }, send)
    const paused = await recordConfirmedIncident(env, {
      migrationVersion:V2, incidentClass:'accepted_downgrade',
      summaryCode:'internal_code', dedupKey:'alert-delivery-test', now:BASE_TIME + 200,
      alertSink: async alert => {
        const row = d1.db.prepare('SELECT status FROM continuity_rollout_state WHERE id = 1').get()
        if (row?.status !== 'paused') throw new Error('Missing durable pause')
        await sink!(alert)
      },
    })
    expect(paused).toMatchObject({ok:true,rolloutStatus:'paused',alert:{deliveryStatus:'retry_scheduled'}})
    expect(requests).toHaveLength(1)
    expect((await getContinuityDashboard(env)).rollout).toMatchObject({
      ownerAlertConfigured: false, pendingOwnerAlertCount: 1, failedOwnerAlertCount: 0,
    })
    const maintenance = await maintainContinuity(env,started.deadlineAt+1,sink)
    expect(maintenance).toMatchObject({
      sweep: {ok:true, timedOutAttempts:1,stalledAssignments:1},
      delivery: {ok:true, processed:1,delivered:1},
    })
    expect((await maintainContinuity(env,started.deadlineAt+2,sink))?.delivery).toMatchObject({processed:0})
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request.redirect).toBe('error')
      expect(request.headers.get('authorization')).toBe('Bearer synthetic-token')
      expect(request.headers.get('idempotency-key')).toBe('continuity-2-1')
      expect(await request.json()).toEqual({
        event:'continuity_rollout_auto_paused', severity:'critical', migrationVersion:2,
        incidentNumber:1, incidentClass:'accepted_downgrade',rolloutStatus:'paused',
        stickyIncidentTotal:1, occurredAt:new Date(BASE_TIME+200).toISOString(),
      })
    }
    expect(errorLogs.join(' ')).not.toContain('synthetic-token')
    expect(errorLogs.join(' ')).not.toContain('internal_code')
    expect(await canStartMigration(env,account)).toMatchObject({allowed:false})
  })
})
