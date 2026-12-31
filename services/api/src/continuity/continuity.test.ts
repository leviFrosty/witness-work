import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { URL, fileURLToPath } from 'node:url'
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
  CONTINUITY_PROBE_STORE_DEFAULTS,
  continuityDb,
  createDraftCohort,
  deleteContinuityProbe,
  evaluateResumeGate,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  getContinuityDashboard,
  getContinuityProbe,
  isUniqueConstraintError,
  observeCleanDeviceRecovery,
  observeFreshV2Login,
  observeIsolatedProbe,
  observeMembershipCheck,
  observeReadRevisions,
  pauseRollout,
  putContinuityProbe,
  readContinuityProbeReceipt,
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
import type { AccountAuth } from '../accounts/auth'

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

describe('preactivation pause ordering and unremediated recovery guards', () => {
  it('keeps clean_device_restore recovery open for already-started unverified Stage 1 canaries without admitting fresh migrations, verified reruns, or counting as post-remediation canary', async () => {
    const db = continuityDb(d1)
    const aInFlight = accountId(701)
    const aUnstarted = accountId(702)
    const aVerifiedReturning = accountId(703)
    const aVerifiedClean = accountId(704)
    const aUnstartedNoData = accountId(705)

    // Always default off before activation.
    expect(await canStartMigration(env, aInFlight)).toEqual({
      allowed: false,
      reason: 'rollout_disabled',
    })
    const initialDash = await getContinuityDashboard(env, { now: BASE_TIME })
    expect(initialDash.rollout.status).toBe('disabled')
    expect(initialDash.rollout.pauseFirstIncidentNumber).toBeNull()
    expect(initialDash.rollout.pauseIncidentNumber).toBeNull()

    await setupPopulationAndActiveCohort(
      'stage1-canary',
      10,
      [
        {
          accountId: aInFlight,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.56.0+1',
        },
        {
          accountId: aUnstarted,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.56.0+1',
        },
        {
          accountId: aVerifiedReturning,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.56.0+1',
        },
        {
          accountId: aVerifiedClean,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.56.0+1',
        },
        {
          accountId: aUnstartedNoData,
          priorData: false,
          isCanary: true,
          platform: 'web',
          appBuild: '1.56.0+1',
        },
      ],
      { eligibleWithDataPopulation: 20, eligibleNoDataPopulation: 5 }
    )

    // Start aInFlight and fail its first attempt (already-started, unverified).
    const sInFlight = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aInFlight,
      idempotencyKey: 's1-inflight-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 100,
    })
    if (!sInFlight.ok) throw new Error('expected ok')
    expect(
      await recordClientVerificationResult(env, {
        migrationVersion: V2,
        accountId: aInFlight,
        attemptId: sInFlight.attemptId,
        challenge: sInFlight.challenge,
        dedupKey: 's1-inflight-fail',
        observedKeyEpoch: 1,
        outcome: 'failed',
        failureCode: 'transient_client_err',
        now: BASE_TIME + 110,
      })
    ).toMatchObject({ ok: true, assignmentOutcome: 'failed', verified: false })

    // Verify aVerifiedReturning on returning_device and aVerifiedClean on clean_device_restore.
    const sRet = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aVerifiedReturning,
      idempotencyKey: 's1-ret-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 120,
    })
    if (!sRet.ok) throw new Error('expected ok')
    await completeAllVerifications(aVerifiedReturning, sRet, {
      priorData: true,
      now: BASE_TIME + 125,
      tag: 's1ret',
    })

    const sClean = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aVerifiedClean,
      idempotencyKey: 's1-clean-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 130,
    })
    if (!sClean.ok) throw new Error('expected ok')
    await completeAllVerifications(aVerifiedClean, sClean, {
      priorData: true,
      now: BASE_TIME + 135,
      tag: 's1clean',
    })

    // Trigger confirmed incident pausing rollout (unremediated).
    const inc = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'stage1_checksum_err',
      dedupKey: 'stage1-inc-1',
      cohortId: 'stage1-canary',
      platform: 'ios',
      appBuild: '1.56.0+1',
      hadPriorData: true,
      now: BASE_TIME + 200,
    })
    expect(inc).toMatchObject({
      ok: true,
      incidentNumber: 1,
      rolloutStatus: 'paused',
      stickyIncidentTotal: 1,
    })

    // Fresh starts are denied while paused.
    expect(await canStartMigration(env, aUnstarted)).toEqual({
      allowed: false,
      reason: 'rollout_paused',
    })
    expect(
      await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: aUnstarted,
        idempotencyKey: 's1-paused-start',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        now: BASE_TIME + 210,
      })
    ).toEqual({ ok: false, code: 'rollout_paused' })

    // Unstarted new canaries and already-verified reruns STILL require remediation.
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aUnstarted,
        idempotencyKey: 's1-unstarted-canary-rec',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        now: BASE_TIME + 215,
      })
    ).toEqual({ ok: false, code: 'not_remediated_canary' })
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aUnstartedNoData,
        idempotencyKey: 's1-unstarted-nodata-rec',
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        now: BASE_TIME + 216,
      })
    ).toEqual({ ok: false, code: 'not_previously_started' })
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aVerifiedReturning,
        idempotencyKey: 's1-verified-ret-rec',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        now: BASE_TIME + 217,
      })
    ).toEqual({ ok: false, code: 'not_remediated_canary' })
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aVerifiedClean,
        idempotencyKey: 's1-verified-clean-rec',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        now: BASE_TIME + 218,
      })
    ).toEqual({ ok: false, code: 'not_remediated_canary' })

    // Already-started unverified Stage 1 prior-data canary CAN recover via clean_device_restore BEFORE remediation!
    const unremediatedRecovery = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aInFlight,
      idempotencyKey: 's1-inflight-clean-rec',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.56.0+1',
      now: BASE_TIME + 220,
    })
    expect(unremediatedRecovery).toMatchObject({
      ok: true,
      deviceMode: 'clean_device_restore',
      rolloutStatus: 'paused',
      verificationAndRecoveryOpen: true,
    })
    if (!unremediatedRecovery.ok) throw new Error('expected recovery ok')

    await completeAllVerifications(aInFlight, unremediatedRecovery, {
      priorData: true,
      now: BASE_TIME + 225,
      tag: 's1unrem',
    })

    // Once verified, aInFlight can no longer start another clean_device_restore rerun before remediation!
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aInFlight,
        idempotencyKey: 's1-inflight-second-before-rem',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        now: BASE_TIME + 230,
      })
    ).toEqual({ ok: false, code: 'not_remediated_canary' })

    // Acknowledge and remediate even at the SAME timestamp and SAME build as the unremediated recovery:
    // durable remediationWatermark guarantees the pre-remediation clean recovery NEVER counts as
    // a post-remediation canary rerun or post-remediation group verification!
    await acknowledgeIncident(db, {
      incidentNumber: 1,
      acknowledgedCode: 'ack_stage1_1',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 220,
    })
    await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'server_fix_same_build',
      fixedAppBuild: '1.56.0+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 220,
    })

    const gateBeforePostRemCanary = await evaluateResumeGate(db)
    expect(gateBeforePostRemCanary.canResume).toBe(false)
    expect(gateBeforePostRemCanary.freshCleanDeviceCanaryVerified).toBe(false)
    expect(gateBeforePostRemCanary.affectedGroupsUnverified).toBe(1)
    expect(gateBeforePostRemCanary.blockedReasons).toContain(
      'clean_device_canary_rerun_required'
    )

    const dashBefore = await getContinuityDashboard(env, {
      now: BASE_TIME + 240,
    })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: dashBefore.rollout.stateVersion,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'must_not_count_unremediated_recovery',
        now: BASE_TIME + 245,
      })
    ).toMatchObject({ ok: false })

    // Fresh post-remediation canary rerun NOW succeeds and unlocks resume.
    const postRemCanary = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aInFlight,
      idempotencyKey: 's1-post-rem-canary',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.56.0+1',
      now: BASE_TIME + 250,
    })
    if (!postRemCanary.ok)
      throw new Error(`expected post-rem canary ok, got ${postRemCanary.code}`)
    await completeAllVerifications(aInFlight, postRemCanary, {
      priorData: true,
      now: BASE_TIME + 255,
      tag: 's1postrem',
    })

    expect(
      await resumeRollout(db, {
        expectedStateVersion: dashBefore.rollout.stateVersion,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'fresh_post_remediation_canary_verified',
        now: BASE_TIME + 320,
      })
    ).toEqual({
      ok: true,
      rollout: {
        status: 'active',
        stateVersion: dashBefore.rollout.stateVersion + 1,
        activeCohortId: 'stage1-canary',
        minAppBuild: '1.56.0+1',
        stickyIncidentTotal: 1,
      },
    })
  })

  it('retains a clock-skewed middle incident across three incidents via monotonic pause_first_incident_id across guard, dashboard, remediation, group re-verification, replay, and resume', async () => {
    const db = continuityDb(d1)
    const aCanary = accountId(711)
    const aIos = accountId(712)
    const aAndroidAffected = accountId(713)
    const aAndroidPeerFailed = accountId(714)
    const aWeb = accountId(715)

    // Stage 1 canary cohort -> verify -> expand to Stage 2 mixed cohort across ios, android, web.
    await setupPopulationAndActiveCohort(
      'skew-s1',
      5,
      [
        {
          accountId: aCanary,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.58.0+1',
        },
      ],
      { eligibleWithDataPopulation: 30 }
    )
    const sCan = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aCanary,
      idempotencyKey: 'skew-can-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 10,
    })
    if (!sCan.ok) throw new Error('expected ok')
    await completeAllVerifications(aCanary, sCan, {
      priorData: true,
      now: BASE_TIME + 20,
      tag: 'skewcan1',
    })

    await createDraftCohort(db, {
      cohortId: 'skew-s2',
      plannedMemberCount: 10,
      now: BASE_TIME + 90,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'skew-s2',
      members: [
        {
          accountId: aIos,
          priorData: true,
          platform: 'ios',
          appBuild: '1.58.0+1',
        },
        {
          accountId: aAndroidAffected,
          priorData: true,
          platform: 'android',
          appBuild: '1.58.0+1',
        },
        {
          accountId: aAndroidPeerFailed,
          priorData: true,
          platform: 'android',
          appBuild: '1.58.0+1',
        },
        {
          accountId: aWeb,
          priorData: true,
          platform: 'web',
          appBuild: '1.58.0+1',
        },
      ],
      now: BASE_TIME + 91,
    })
    await freezeCohort(db, { cohortId: 'skew-s2', now: BASE_TIME + 92 })
    const dashBeforeExpand = await getContinuityDashboard(env, {
      now: BASE_TIME + 95,
    })
    expect(
      await expandRolloutToCohort(db, {
        cohortId: 'skew-s2',
        expectedStateVersion: dashBeforeExpand.rollout.stateVersion,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: BASE_TIME + 100,
      })
    ).toMatchObject({ ok: true })

    // Put aAndroidPeerFailed into failed outcome so we also prove group re-verification on skewed incident #2.
    const sPeer = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aAndroidPeerFailed,
      idempotencyKey: 'skew-peer-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 110,
    })
    if (!sPeer.ok) throw new Error('expected ok')
    await recordClientVerificationResult(env, {
      migrationVersion: V2,
      accountId: aAndroidPeerFailed,
      attemptId: sPeer.attemptId,
      challenge: sPeer.challenge,
      dedupKey: 'skew-peer-fail',
      observedKeyEpoch: 1,
      outcome: 'failed',
      now: BASE_TIME + 115,
    })

    // Three incidents with Worker clock skew:
    // #1 at T+1000 sets paused_at=T+1000 and latches pause_first_incident_id=1.
    // #2 commits AFTER #1 with skewed timestamp T+500 (< paused_at!) affecting aAndroidAffected & (skew-s2, android).
    // #3 commits AFTER #2 at T+1500 advancing pause_incident_id to 3 while pause_first_incident_id stays 1.
    const inc1 = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'data_loss',
      summaryCode: 'skew_inc_1',
      dedupKey: 'skew-inc-1',
      accountId: aIos,
      cohortId: 'skew-s2',
      platform: 'ios',
      appBuild: '1.58.0+1',
      now: BASE_TIME + 1_000,
    })
    const inc2 = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'skew_inc_2_before_paused_at',
      dedupKey: 'skew-inc-2',
      accountId: aAndroidAffected,
      cohortId: 'skew-s2',
      platform: 'android',
      appBuild: '1.58.0+1',
      now: BASE_TIME + 500,
    })
    const inc3 = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'permission_regression',
      summaryCode: 'skew_inc_3',
      dedupKey: 'skew-inc-3',
      accountId: aWeb,
      cohortId: 'skew-s2',
      platform: 'web',
      appBuild: '1.58.0+1',
      now: BASE_TIME + 1_500,
    })
    expect(inc1).toMatchObject({ ok: true, incidentNumber: 1 })
    expect(inc2).toMatchObject({ ok: true, incidentNumber: 2 })
    expect(inc3).toMatchObject({ ok: true, incidentNumber: 3 })

    const pausedDash = await getContinuityDashboard(env, {
      now: BASE_TIME + 1_600,
    })
    expect(pausedDash.rollout.pauseFirstIncidentNumber).toBe(1)
    expect(pausedDash.rollout.pauseIncidentNumber).toBe(3)
    expect(pausedDash.rollout.stickyIncidentTotal).toBe(3)
    expect(pausedDash.rollout.resumeGate.unremediatedIncidents).toBe(3)

    // Acknowledge and remediate ONLY #1 and #3, leaving skewed #2 unremediated (and ack #2 without remediation).
    for (const num of [1, 2, 3]) {
      await acknowledgeIncident(db, {
        incidentNumber: num,
        acknowledgedCode: `ack_skew_${num}`,
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
        now: BASE_TIME + 1_700 + num,
      })
    }
    await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'fix_skew_1',
      fixedAppBuild: '1.58.1+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 1_800,
    })
    await recordRemediation(db, {
      incidentNumber: 3,
      remediationCode: 'fix_skew_3',
      fixedAppBuild: '1.58.1+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 1_810,
    })

    // Skewed #2 MUST still be recognized as unremediated by guard, dashboard, and resume!
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aCanary,
        idempotencyKey: 'skew-canary-while-2-unrem',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        appBuild: '1.58.1+1',
        now: BASE_TIME + 1_820,
      })
    ).toEqual({ ok: false, code: 'not_remediated_canary' })

    const partialDash = await getContinuityDashboard(env, {
      now: BASE_TIME + 1_830,
    })
    expect(partialDash.rollout.resumeGate.unremediatedIncidents).toBe(1)
    expect(partialDash.rollout.resumeGate.canResume).toBe(false)
    expect(
      await resumeRollout(db, {
        expectedStateVersion: partialDash.rollout.stateVersion,
        expectedPauseIncidentNumber: 3,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'missing_skewed_inc_2_remediation',
        now: BASE_TIME + 1_840,
      })
    ).toMatchObject({ ok: false, code: 'remediation_required' })

    // Now remediate skewed #2 (raising minAppBuild to 1.58.2+1).
    await recordRemediation(db, {
      incidentNumber: 2,
      remediationCode: 'fix_skew_2',
      fixedAppBuild: '1.58.2+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 1_900,
    })

    // Reverify ONLY #1's account (aIos), #3's account (aWeb), and fresh canary (aCanary) — skip skewed #2's android group!
    for (const [acct, key, mode] of [
      [aIos, 'skew-rev-ios', 'returning_device'],
      [aWeb, 'skew-rev-web', 'returning_device'],
      [aCanary, 'skew-rev-can', 'clean_device_restore'],
    ] as const) {
      const rec = await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: acct,
        idempotencyKey: key,
        deviceMode: mode,
        targetKeyEpoch: 1,
        appBuild: '1.58.2+1',
        now: BASE_TIME + 1_950,
      })
      if (!rec.ok) throw new Error(`expected recovery ok for ${key}: ${rec.code}`)
      await completeAllVerifications(acct, rec, {
        priorData: true,
        now: BASE_TIME + 1_960,
        tag: key,
      })
    }

    // Skewed #2's affected account and affected (skew-s2, android) group MUST still block resume!
    const missingSkewedVerifyDash = await getContinuityDashboard(env, {
      now: BASE_TIME + 2_050,
    })
    expect(
      missingSkewedVerifyDash.rollout.resumeGate.affectedAccountsUnverified
    ).toBe(1)
    expect(
      missingSkewedVerifyDash.rollout.resumeGate.affectedGroupsUnverified
    ).toBe(1)
    expect(
      missingSkewedVerifyDash.rollout.resumeGate.blockedReasons
    ).toContain('affected_accounts_not_reverified')
    expect(
      missingSkewedVerifyDash.rollout.resumeGate.blockedReasons
    ).toContain('affected_groups_not_reverified')
    expect(
      await resumeRollout(db, {
        expectedStateVersion: missingSkewedVerifyDash.rollout.stateVersion,
        expectedPauseIncidentNumber: 3,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'missing_skewed_account_and_group',
        now: BASE_TIME + 2_060,
      })
    ).toMatchObject({ ok: false, code: 'affected_accounts_not_reverified' })

    // guard.ts recognizes previously-unstarted aAndroidAffected via pause_first_incident_id!
    const recAndroid = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aAndroidAffected,
      idempotencyKey: 'skew-rev-android-aff',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      appBuild: '1.58.2+1',
      now: BASE_TIME + 2_100,
    })
    if (!recAndroid.ok)
      throw new Error(`expected skewed affected recovery ok: ${recAndroid.code}`)
    await completeAllVerifications(aAndroidAffected, recAndroid, {
      priorData: true,
      now: BASE_TIME + 2_110,
      tag: 'skewandaff',
    })

    // Affected account is now verified, but peer aAndroidPeerFailed in (skew-s2, android) is STILL failed ->
    // group re-verification check for skewed #2 STILL blocks resume!
    const peerFailedDash = await getContinuityDashboard(env, {
      now: BASE_TIME + 2_200,
    })
    expect(peerFailedDash.rollout.resumeGate.affectedAccountsUnverified).toBe(0)
    expect(peerFailedDash.rollout.resumeGate.affectedGroupsUnverified).toBe(1)
    expect(
      await resumeRollout(db, {
        expectedStateVersion: peerFailedDash.rollout.stateVersion,
        expectedPauseIncidentNumber: 3,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'skewed_group_still_has_failed_peer',
        now: BASE_TIME + 2_210,
      })
    ).toMatchObject({ ok: false, code: 'affected_groups_not_reverified' })

    // Recover peer in (skew-s2, android) on fixed build -> resume now succeeds!
    const recPeer = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aAndroidPeerFailed,
      idempotencyKey: 'skew-rev-android-peer',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      appBuild: '1.58.2+1',
      now: BASE_TIME + 2_250,
    })
    if (!recPeer.ok) throw new Error(`expected peer ok: ${recPeer.code}`)
    await completeAllVerifications(aAndroidPeerFailed, recPeer, {
      priorData: true,
      now: BASE_TIME + 2_260,
      tag: 'skewandpeer',
    })

    expect(
      await resumeRollout(db, {
        expectedStateVersion: peerFailedDash.rollout.stateVersion,
        expectedPauseIncidentNumber: 3,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'all_three_incidents_remediated_and_reverified',
        now: BASE_TIME + 2_350,
      })
    ).toEqual({
      ok: true,
      rollout: {
        status: 'active',
        stateVersion: peerFailedDash.rollout.stateVersion + 1,
        activeCohortId: 'skew-s2',
        minAppBuild: '1.58.2+1',
        stickyIncidentTotal: 3,
      },
    })

    // Late dedup replays of all three resolved incidents MUST NOT re-pause or corrupt pause bounds!
    for (const [cls, code, key, acct, plat] of [
      ['data_loss', 'skew_inc_1', 'skew-inc-1', aIos, 'ios'],
      [
        'checksum_mismatch',
        'skew_inc_2_before_paused_at',
        'skew-inc-2',
        aAndroidAffected,
        'android',
      ],
      ['permission_regression', 'skew_inc_3', 'skew-inc-3', aWeb, 'web'],
    ] as const) {
      const replay = await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: cls,
        summaryCode: code,
        dedupKey: key,
        accountId: acct,
        cohortId: 'skew-s2',
        platform: plat,
        appBuild: '1.58.0+1',
        now: BASE_TIME + 2_400,
      })
      expect(replay).toMatchObject({ ok: true, deduplicated: true })
    }

    const postReplayDash = await getContinuityDashboard(env, {
      now: BASE_TIME + 2_450,
    })
    expect(postReplayDash.rollout.status).toBe('active')
    expect(postReplayDash.rollout.pauseFirstIncidentNumber).toBeNull()
    expect(postReplayDash.rollout.pauseIncidentNumber).toBeNull()
    expect(postReplayDash.rollout.stickyIncidentTotal).toBe(3)
  })

  it('handles concurrent clock-skewed incidents, lockout-threshold latching, concurrent recovery races, and excludes previous pause window on a second pause', async () => {
    const db = continuityDb(d1)
    const aCanaryAndroid = accountId(721)
    const aIos = accountId(722)
    const aWeb = accountId(723)

    await setupPopulationAndActiveCohort(
      'conc-s1',
      10,
      [
        {
          accountId: aCanaryAndroid,
          priorData: true,
          isCanary: true,
          platform: 'android',
          appBuild: '1.59.0+1',
        },
        {
          accountId: aIos,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.59.0+1',
        },
        {
          accountId: aWeb,
          priorData: true,
          isCanary: true,
          platform: 'web',
          appBuild: '1.59.0+1',
        },
      ],
      { eligibleWithDataPopulation: 20 }
    )

    // Start aWeb so we can trigger a lockout-threshold incident later in Pause Window 2.
    const sWeb = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aWeb,
      idempotencyKey: 'conc-web-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 100,
    })
    if (!sWeb.ok) throw new Error('expected ok')

    // Pause Window 1: 3 concurrent incidents with out-of-order / future-skewed timestamps.
    // Incident #3 has a far-future skewed timestamp (BASE_TIME + 50_000) on (conc-s1, ios).
    const [c1, c2, c3] = await Promise.all([
      recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'conc_1',
        dedupKey: 'conc-inc-1',
        accountId: aIos,
        cohortId: 'conc-s1',
        platform: 'ios',
        appBuild: '1.59.0+1',
        now: BASE_TIME + 1_000,
      }),
      recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'conc_2_skewed_early',
        dedupKey: 'conc-inc-2',
        accountId: aIos,
        cohortId: 'conc-s1',
        platform: 'ios',
        appBuild: '1.59.0+1',
        now: BASE_TIME + 500,
      }),
      recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'permission_regression',
        summaryCode: 'conc_3_skewed_future',
        dedupKey: 'conc-inc-3',
        accountId: aIos,
        cohortId: 'conc-s1',
        platform: 'ios',
        appBuild: '1.59.0+1',
        now: BASE_TIME + 50_000,
      }),
    ])
    expect(c1.ok && c2.ok && c3.ok).toBe(true)

    const p1Dash = await getContinuityDashboard(env, { now: BASE_TIME + 2_000 })
    expect(p1Dash.rollout.pauseFirstIncidentNumber).toBe(1)
    expect(p1Dash.rollout.pauseIncidentNumber).toBe(3)
    expect(p1Dash.rollout.stickyIncidentTotal).toBe(3)
    expect(p1Dash.rollout.resumeGate.unremediatedIncidents).toBe(3)

    // Acknowledge and remediate Pause Window 1 incidents.
    for (const num of [1, 2, 3]) {
      await acknowledgeIncident(db, {
        incidentNumber: num,
        acknowledgedCode: `ack_conc_${num}`,
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
        now: BASE_TIME + 51_000 + num,
      })
      await recordRemediation(db, {
        incidentNumber: num,
        remediationCode: `fix_conc_${num}`,
        fixedAppBuild: '1.59.1+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: BASE_TIME + 51_100 + num,
      })
    }

    // Concurrent recovery attempts on the same account with distinct idempotency keys: exactly one wins!
    const [rIosA, rIosB] = await Promise.all([
      beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aIos,
        idempotencyKey: 'conc-rec-ios-a',
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        appBuild: '1.59.1+1',
        now: BASE_TIME + 51_200,
      }),
      beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aIos,
        idempotencyKey: 'conc-rec-ios-b',
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        appBuild: '1.59.1+1',
        now: BASE_TIME + 51_200,
      }),
    ])
    const winningIos = rIosA.ok ? rIosA : rIosB
    const losingIos = rIosA.ok ? rIosB : rIosA
    expect(winningIos.ok).toBe(true)
    expect(losingIos).toEqual({ ok: false, code: 'attempt_in_progress' })
    if (!winningIos.ok) throw new Error('expected winner')
    await completeAllVerifications(aIos, winningIos, {
      priorData: true,
      now: BASE_TIME + 51_210,
      tag: 'concios1',
    })

    const rCan1 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aCanaryAndroid,
      idempotencyKey: 'conc-rec-can-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.59.1+1',
      now: BASE_TIME + 51_220,
    })
    if (!rCan1.ok) throw new Error('expected ok')
    await completeAllVerifications(aCanaryAndroid, rCan1, {
      priorData: true,
      now: BASE_TIME + 51_230,
      tag: 'conccan1',
    })

    const beforeP1Resume = await getContinuityDashboard(env, {
      now: BASE_TIME + 51_300,
    })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: beforeP1Resume.rollout.stateVersion,
        expectedPauseIncidentNumber: 3,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'pause_1_resolved',
        now: BASE_TIME + 51_310,
      })
    ).toMatchObject({
      ok: true,
      rollout: { status: 'active', stickyIncidentTotal: 3 },
    })

    // Pause Window 2: Triggered via lockout threshold (5 failed logins) on aWeb at BASE_TIME + 10_000
    // (EARLIER than Pause Window 1's skewed Incident #3 at BASE_TIME + 50_000!).
    for (let i = 1; i <= 5; i++) {
      const login = await observeFreshV2Login(env, {
        migrationVersion: V2,
        accountId: aWeb,
        attemptId: sWeb.attemptId,
        dedupKey: `conc-lockout-${i}`,
        outcome: 'failed',
        observedProtocolVersion: 2,
        observedKeyEpoch: 1,
        freshSignIn: true,
        now: BASE_TIME + 10_000 + i,
      })
      expect(login.ok).toBe(true)
      if (i === 5) {
        expect(login).toMatchObject({
          ok: true,
          incidentTriggered: true,
          incidentNumber: 4,
          rolloutPaused: true,
        })
      }
    }

    // Late dedup replay of Pause Window 1 incident #1 during Pause Window 2 MUST NOT lower pauseFirstIncidentNumber!
    expect(
      await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'conc_1',
        dedupKey: 'conc-inc-1',
        accountId: aIos,
        cohortId: 'conc-s1',
        platform: 'ios',
        appBuild: '1.59.0+1',
        now: BASE_TIME + 10_100,
      })
    ).toMatchObject({ ok: true, deduplicated: true, incidentNumber: 1 })

    const p2Dash = await getContinuityDashboard(env, {
      now: BASE_TIME + 10_200,
    })
    expect(p2Dash.rollout.pauseFirstIncidentNumber).toBe(4)
    expect(p2Dash.rollout.pauseIncidentNumber).toBe(4)
    expect(p2Dash.rollout.stickyIncidentTotal).toBe(4)
    expect(p2Dash.rollout.resumeGate.unremediatedIncidents).toBe(1)

    // Acknowledge and remediate ONLY Incident #4.
    await acknowledgeIncident(db, {
      incidentNumber: 4,
      acknowledgedCode: 'ack_p2_4',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 10_300,
    })
    await recordRemediation(db, {
      incidentNumber: 4,
      remediationCode: 'fix_p2_4',
      fixedAppBuild: '1.59.2+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 10_400,
    })

    // Previous-window affected account aIos MUST NOT be treated as affected by Pause Window 2!
    expect(
      await beginRecoveryVerificationAttempt(env, {
        migrationVersion: V2,
        accountId: aIos,
        idempotencyKey: 'conc-p2-prev-window-ios',
        deviceMode: 'returning_device',
        targetKeyEpoch: 1,
        appBuild: '1.59.2+1',
        now: BASE_TIME + 10_450,
      })
    ).toEqual({ ok: false, code: 'already_verified' })

    // Reverify ONLY Pause Window 2's affected account (aWeb) + fresh android canary (NOT aIos / ios group!).
    const rWeb2 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aWeb,
      idempotencyKey: 'conc-p2-web',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      appBuild: '1.59.2+1',
      now: BASE_TIME + 10_500,
    })
    if (!rWeb2.ok) throw new Error(`expected web ok: ${rWeb2.code}`)
    await completeAllVerifications(aWeb, rWeb2, {
      priorData: true,
      now: BASE_TIME + 10_510,
      tag: 'concweb2',
    })

    const rCan2 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aCanaryAndroid,
      idempotencyKey: 'conc-p2-can',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.59.2+1',
      now: BASE_TIME + 10_520,
    })
    if (!rCan2.ok) throw new Error(`expected can ok: ${rCan2.code}`)
    await completeAllVerifications(aCanaryAndroid, rCan2, {
      priorData: true,
      now: BASE_TIME + 10_530,
      tag: 'conccan2',
    })

    // Pause Window 2 resumes cleanly without requiring aIos / (conc-s1, ios) from Pause Window 1,
    // and stickyIncidentTotal remains 4!
    const beforeP2Resume = await getContinuityDashboard(env, {
      now: BASE_TIME + 10_600,
    })
    expect(beforeP2Resume.rollout.resumeGate.canResume).toBe(true)
    expect(
      await resumeRollout(db, {
        expectedStateVersion: beforeP2Resume.rollout.stateVersion,
        expectedPauseIncidentNumber: 4,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'pause_2_excludes_previous_window',
        now: BASE_TIME + 10_610,
      })
    ).toEqual({
      ok: true,
      rollout: {
        status: 'active',
        stateVersion: beforeP2Resume.rollout.stateVersion + 1,
        activeCohortId: 'conc-s1',
        minAppBuild: '1.59.2+1',
        stickyIncidentTotal: 4,
      },
    })
  })

  it('preserves safety of existing pauses without timestamp backfill across migration 0014 (equal-ms ties, forward clock skew, manual-pause skewed remediated incidents, active unverified legacy attempts, and conservative bound preservation)', async () => {
    const migrationsDir = fileURLToPath(
      new URL('../../migrations/accounts', import.meta.url)
    )
    const migrationFiles = readdirSync(migrationsDir)
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const pre0014Files = migrationFiles.filter((name) => name < '0014_')
    expect(pre0014Files.length).toBeGreaterThan(0)
    expect(pre0014Files.every((name) => name < '0014_')).toBe(true)
    const mig0014File = migrationFiles.find((name) => name.startsWith('0014_'))
    if (!mig0014File) throw new Error('expected 0014 migration file')
    const mig0014Sql = readFileSync(join(migrationsDir, mig0014File), 'utf8')

    const makePre0014Db = () => {
      const rawDb = new DatabaseSync(':memory:')
      rawDb.exec('PRAGMA foreign_keys = ON')
      for (const file of pre0014Files) {
        rawDb.exec(readFileSync(join(migrationsDir, file), 'utf8'))
      }
      return rawDb
    }

    const wrapRawDb = (rawDb: DatabaseSync): MemoryD1 & D1Database => {
      const mem = makeMemoryD1()
      ;(mem as unknown as { db: DatabaseSync }).db.close()
      ;(mem as unknown as { db: DatabaseSync }).db = rawDb
      return mem
    }

    // 1. Default-off DB stays disabled with NULL pause_first_incident_id across upgrade.
    const defaultDb = makePre0014Db()
    defaultDb.exec(
      `INSERT INTO continuity_rollout_state (id, migration_version, status, state_version, stage_order, sticky_incident_total, updated_at)
       VALUES (1, 2, 'disabled', 0, 0, 0, ${BASE_TIME})`
    )
    defaultDb.exec(mig0014Sql)
    expect(
      defaultDb
        .prepare(
          'SELECT status, pause_first_incident_id, pause_incident_id FROM continuity_rollout_state WHERE id = 1'
        )
        .get()
    ).toEqual({
      status: 'disabled',
      pause_first_incident_id: null,
      pause_incident_id: null,
    })
    defaultDb.close()

    // 2. Real pre-0014 fixture with equal-ms tie (started_at === remediated_at) and forward-skewed
    //    (started_at > remediated_at) verified attempts: migration 0014 performs NO timestamp backfill,
    //    keeping all legacy attempts at remediation_watermark = 0 while preserving historical counts
    //    and blocking resume until genuinely rechecked post-upgrade!
    const tieDb = makePre0014Db()
    const aTieCanary = accountId(751)
    const aSkewCanary = accountId(752)
    tieDb.exec(`
      INSERT INTO continuity_rollout_state (
        id, migration_version, status, state_version, active_cohort_id, stage_order,
        eligible_with_data_population, eligible_no_data_population, population_frozen_at,
        min_app_build, min_app_build_sort_key,
        pause_reason, paused_at, pause_incident_id, sticky_incident_total, updated_at
      ) VALUES (
        1, 2, 'paused', 4, 'legacy-tie', 1, 10, 0, ${BASE_TIME},
        '1.50.1+1', '000001.000050.000001+000000001',
        'incident_checksum_mismatch', ${BASE_TIME + 1_000}, 1, 1, ${BASE_TIME + 1_200}
      );
      INSERT INTO continuity_cohorts (cohort_id, migration_version, status, stage_order, planned_member_count, frozen_member_count, created_at, frozen_at, activated_at)
      VALUES ('legacy-tie', 2, 'active', 1, 5, 2, ${BASE_TIME}, ${BASE_TIME + 1}, ${BASE_TIME + 2});
      INSERT INTO continuity_assignments (id, cohort_id, account_id, migration_version, prior_data, is_canary, platform, app_build, current_app_build, verified_app_build, outcome, verified_device_mode, verified_after_retry, current_attempt_id, attempt_count, had_incident, assigned_at, first_started_at, last_activity_at, verified_at, updated_at)
      VALUES
        (1, 'legacy-tie', '${aTieCanary}', 2, 1, 1, 'ios', '1.50.0+1', '1.50.1+1', '1.50.1+1', 'verified', 'clean_device_restore', 1, 'legacy_tie_attempt_0001', 2, 1, ${BASE_TIME}, ${BASE_TIME + 100}, ${BASE_TIME + 1_200}, ${BASE_TIME + 1_200}, ${BASE_TIME + 1_200}),
        (2, 'legacy-tie', '${aSkewCanary}', 2, 1, 1, 'ios', '1.50.0+1', '1.50.1+1', '1.50.1+1', 'verified', 'clean_device_restore', 0, 'legacy_skew_attempt_002', 1, 0, ${BASE_TIME}, ${BASE_TIME + 1_500}, ${BASE_TIME + 1_550}, ${BASE_TIME + 1_550}, ${BASE_TIME + 1_550});
      INSERT INTO continuity_attempts (
        id, assignment_id, account_id, cohort_id, migration_version, attempt_number, is_retry, is_recovery,
        device_mode, target_key_epoch, had_prior_data, platform, app_build, app_build_sort_key,
        idempotency_key, challenge, probe_object_token, status,
        fresh_v2_login_status, clean_recovery_proof_status, clean_recovery_method,
        read_revisions_status, probe_write_status, probe_read_status, probe_delete_status,
        membership_status, client_result_status, started_at, deadline_at, last_observed_at, completed_at
      ) VALUES
        ('legacy_tie_attempt_0001', 1, '${aTieCanary}', 'legacy-tie', 2, 2, 1, 1, 'clean_device_restore', 1, 1, 'ios', '1.50.1+1', '000001.000050.000001+000000001', 'idem-tie-1', 'challenge_tie_0123456789abcdef', 'probe_tie_0123456789', 'verified', 'passed', 'passed', 'recovery_key', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed', ${BASE_TIME + 1_200}, ${BASE_TIME + 60_000}, ${BASE_TIME + 1_200}, ${BASE_TIME + 1_200}),
        ('legacy_skew_attempt_002', 2, '${aSkewCanary}', 'legacy-tie', 2, 1, 0, 1, 'clean_device_restore', 1, 1, 'ios', '1.50.1+1', '000001.000050.000001+000000001', 'idem-skew-2', 'challenge_skew_0123456789abcde', 'probe_skew_012345678', 'verified', 'passed', 'passed', 'recovery_key', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed', ${BASE_TIME + 1_500}, ${BASE_TIME + 60_000}, ${BASE_TIME + 1_550}, ${BASE_TIME + 1_550});
      INSERT INTO continuity_incidents (id, incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
      VALUES (1, 'checksum_mismatch', 'leg_cs', 'legacy-tie', 1, 2, 'ios', '1.50.0+1', 1, 'leg-tie-1', 1, ${BASE_TIME + 1_000}, ${BASE_TIME + 1_100}, 'ack1');
      INSERT INTO continuity_remediations (id, incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
      VALUES (1, 1, 'rem_tie', '1.50.1+1', '000001.000050.000001+000000001', ${BASE_TIME + 1_200});
    `)
    tieDb.exec(mig0014Sql)

    // Both equal-ms tie AND forward-skewed pre-0014 attempts MUST remain at remediation_watermark = 0!
    const watermarks = tieDb
      .prepare('SELECT id, remediation_watermark FROM continuity_attempts ORDER BY id')
      .all() as { id: string; remediation_watermark: number }[]
    expect(watermarks).toEqual([
      { id: 'legacy_skew_attempt_002', remediation_watermark: 0 },
      { id: 'legacy_tie_attempt_0001', remediation_watermark: 0 },
    ])

    const tieD1 = wrapRawDb(tieDb)
    const tieEnv: ContinuityEnv = { ACCOUNTS_DB: tieD1 }
    const tieDash = await getContinuityDashboard(tieEnv, {
      now: BASE_TIME + 2_000,
    })
    // Historical verified counts stay intact!
    expect(tieDash.totals.verifiedTotal).toBe(2)
    expect(tieDash.totals.verifiedWithData).toBe(2)
    expect(tieDash.totals.cleanDeviceRestoreVerifiedWithDataCount).toBe(2)
    // Resume gate fails closed until a genuine post-upgrade recheck runs!
    expect(tieDash.rollout.pauseFirstIncidentNumber).toBe(1)
    expect(tieDash.rollout.resumeGate.canResume).toBe(false)
    expect(tieDash.rollout.resumeGate.freshCleanDeviceCanaryVerified).toBe(false)
    expect(tieDash.rollout.resumeGate.affectedAccountsUnverified).toBe(1)
    expect(tieDash.rollout.resumeGate.affectedGroupsUnverified).toBe(1)
    expect(
      await resumeRollout(continuityDb(tieD1), {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'legacy_tie_must_not_pass',
        now: BASE_TIME + 2_010,
      })
    ).toMatchObject({ ok: false })

    // Genuine post-upgrade recheck on fixed build gets remediation_watermark = 1 and unlocks resume.
    const postUpgradeRec = await beginRecoveryVerificationAttempt(tieEnv, {
      migrationVersion: V2,
      accountId: aTieCanary,
      idempotencyKey: 'post-0014-recheck',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.50.1+1',
      now: BASE_TIME + 2_020,
    })
    if (!postUpgradeRec.ok)
      throw new Error(`expected post-upgrade recheck ok: ${postUpgradeRec.code}`)
    const prevEnv = env
    env = tieEnv
    try {
      await completeAllVerifications(aTieCanary, postUpgradeRec, {
        priorData: true,
        now: BASE_TIME + 2_030,
        tag: 'post0014',
      })
    } finally {
      env = prevEnv
    }
    expect(
      await resumeRollout(continuityDb(tieD1), {
        expectedStateVersion: 4,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'post_upgrade_recheck_verified',
        now: BASE_TIME + 2_100,
      })
    ).toMatchObject({ ok: true, rollout: { status: 'active' } })
    tieDb.close()

    // 3. Real pre-0014 manual pause (paused_at = T+2000) followed by backward-skewed ALREADY-acked
    //    and ALREADY-remediated Incident #2 (created_at = T+1500, reverification pending) and
    //    Incident #3 (created_at = T+2500, pause_incident_id = 3): migration 0014 latches
    //    pause_first_incident_id conservatively to MIN(id) = 2 (NEVER 3!), preserving #2's
    //    affected account & group gates, AND a new Incident #4 cannot narrow that bound!
    const manualSkewDb = makePre0014Db()
    const aManualSkewed = accountId(753)
    const aManualLatest = accountId(754)
    manualSkewDb.exec(`
      INSERT INTO continuity_rollout_state (
        id, migration_version, status, state_version, active_cohort_id, stage_order,
        eligible_with_data_population, eligible_no_data_population, population_frozen_at,
        min_app_build, min_app_build_sort_key,
        pause_reason, paused_at, pause_incident_id, sticky_incident_total, updated_at
      ) VALUES (
        1, 2, 'paused', 7, 'legacy-man', 1, 10, 0, ${BASE_TIME},
        '1.51.1+1', '000001.000051.000001+000000001',
        'incident_permission_regression', ${BASE_TIME + 2_000}, 3, 2, ${BASE_TIME + 2_600}
      );
      INSERT INTO continuity_cohorts (cohort_id, migration_version, status, stage_order, planned_member_count, frozen_member_count, created_at, frozen_at, activated_at)
      VALUES ('legacy-man', 2, 'active', 1, 5, 2, ${BASE_TIME}, ${BASE_TIME + 1}, ${BASE_TIME + 2});
      INSERT INTO continuity_assignments (id, cohort_id, account_id, migration_version, prior_data, is_canary, platform, app_build, current_app_build, outcome, had_incident, assigned_at, first_started_at, updated_at)
      VALUES
        (1, 'legacy-man', '${aManualSkewed}', 2, 1, 1, 'android', '1.51.0+1', '1.51.0+1', 'failed', 1, ${BASE_TIME}, ${BASE_TIME + 10}, ${BASE_TIME + 1_500}),
        (2, 'legacy-man', '${aManualLatest}', 2, 1, 1, 'web', '1.51.0+1', '1.51.0+1', 'failed', 1, ${BASE_TIME}, ${BASE_TIME + 20}, ${BASE_TIME + 2_500});
      INSERT INTO continuity_incidents (id, incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
      VALUES
        (2, 'checksum_mismatch', 'man_skewed_2', 'legacy-man', 1, 2, 'android', '1.51.0+1', 1, 'man-2', 1, ${BASE_TIME + 1_500}, ${BASE_TIME + 2_100}, 'ack2'),
        (3, 'permission_regression', 'man_latest_3', 'legacy-man', 2, 2, 'web', '1.51.0+1', 1, 'man-3', 1, ${BASE_TIME + 2_500}, ${BASE_TIME + 2_550}, 'ack3');
      INSERT INTO continuity_remediations (id, incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
      VALUES
        (1, 2, 'rem_man_2', '1.51.1+1', '000001.000051.000001+000000001', ${BASE_TIME + 2_200}),
        (2, 3, 'rem_man_3', '1.51.1+1', '000001.000051.000001+000000001', ${BASE_TIME + 2_600});
    `)
    manualSkewDb.exec(mig0014Sql)

    expect(
      manualSkewDb
        .prepare(
          'SELECT pause_first_incident_id, pause_incident_id FROM continuity_rollout_state WHERE id = 1'
        )
        .get()
    ).toEqual({ pause_first_incident_id: 2, pause_incident_id: 3 })

    const manualSkewD1 = wrapRawDb(manualSkewDb)
    const manualSkewEnv: ContinuityEnv = { ACCOUNTS_DB: manualSkewD1 }
    const manGate = await evaluateResumeGate(continuityDb(manualSkewD1))
    expect(manGate.canResume).toBe(false)
    // Both #2 (android) and #3 (web) MUST be tracked!
    expect(manGate.affectedAccountsUnverified).toBe(2)
    expect(manGate.affectedGroupsUnverified).toBe(2)

    // New incident #4 arriving during the upgraded legacy pause MUST NOT narrow pause_first_incident_id!
    expect(
      await recordConfirmedIncident(manualSkewEnv, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'man_new_4',
        dedupKey: 'man-4',
        cohortId: 'legacy-man',
        platform: 'ios',
        appBuild: '1.51.1+1',
        now: BASE_TIME + 2_700,
      })
    ).toMatchObject({ ok: true, incidentNumber: 4 })
    expect(
      manualSkewDb
        .prepare(
          'SELECT pause_first_incident_id, pause_incident_id FROM continuity_rollout_state WHERE id = 1'
        )
        .get()
    ).toEqual({ pause_first_incident_id: 2, pause_incident_id: 4 })

    // Even if an unbackfilled legacy pause row (pause_incident_id != NULL, pause_first_incident_id IS NULL)
    // receives a new incident before backfill (via either recordConfirmedIncident or lockout threshold),
    // observations.ts MUST latch pause_first_incident_id = 1 (NEVER narrowing the conservative bound to 5!).
    manualSkewDb.exec(
      `UPDATE continuity_rollout_state SET pause_first_incident_id = NULL WHERE id = 1`
    )
    expect(
      await recordConfirmedIncident(manualSkewEnv, {
        migrationVersion: V2,
        incidentClass: 'lockout',
        summaryCode: 'man_unbackfilled_5',
        dedupKey: 'man-5',
        cohortId: 'legacy-man',
        platform: 'ios',
        appBuild: '1.51.1+1',
        now: BASE_TIME + 2_800,
      })
    ).toMatchObject({ ok: true, incidentNumber: 5 })
    expect(
      manualSkewDb
        .prepare(
          'SELECT pause_first_incident_id, pause_incident_id FROM continuity_rollout_state WHERE id = 1'
        )
        .get()
    ).toEqual({ pause_first_incident_id: 1, pause_incident_id: 5 })
    manualSkewDb.close()

    // 4. Active unverified legacy attempts (both a live in-progress attempt and an already-started
    //    failed Stage 1 prior-data canary) remain recoverable during an unremediated pause after
    //    migration 0014, stay at remediation_watermark = 0, and still require a post-remediation canary.
    const activeLegacyDb = makePre0014Db()
    const aLiveLegacy = accountId(755)
    const aFailedLegacy = accountId(756)
    const liveChallenge = 'legacy_live_challenge_0123456789'
    const liveProbeToken = 'legacy_live_probe_012345'
    activeLegacyDb.exec(`
      INSERT INTO continuity_rollout_state (
        id, migration_version, status, state_version, active_cohort_id, stage_order,
        eligible_with_data_population, eligible_no_data_population, population_frozen_at,
        pause_reason, paused_at, pause_incident_id, sticky_incident_total, updated_at
      ) VALUES (
        1, 2, 'paused', 3, 'legacy-act', 1, 10, 0, ${BASE_TIME},
        'incident_data_loss', ${BASE_TIME + 1_000}, 1, 1, ${BASE_TIME + 1_000}
      );
      INSERT INTO continuity_cohorts (cohort_id, migration_version, status, stage_order, planned_member_count, frozen_member_count, created_at, frozen_at, activated_at)
      VALUES ('legacy-act', 2, 'active', 1, 5, 2, ${BASE_TIME}, ${BASE_TIME + 1}, ${BASE_TIME + 2});
      INSERT INTO continuity_assignments (id, cohort_id, account_id, migration_version, prior_data, is_canary, platform, app_build, current_app_build, outcome, current_attempt_id, attempt_count, assigned_at, first_started_at, updated_at)
      VALUES
        (1, 'legacy-act', '${aLiveLegacy}', 2, 1, 1, 'ios', '1.52.0+1', '1.52.0+1', 'in_progress', 'legacy_live_attempt_0001', 1, ${BASE_TIME}, ${BASE_TIME + 500}, ${BASE_TIME + 500}),
        (2, 'legacy-act', '${aFailedLegacy}', 2, 1, 1, 'ios', '1.52.0+1', '1.52.0+1', 'failed', 'legacy_fail_attempt_0002', 1, ${BASE_TIME}, ${BASE_TIME + 600}, ${BASE_TIME + 700});
      INSERT INTO continuity_attempts (
        id, assignment_id, account_id, cohort_id, migration_version, attempt_number, is_retry, is_recovery,
        device_mode, target_key_epoch, had_prior_data, platform, app_build, app_build_sort_key,
        idempotency_key, challenge, probe_object_token, status,
        clean_recovery_proof_status, started_at, deadline_at
      ) VALUES
        ('legacy_live_attempt_0001', 1, '${aLiveLegacy}', 'legacy-act', 2, 1, 0, 0, 'clean_device_restore', 1, 1, 'ios', '1.52.0+1', '000001.000052.000000+000000001', 'leg-live-1', '${liveChallenge}', '${liveProbeToken}', 'started', 'pending', ${BASE_TIME + 500}, ${BASE_TIME + 900_000}),
        ('legacy_fail_attempt_0002', 2, '${aFailedLegacy}', 'legacy-act', 2, 1, 0, 0, 'returning_device', 1, 1, 'ios', '1.52.0+1', '000001.000052.000000+000000001', 'leg-fail-2', 'legacy_fail_challenge_0123456789', 'legacy_fail_probe_012345', 'failed', 'not_required', ${BASE_TIME + 600}, ${BASE_TIME + 900_000});
      INSERT INTO continuity_incidents (id, incident_class, summary_code, cohort_id, assignment_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
      VALUES (1, 'data_loss', 'leg_act_1', 'legacy-act', NULL, 2, 'ios', '1.52.0+1', 1, 'leg-act-1', 1, ${BASE_TIME + 1_000});
    `)
    activeLegacyDb.exec(mig0014Sql)

    const activeLegacyD1 = wrapRawDb(activeLegacyDb)
    const activeLegacyEnv: ContinuityEnv = { ACCOUNTS_DB: activeLegacyD1 }
    const savedEnv = env
    env = activeLegacyEnv
    try {
      // Live pre-0014 attempt completes verification during unremediated pause!
      await completeAllVerifications(
        aLiveLegacy,
        {
          attemptId: 'legacy_live_attempt_0001',
          challenge: liveChallenge,
          probeObjectToken: liveProbeToken,
          deviceMode: 'clean_device_restore',
          targetKeyEpoch: 1,
        },
        { priorData: true, now: BASE_TIME + 1_100, tag: 'leglive' }
      )

      // Failed pre-0014 Stage 1 prior-data canary opens clean_device_restore recovery BEFORE remediation!
      const failedLegRec = await beginRecoveryVerificationAttempt(
        activeLegacyEnv,
        {
          migrationVersion: V2,
          accountId: aFailedLegacy,
          idempotencyKey: 'leg-fail-clean-rec',
          deviceMode: 'clean_device_restore',
          targetKeyEpoch: 1,
          appBuild: '1.52.0+1',
          now: BASE_TIME + 1_200,
        }
      )
      expect(failedLegRec).toMatchObject({
        ok: true,
        deviceMode: 'clean_device_restore',
        rolloutStatus: 'paused',
        verificationAndRecoveryOpen: true,
      })
      if (!failedLegRec.ok) throw new Error('expected legacy failed recovery ok')
      await completeAllVerifications(aFailedLegacy, failedLegRec, {
        priorData: true,
        now: BASE_TIME + 1_210,
        tag: 'legfailrec',
      })
    } finally {
      env = savedEnv
    }

    // Both recovered legacy attempts have remediation_watermark = 0 -> neither satisfies resume after remediation!
    await acknowledgeIncident(continuityDb(activeLegacyD1), {
      incidentNumber: 1,
      acknowledgedCode: 'ack_leg_act_1',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 1_300,
    })
    await recordRemediation(continuityDb(activeLegacyD1), {
      incidentNumber: 1,
      remediationCode: 'fix_leg_act_1',
      fixedAppBuild: '1.52.0+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 1_310,
    })
    const activeLegGate = await evaluateResumeGate(continuityDb(activeLegacyD1))
    expect(activeLegGate.canResume).toBe(false)
    expect(activeLegGate.freshCleanDeviceCanaryVerified).toBe(false)
    activeLegacyDb.close()
  })

  it('allows genuine post-remediation verification and resume despite forward Worker clock skew on incident/remediation while still blocking pre-remediation attempts', async () => {
    const db = continuityDb(d1)
    const aCanary = accountId(761)
    const aAffected = accountId(762)

    await setupPopulationAndActiveCohort(
      'fwd-skew',
      10,
      [
        {
          accountId: aCanary,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.60.0+1',
        },
        {
          accountId: aAffected,
          priorData: true,
          isCanary: true,
          platform: 'android',
          appBuild: '1.60.0+1',
        },
      ],
      { eligibleWithDataPopulation: 20 }
    )

    // Start aCanary and fail it so we can run a pre-remediation clean recovery with forward-skewed clock.
    const sCan = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aCanary,
      idempotencyKey: 'fwd-can-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 100,
    })
    if (!sCan.ok) throw new Error('expected ok')
    await recordClientVerificationResult(env, {
      migrationVersion: V2,
      accountId: aCanary,
      attemptId: sCan.attemptId,
      challenge: sCan.challenge,
      dedupKey: 'fwd-can-fail',
      observedKeyEpoch: 1,
      outcome: 'failed',
      now: BASE_TIME + 110,
    })

    // Forward-skewed Worker records incident at BASE_TIME + 120_000 (2 min ahead!).
    expect(
      await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'fwd_skew_inc',
        dedupKey: 'fwd-skew-inc-1',
        accountId: aAffected,
        cohortId: 'fwd-skew',
        platform: 'android',
        appBuild: '1.60.0+1',
        now: BASE_TIME + 120_000,
      })
    ).toMatchObject({ ok: true, incidentNumber: 1 })

    // Pre-remediation clean recovery on an EVEN MORE forward-skewed Worker (BASE_TIME + 150_000)
    // gets remediation_watermark = 0 and MUST NOT satisfy post-remediation resume gates!
    const preRemSkewed = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aCanary,
      idempotencyKey: 'fwd-pre-rem-skewed',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.60.1+1',
      now: BASE_TIME + 150_000,
    })
    if (!preRemSkewed.ok) throw new Error('expected pre-rem recovery ok')
    await completeAllVerifications(aCanary, preRemSkewed, {
      priorData: true,
      now: BASE_TIME + 150_010,
      tag: 'fwdprerem',
    })

    // Acknowledge and remediate (remediatedAt clamped >= incident.createdAt = BASE_TIME + 120_000).
    await acknowledgeIncident(db, {
      incidentNumber: 1,
      acknowledgedCode: 'ack_fwd_1',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 1_000,
    })
    const rem = await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'fix_fwd_1',
      fixedAppBuild: '1.60.1+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 1_000,
    })
    expect(rem).toMatchObject({
      ok: true,
      remediation: { remediatedAt: BASE_TIME + 120_000 },
    })

    // Even though preRemSkewed had started_at = BASE_TIME + 150_000 > remediatedAt, its
    // remediation_watermark is 0 < 1 -> resume stays BLOCKED!
    const gatePre = await evaluateResumeGate(db)
    expect(gatePre.canResume).toBe(false)
    expect(gatePre.freshCleanDeviceCanaryVerified).toBe(false)

    // Now accurate-clock Workers at BASE_TIME + 1_100 (118.9s EARLIER than remediatedAt!)
    // run genuine post-remediation verifications -> stamped with remediation_watermark = 1 ->
    // BOTH evaluateResumeGate AND resumeRollout SUCCEED without wall-clock false blocking!
    const postAff = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aAffected,
      idempotencyKey: 'fwd-post-aff',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      appBuild: '1.60.1+1',
      now: BASE_TIME + 1_100,
    })
    if (!postAff.ok) throw new Error(`expected postAff ok: ${postAff.code}`)
    await completeAllVerifications(aAffected, postAff, {
      priorData: true,
      now: BASE_TIME + 1_110,
      tag: 'fwdpostaff',
    })

    const postCan = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aCanary,
      idempotencyKey: 'fwd-post-can',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.60.1+1',
      now: BASE_TIME + 1_120,
    })
    if (!postCan.ok) throw new Error(`expected postCan ok: ${postCan.code}`)
    await completeAllVerifications(aCanary, postCan, {
      priorData: true,
      now: BASE_TIME + 1_130,
      tag: 'fwdpostcan',
    })

    const gatePost = await evaluateResumeGate(db)
    expect(gatePost.canResume).toBe(true)
    expect(gatePost.freshCleanDeviceCanaryVerified).toBe(true)
    expect(gatePost.affectedAccountsUnverified).toBe(0)
    expect(gatePost.affectedGroupsUnverified).toBe(0)

    const dash = await getContinuityDashboard(env, { now: BASE_TIME + 1_200 })
    expect(
      await resumeRollout(db, {
        expectedStateVersion: dash.rollout.stateVersion,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'causal_watermark_beats_clock_skew',
        now: BASE_TIME + 1_210,
      })
    ).toMatchObject({
      ok: true,
      rollout: { status: 'active', stickyIncidentTotal: 1 },
    })
  })

  it('closes concurrent returning-device canary incident race, concurrent resume error classification, and alert-pruned active replay defense-in-depth', async () => {
    const db = continuityDb(d1)
    const aRetCanary = accountId(771)
    const aUnstartedCanary = accountId(772)
    const aVerifiedClean = accountId(773)

    await setupPopulationAndActiveCohort(
      'race-hard',
      10,
      [
        {
          accountId: aRetCanary,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
        {
          accountId: aUnstartedCanary,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
        {
          accountId: aVerifiedClean,
          priorData: true,
          isCanary: true,
          platform: 'ios',
          appBuild: '1.61.0+1',
        },
      ],
      { eligibleWithDataPopulation: 20 }
    )

    // Verify aRetCanary on returning_device and aVerifiedClean on clean_device_restore.
    const sRet = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aRetCanary,
      idempotencyKey: 'race-ret-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 1,
      now: BASE_TIME + 10,
    })
    if (!sRet.ok) throw new Error('expected ok')
    await completeAllVerifications(aRetCanary, sRet, {
      priorData: true,
      now: BASE_TIME + 20,
      tag: 'raceret1',
    })

    const sClean = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: aVerifiedClean,
      idempotencyKey: 'race-clean-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 30,
    })
    if (!sClean.ok) throw new Error('expected ok')
    await completeAllVerifications(aVerifiedClean, sClean, {
      priorData: true,
      now: BASE_TIME + 40,
      tag: 'raceclean1',
    })

    // 1. Finding #4: Inject an incident pause BETWEEN preflight and db.batch of
    //    beginRecoveryVerificationAttempt for verified returning-device canary aRetCanary!
    const origBatch = d1.batch.bind(d1)
    let injectedIncident = false
    const batchSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (!injectedIncident) {
        injectedIncident = true
        // Temporarily restore batch to commit the concurrent incident before aRetCanary's batch!
        batchSpy.mockImplementation(origBatch)
        await recordConfirmedIncident(env, {
          migrationVersion: V2,
          incidentClass: 'data_loss',
          summaryCode: 'race_inc_1',
          dedupKey: 'race-inc-1',
          cohortId: 'race-hard',
          platform: 'ios',
          appBuild: '1.61.0+1',
          now: BASE_TIME + 200,
        })
      }
      return origBatch(stmts)
    })

    const racedReturning = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aRetCanary,
      idempotencyKey: 'race-ret-clean-recheck',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.61.0+1',
      now: BASE_TIME + 205,
    })
    batchSpy.mockRestore()
    expect(racedReturning).toEqual({ ok: false, code: 'not_remediated_canary' })

    // 2. Acknowledge, remediate, and verify post-remediation canary so rollout is ready to resume.
    await acknowledgeIncident(db, {
      incidentNumber: 1,
      acknowledgedCode: 'ack_race_1',
      confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      now: BASE_TIME + 210,
    })
    await recordRemediation(db, {
      incidentNumber: 1,
      remediationCode: 'fix_race_1',
      fixedAppBuild: '1.61.1+1',
      confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
      now: BASE_TIME + 220,
    })
    const postCan = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aVerifiedClean,
      idempotencyKey: 'race-post-can',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.61.1+1',
      now: BASE_TIME + 230,
    })
    if (!postCan.ok) throw new Error('expected ok')
    await completeAllVerifications(aVerifiedClean, postCan, {
      priorData: true,
      now: BASE_TIME + 240,
      tag: 'racepostcan',
    })

    // Finding #5: Inject concurrent resumeRollout BETWEEN preflight and db.batch of
    // beginRecoveryVerificationAttempt for unstarted canary aUnstartedCanary -> must report
    // `not_previously_started` (NOT `attempt_in_progress`)!
    const preResumeDash = await getContinuityDashboard(env, {
      now: BASE_TIME + 250,
    })
    let injectedResume = false
    const resumeRaceSpy = vi
      .spyOn(d1, 'batch')
      .mockImplementation(async (stmts) => {
        if (!injectedResume) {
          injectedResume = true
          resumeRaceSpy.mockImplementation(origBatch)
          const resumed = await resumeRollout(db, {
            expectedStateVersion: preResumeDash.rollout.stateVersion,
            expectedPauseIncidentNumber: 1,
            confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
            reason: 'concurrent_resume_race',
            now: BASE_TIME + 260,
          })
          expect(resumed).toMatchObject({ ok: true, rollout: { status: 'active' } })
        }
        return origBatch(stmts)
      })
    const racedUnstarted = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aUnstartedCanary,
      idempotencyKey: 'race-unstarted-during-resume',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.61.1+1',
      now: BASE_TIME + 265,
    })
    resumeRaceSpy.mockRestore()
    expect(racedUnstarted).toEqual({ ok: false, code: 'not_previously_started' })

    // 3. Finding #6: Even if continuity_owner_alerts rows were purged after resume, a late dedup
    //    replay of resolved incident #1 while rollout is 'active' MUST NOT write pause bounds!
    d1.db.exec('DELETE FROM continuity_owner_alerts')
    expect(
      await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'race_inc_1',
        dedupKey: 'race-inc-1',
        cohortId: 'race-hard',
        platform: 'ios',
        appBuild: '1.61.0+1',
        now: BASE_TIME + 300,
      })
    ).toMatchObject({ ok: true, deduplicated: true, incidentNumber: 1 })
    const afterPrunedReplay = await getContinuityDashboard(env, {
      now: BASE_TIME + 310,
    })
    expect(afterPrunedReplay.rollout.status).toBe('active')
    expect(afterPrunedReplay.rollout.pauseFirstIncidentNumber).toBeNull()
    expect(afterPrunedReplay.rollout.pauseIncidentNumber).toBeNull()
    expect(afterPrunedReplay.rollout.stickyIncidentTotal).toBe(1)
  })
})

describe('hourly probe cleanup maintenance', () => {
  const pubKey = (seed: number) => {
    const bytes = new Uint8Array(32)
    bytes[0] = (seed >> 8) & 0xff
    bytes[1] = seed & 0xff
    bytes.fill(0x6b, 2)
    return bytesToBase64Url(bytes)
  }

  const probeBlob = (seed: number) => {
    const bytes = new Uint8Array(64)
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (seed * 29 + i * 13 + 0x3a) & 0xff
    }
    return bytes
  }

  const seedV2AccountAndSessions = (seed: number, keyEpoch = 1) => {
    const acct = accountId(seed)
    d1.db
      .prepare(
        `INSERT INTO accounts (id, account_pub, status, created_at, key_epoch, created_via)
         VALUES (?, ?, 'active', ?, ?, 'app')`
      )
      .run(acct, pubKey(seed), BASE_TIME, keyEpoch)
    d1.db.exec('DROP TRIGGER IF EXISTS account_proof_commit_window')
    d1.db
      .prepare(
        `INSERT INTO account_proofs (account_id, minimum_version, public_key, generation, key_epoch, committed_at)
         VALUES (?, 2, ?, 1, ?, ?)`
      )
      .run(acct, pubKey(seed + 20_000), keyEpoch, BASE_TIME)

    const makeSession = (offset: number): AccountAuth => {
      const sid = accountId(seed + offset)
      d1.db
        .prepare(
          `INSERT INTO account_sessions
            (id, account_id, platform, refresh_hash, created_at, expires_at, revoked_at, method, key_epoch, proof_version)
           VALUES (?, ?, 'ios', ?, ?, ?, NULL, 'attestation', ?, 2)`
        )
        .run(
          sid,
          acct,
          pubKey(seed + offset + 40_000),
          BASE_TIME,
          BASE_TIME + 90 * 24 * 60 * 60 * 1000,
          keyEpoch
        )
      return {
        accountId: acct,
        sessionId: sid,
        platform: 'ios',
        keyEpoch,
        proofVersion: 2,
      }
    }

    return {
      accountId: acct,
      writeAuth: makeSession(1_000),
      readAuth: makeSession(2_000),
    }
  }

  it('preserves disabled/default behavior and missing-DB no-op', async () => {
    expect(await maintainContinuity({}, BASE_TIME)).toBeUndefined()

    const result = await maintainContinuity(env, BASE_TIME)
    expect(result).toEqual({
      sweep: { ok: true, timedOutAttempts: 0, stalledAssignments: 0 },
      delivery: null,
      probes: {
        ok: true,
        expiredOrphansCleared: 0,
        tombstonesPruned: 0,
        hasMoreOrphans: false,
        hasMoreTombstones: false,
      },
    })
    expect(
      d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_rollout_state').get()
    ).toEqual({ n: 0 })
    expect(await canStartMigration(env, accountId(800))).toEqual({
      allowed: false,
      reason: 'rollout_disabled',
    })
  })

  it('runs bounded probe cleanup while paused alongside attempt and alert sweeps without counting expiry as success, and prunes terminal tombstones idempotently', async () => {
    const aTtl = seedV2AccountAndSessions(810)
    const aTimedOut = seedV2AccountAndSessions(811)
    const aLive = seedV2AccountAndSessions(812)
    const aDeleted = seedV2AccountAndSessions(813)

    await setupPopulationAndActiveCohort(
      'maint-probes',
      10,
      [aTtl, aTimedOut, aLive, aDeleted].map((entry) => ({
        accountId: entry.accountId,
        priorData: true,
        isCanary: true,
        platform: 'ios' as const,
        appBuild: '1.61.0+1',
      }))
    )

    const stage = async (acct: string, timeoutMs: number, key: string) => {
      const res = await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: acct,
        idempotencyKey: key,
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        attemptTimeoutMs: timeoutMs,
        now: BASE_TIME + 10,
      })
      if (!res.ok) throw new Error(`stage failed: ${res.code}`)
      return res
    }

    const attTtl = await stage(aTtl.accountId, 10 * 60_000, 'm-ttl')
    const attTimedOut = await stage(aTimedOut.accountId, 60_000, 'm-to')
    const attLive = await stage(aLive.accountId, 10 * 60_000, 'm-live')
    const attDeleted = await stage(aDeleted.accountId, 60_000, 'm-del')

    const putTtl = await putContinuityProbe(env, aTtl.writeAuth, {
      migrationVersion: V2,
      attemptId: attTtl.attemptId,
      challenge: attTtl.challenge,
      probeObjectToken: attTtl.probeObjectToken,
      blob: probeBlob(1),
      orphanTtlMs: 30_000,
      now: BASE_TIME + 100,
    })
    const putTimedOut = await putContinuityProbe(env, aTimedOut.writeAuth, {
      migrationVersion: V2,
      attemptId: attTimedOut.attemptId,
      challenge: attTimedOut.challenge,
      probeObjectToken: attTimedOut.probeObjectToken,
      blob: probeBlob(2),
      now: BASE_TIME + 100,
    })
    const putLive = await putContinuityProbe(env, aLive.writeAuth, {
      migrationVersion: V2,
      attemptId: attLive.attemptId,
      challenge: attLive.challenge,
      probeObjectToken: attLive.probeObjectToken,
      blob: probeBlob(3),
      orphanTtlMs: 5 * 60_000,
      now: BASE_TIME + 100,
    })
    const putDeleted = await putContinuityProbe(env, aDeleted.writeAuth, {
      migrationVersion: V2,
      attemptId: attDeleted.attemptId,
      challenge: attDeleted.challenge,
      probeObjectToken: attDeleted.probeObjectToken,
      blob: probeBlob(4),
      now: BASE_TIME + 100,
    })
    expect(putTtl.ok && putTimedOut.ok && putLive.ok && putDeleted.ok).toBe(true)
    if (!putTtl.ok || !putDeleted.ok) throw new Error('expected ok')

    expect(
      await deleteContinuityProbe(env, aDeleted.writeAuth, {
        migrationVersion: V2,
        attemptId: attDeleted.attemptId,
        challenge: attDeleted.challenge,
        probeObjectToken: attDeleted.probeObjectToken,
        objectGeneration: putDeleted.objectGeneration,
        now: BASE_TIME + 150,
      })
    ).toMatchObject({ ok: true, deleted: true })

    // Pause rollout via confirmed incident with retryable owner alert
    let alertCalls = 0
    const sink = async () => {
      alertCalls++
      if (alertCalls === 1) throw new Error('transient sink failure')
    }
    expect(
      await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'accepted_downgrade',
        summaryCode: 'maint_pause_test',
        dedupKey: 'maint-pause-inc-1',
        now: BASE_TIME + 200,
        alertSink: sink,
      })
    ).toMatchObject({
      ok: true,
      rolloutStatus: 'paused',
      alert: { deliveryStatus: 'retry_scheduled' },
    })

    // Run maintenance while paused after attTimedOut/attDeleted deadlines and attTtl's orphan TTL,
    // while attLive is still active and within TTL.
    const sweepTime = attTimedOut.deadlineAt + 1_000
    const res1 = await maintainContinuity(env, sweepTime, sink)
    expect(res1).toEqual({
      sweep: { ok: true, timedOutAttempts: 2, stalledAssignments: 2 },
      delivery: {
        ok: true,
        processed: 1,
        delivered: 1,
        retryScheduled: 0,
        failed: 0,
        pending: 0,
      },
      probes: {
        ok: true,
        expiredOrphansCleared: 2,
        tombstonesPruned: 0,
        hasMoreOrphans: false,
        hasMoreTombstones: false,
      },
    })

    // Rollout stays paused; committed floor untouched; no migration started
    expect((await getContinuityDashboard(env, { now: sweepTime })).rollout.status).toBe('paused')
    expect(await canStartMigration(env, aLive.accountId)).toMatchObject({ allowed: false })
    expect(
      d1.db
        .prepare('SELECT minimum_version FROM account_proofs WHERE account_id = ?')
        .get(aTtl.accountId)
    ).toEqual({ minimum_version: 2 })

    // Expired probes have ciphertext wiped and NEVER record a delete receipt or verification success
    const ttlReceipt = await readContinuityProbeReceipt(env, aTtl.writeAuth, {
      migrationVersion: V2,
      attemptId: attTtl.attemptId,
      challenge: attTtl.challenge,
      probeObjectToken: attTtl.probeObjectToken,
      now: sweepTime + 10,
    })
    expect(ttlReceipt).toMatchObject({
      ok: true,
      receipt: {
        state: 'expired',
        deletedObserved: false,
        deletedAt: null,
        postDeleteAbsenceConfirmed: false,
        expiredAt: sweepTime,
      },
    })
    expect(
      await getContinuityProbe(env, aTtl.readAuth, {
        migrationVersion: V2,
        attemptId: attTtl.attemptId,
        challenge: attTtl.challenge,
        probeObjectToken: attTtl.probeObjectToken,
        objectGeneration: putTtl.objectGeneration,
        now: sweepTime + 20,
      })
    ).toEqual({ ok: false, code: 'probe_expired' })
    expect(
      await deleteContinuityProbe(env, aTtl.writeAuth, {
        migrationVersion: V2,
        attemptId: attTtl.attemptId,
        challenge: attTtl.challenge,
        probeObjectToken: attTtl.probeObjectToken,
        objectGeneration: putTtl.objectGeneration,
        now: sweepTime + 20,
      })
    ).toEqual({ ok: false, code: 'probe_expired' })
    expect(
      await putContinuityProbe(env, aTtl.writeAuth, {
        migrationVersion: V2,
        attemptId: attTtl.attemptId,
        challenge: attTtl.challenge,
        probeObjectToken: attTtl.probeObjectToken,
        blob: probeBlob(1),
        now: sweepTime + 20,
      })
    ).toEqual({ ok: false, code: 'probe_already_deleted' })

    // Attempt & assignment statuses never become verified from probe expiry
    expect(
      d1.db
        .prepare('SELECT status, probe_delete_status FROM continuity_attempts WHERE id = ?')
        .get(attTtl.attemptId)
    ).toEqual({ status: 'started', probe_delete_status: 'pending' })
    expect(
      d1.db
        .prepare('SELECT status, probe_delete_status FROM continuity_attempts WHERE id = ?')
        .get(attTimedOut.attemptId)
    ).toEqual({ status: 'timed_out', probe_delete_status: 'pending' })
    expect(
      d1.db
        .prepare('SELECT outcome FROM continuity_assignments WHERE account_id = ?')
        .get(aTtl.accountId)
    ).toEqual({ outcome: 'in_progress' })
    expect(
      d1.db
        .prepare('SELECT outcome FROM continuity_assignments WHERE account_id = ?')
        .get(aTimedOut.accountId)
    ).toEqual({ outcome: 'stalled' })

    // Live active probe remains untouched
    expect(
      d1.db
        .prepare('SELECT state, blob_size FROM continuity_probes WHERE attempt_id = ?')
        .get(attLive.attemptId)
    ).toEqual({ state: 'active', blob_size: 64 })

    // Idempotent repeat right away changes nothing
    expect(await maintainContinuity(env, sweepTime + 50, sink)).toEqual({
      sweep: { ok: true, timedOutAttempts: 0, stalledAssignments: 0 },
      delivery: {
        ok: true,
        processed: 0,
        delivered: 0,
        retryScheduled: 0,
        failed: 0,
        pending: 0,
      },
      probes: {
        ok: true,
        expiredOrphansCleared: 0,
        tombstonesPruned: 0,
        hasMoreOrphans: false,
        hasMoreTombstones: false,
      },
    })

    // After default 7-day tombstone retention, terminal tombstones are pruned (and live probe expires),
    // and repeating is idempotent with monotonic object_generation preserved.
    const afterRetention =
      sweepTime + CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs + 1_000
    const prunePass1 = await maintainContinuity(env, afterRetention, sink)
    expect(prunePass1).toEqual({
      sweep: { ok: true, timedOutAttempts: 2, stalledAssignments: 2 },
      delivery: {
        ok: true,
        processed: 0,
        delivered: 0,
        retryScheduled: 0,
        failed: 0,
        pending: 0,
      },
      probes: {
        ok: true,
        expiredOrphansCleared: 1,
        tombstonesPruned: 3,
        hasMoreOrphans: false,
        hasMoreTombstones: false,
      },
    })
    // Remaining row is attLive's newly-expired tombstone (not yet past 7d retention)
    expect(
      d1.db.prepare('SELECT attempt_id, state, blob_b64 FROM continuity_probes').all()
    ).toEqual([{ attempt_id: attLive.attemptId, state: 'expired', blob_b64: null }])

    const afterSecondRetention =
      afterRetention + CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs + 1_000
    expect(await maintainContinuity(env, afterSecondRetention, sink)).toMatchObject({
      probes: {
        ok: true,
        expiredOrphansCleared: 0,
        tombstonesPruned: 1,
        hasMoreOrphans: false,
        hasMoreTombstones: false,
      },
    })
    expect(
      d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_probes').get()
    ).toEqual({ n: 0 })
    // Repeat is idempotent
    expect(await maintainContinuity(env, afterSecondRetention + 100, sink)).toMatchObject({
      probes: {
        ok: true,
        expiredOrphansCleared: 0,
        tombstonesPruned: 0,
        hasMoreOrphans: false,
        hasMoreTombstones: false,
      },
    })

    // Confirm AUTOINCREMENT sequence stays strictly monotonic after full pruning
    const recovery = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: aLive.accountId,
      idempotencyKey: 'post-prune-recovery',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.61.0+1',
      now: afterSecondRetention + 200,
    })
    if (!recovery.ok) throw new Error(`recovery failed: ${recovery.code}`)
    const postPrunePut = await putContinuityProbe(env, aLive.writeAuth, {
      migrationVersion: V2,
      attemptId: recovery.attemptId,
      challenge: recovery.challenge,
      probeObjectToken: recovery.probeObjectToken,
      blob: probeBlob(99),
      now: afterSecondRetention + 300,
    })
    expect(postPrunePut).toMatchObject({ ok: true })
    if (postPrunePut.ok) {
      expect(postPrunePut.objectGeneration).toBeGreaterThan(4)
    }
  })

  it('enforces one bounded sweep limit (100 rows per hourly tick) for both orphan expiry and tombstone pruning', async () => {
    const count = CONTINUITY_PROBE_STORE_DEFAULTS.defaultCleanupLimit + 5
    const seeded = Array.from({ length: count }, (_, i) =>
      seedV2AccountAndSessions(1_000 + i)
    )
    await setupPopulationAndActiveCohort(
      'maint-limit',
      count + 10,
      seeded.map((entry) => ({
        accountId: entry.accountId,
        priorData: true,
        isCanary: true,
        platform: 'ios' as const,
        appBuild: '1.61.0+1',
      })),
      { eligibleWithDataPopulation: count + 10 }
    )

    let maxDeadline = 0
    for (let i = 0; i < seeded.length; i++) {
      const staged = await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: seeded[i].accountId,
        idempotencyKey: `lim-${i}`,
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        attemptTimeoutMs: 60_000,
        now: BASE_TIME + 10,
      })
      if (!staged.ok) throw new Error(`stage ${i} failed: ${staged.code}`)
      maxDeadline = Math.max(maxDeadline, staged.deadlineAt)
      const put = await putContinuityProbe(env, seeded[i].writeAuth, {
        migrationVersion: V2,
        attemptId: staged.attemptId,
        challenge: staged.challenge,
        probeObjectToken: staged.probeObjectToken,
        blob: probeBlob(i + 1),
        now: BASE_TIME + 100,
      })
      if (!put.ok) throw new Error(`put ${i} failed: ${put.code}`)
    }

    const expireAt = maxDeadline + 1_000
    const tick1 = await maintainContinuity(env, expireAt)
    expect(tick1?.sweep).toEqual({
      ok: true,
      timedOutAttempts: count,
      stalledAssignments: count,
    })
    expect(tick1?.probes).toEqual({
      ok: true,
      expiredOrphansCleared: CONTINUITY_PROBE_STORE_DEFAULTS.defaultCleanupLimit,
      tombstonesPruned: 0,
      hasMoreOrphans: true,
      hasMoreTombstones: false,
    })
    expect(
      d1.db
        .prepare("SELECT COUNT(*) AS n FROM continuity_probes WHERE state = 'active'")
        .get()
    ).toEqual({ n: 5 })

    const tick2 = await maintainContinuity(env, expireAt + 1)
    expect(tick2?.probes).toEqual({
      ok: true,
      expiredOrphansCleared: 5,
      tombstonesPruned: 0,
      hasMoreOrphans: false,
      hasMoreTombstones: false,
    })

    const pruneAt =
      expireAt + CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs + 100
    const pruneTick1 = await maintainContinuity(env, pruneAt)
    expect(pruneTick1?.probes).toEqual({
      ok: true,
      expiredOrphansCleared: 0,
      tombstonesPruned: CONTINUITY_PROBE_STORE_DEFAULTS.defaultCleanupLimit,
      hasMoreOrphans: false,
      hasMoreTombstones: true,
    })
    const pruneTick2 = await maintainContinuity(env, pruneAt + 1)
    expect(pruneTick2?.probes).toEqual({
      ok: true,
      expiredOrphansCleared: 0,
      tombstonesPruned: 5,
      hasMoreOrphans: false,
      hasMoreTombstones: false,
    })
    expect(
      d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_probes').get()
    ).toEqual({ n: 0 })
  })

  it('handles concurrent maintenance calls safely and isolates probe cleanup failures from attempt and alert sweeps', async () => {
    const a1 = seedV2AccountAndSessions(950)
    const a2 = seedV2AccountAndSessions(951)
    await setupPopulationAndActiveCohort('maint-conc', 10, [
      {
        accountId: a1.accountId,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.61.0+1',
      },
      {
        accountId: a2.accountId,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.61.0+1',
      },
    ])

    const att1 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: a1.accountId,
      idempotencyKey: 'conc-1',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 10,
    })
    const att2 = await stageMigrationStart(env, {
      migrationVersion: V2,
      accountId: a2.accountId,
      idempotencyKey: 'conc-2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      attemptTimeoutMs: 60_000,
      now: BASE_TIME + 10,
    })
    if (!att1.ok || !att2.ok) throw new Error('stage failed')
    expect(
      (
        await putContinuityProbe(env, a1.writeAuth, {
          migrationVersion: V2,
          attemptId: att1.attemptId,
          challenge: att1.challenge,
          probeObjectToken: att1.probeObjectToken,
          blob: probeBlob(10),
          now: BASE_TIME + 50,
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await putContinuityProbe(env, a2.writeAuth, {
          migrationVersion: V2,
          attemptId: att2.attemptId,
          challenge: att2.challenge,
          probeObjectToken: att2.probeObjectToken,
          blob: probeBlob(11),
          now: BASE_TIME + 50,
        })
      ).ok
    ).toBe(true)

    let deliveredAlerts = 0
    const sink = async () => {
      deliveredAlerts++
    }
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'lockout',
      summaryCode: 'conc_alert',
      dedupKey: 'conc-alert-1',
      now: BASE_TIME + 100,
    })

    // Concurrent calls do not double-expire probes, double-timeout attempts, or double-deliver alerts
    const [r1, r2] = await Promise.all([
      maintainContinuity(env, att1.deadlineAt + 1_000, sink),
      maintainContinuity(env, att1.deadlineAt + 1_000, sink),
    ])
    expect(r1?.sweep.ok && r2?.sweep.ok).toBe(true)
    expect(r1?.probes.ok && r2?.probes.ok).toBe(true)
    expect(r1?.delivery?.ok && r2?.delivery?.ok).toBe(true)
    if (
      r1?.sweep.ok &&
      r2?.sweep.ok &&
      r1?.probes.ok &&
      r2?.probes.ok &&
      r1?.delivery?.ok &&
      r2?.delivery?.ok
    ) {
      expect(r1.sweep.timedOutAttempts + r2.sweep.timedOutAttempts).toBe(2)
      expect(
        r1.probes.expiredOrphansCleared + r2.probes.expiredOrphansCleared
      ).toBe(2)
      expect(r1.delivery.delivered + r2.delivery.delivered).toBe(1)
    }
    expect(deliveredAlerts).toBe(1)

    // Fault isolation: probe table D1 failure must NOT break attempt sweep or alert delivery
    const att3 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: a1.accountId,
      idempotencyKey: 'conc-3',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.61.0+1',
      attemptTimeoutMs: 60_000,
      now: att1.deadlineAt + 2_000,
    })
    if (!att3.ok) throw new Error(`recovery failed: ${att3.code}`)
    await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'data_loss',
      summaryCode: 'fault_iso_alert',
      dedupKey: 'fault-iso-alert-2',
      now: att1.deadlineAt + 2_100,
    })

    const failProbes = failQueries(d1, /continuity_probes/i)
    const isolated = await maintainContinuity(env, att3.deadlineAt + 1_000, sink)
    failProbes.mockRestore()
    expect(isolated).toEqual({
      sweep: { ok: true, timedOutAttempts: 1, stalledAssignments: 1 },
      delivery: {
        ok: true,
        processed: 1,
        delivered: 1,
        retryScheduled: 0,
        failed: 0,
        pending: 0,
      },
      probes: { ok: false, code: 'guard_error' },
    })
    expect(deliveredAlerts).toBe(2)

    const att4 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: a2.accountId,
      idempotencyKey: 'conc-4',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      appBuild: '1.61.0+1',
      attemptTimeoutMs: 60_000,
      now: att3.deadlineAt + 2_000,
    })
    if (!att4.ok) throw new Error(`recovery failed: ${att4.code}`)
    const put = await putContinuityProbe(env, a2.writeAuth, {
      migrationVersion: V2,
      attemptId: att4.attemptId,
      challenge: att4.challenge,
      probeObjectToken: att4.probeObjectToken,
      blob: probeBlob(12),
      now: att3.deadlineAt + 2_100,
    })
    expect(put.ok).toBe(true)
    const failAlerts = failQueries(d1, /continuity_owner_alerts/i)
    const noAlerts = await maintainContinuity(env, att4.deadlineAt + 1_000, sink)
    failAlerts.mockRestore()
    expect(noAlerts).toMatchObject({
      sweep: { ok: true, timedOutAttempts: 1 },
      delivery: { ok: false },
      probes: { ok: true, expiredOrphansCleared: 1 },
    })
  })
})
