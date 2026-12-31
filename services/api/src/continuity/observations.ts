import { and, eq, inArray, lte, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { timingSafeEqual } from '../crypto'
import { captureFailure } from '../sentry'
import { configuredOwnerAlertSink, deliverOwnerAlertRow } from './alerts'
import {
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  isAppBuild,
  isAttemptId,
  isChallengeToken,
  isCohortId,
  isContinuityPlatform,
  isDedupKey,
  isIncidentClass,
  isKeyEpoch,
  isMigrationVersionV2,
  isPositiveGeneration,
  isProbeObjectToken,
  isProbePhase,
  isReasonCode,
  isRecoveryMethod,
  isValidAccountId,
  pauseReasonForIncidentClass,
  type ContinuityAssignmentOutcome,
  type ContinuityAttemptStatus,
  type ContinuityCheckStatus,
  type ContinuityDeviceMode,
  type ContinuityEnv,
  type ContinuityIncidentClass,
  type ContinuityObservationKind,
  type ContinuityOperationOptions,
  type ContinuityPlatform,
  type ContinuityProbePhase,
  type ObservationResult,
  type ObserveCleanDeviceRecoveryInput,
  type ObserveFreshV2LoginInput,
  type ObserveIsolatedProbeInput,
  type ObserveMembershipCheckInput,
  type ObserveReadRevisionsInput,
  type RecordClientVerificationResultInput,
  type RecordConfirmedIncidentInput,
  type RecordConfirmedIncidentResult,
  type SanitizedOwnerAlertRecord,
} from './contracts'
import { batchChanges, continuityDb, type ContinuityDb } from './guard'
import {
  continuityAssignments,
  continuityAttempts,
  continuityIncidents,
  continuityObservations,
  continuityOwnerAlerts,
  continuityRolloutState,
} from './schema'

/**
 * Server-side observation ledger, retry deduplication, timeout enforcement,
 * ordered same-object probe verification, authentic clean-device recovery
 * proof, and atomic incident auto-pause.
 *
 * Every mutation uses deferred Drizzle query builders inside a single atomic
 * `db.batch([...])` transaction (never `db.run(...)`). All observation and
 * recovery entrypoints stay OPEN when the rollout is paused so in-flight
 * migrations and post-remediation canaries can verify cleanly.
 *
 * Concurrency invariants:
 * - Assignment updates always guard on `current_attempt_id = attempt.id`,
 *   `outcome != 'verified'` (for failures/pre-existing), and live attempt
 *   status so concurrent/late failures never overwrite a verified or newer
 *   attempt.
 * - Observation dedup rows only insert when the target attempt is live.
 * - Lockout threshold is evaluated post-increment against durable D1 state
 *   with a deterministic attempt-scoped dedup key so parallel failed logins
 *   cannot miss lockout auto-pause or double-alert.
 */

interface AttemptContext {
  id: string
  assignmentId: number
  accountId: string
  cohortId: string
  deviceMode: ContinuityDeviceMode
  targetKeyEpoch: number
  hadPriorData: boolean
  platform: ContinuityPlatform
  appBuild: string
  challenge: string
  probeObjectToken: string
  probeGeneration: number | null
  probeWriteStatus: ContinuityCheckStatus
  probeReadStatus: ContinuityCheckStatus
  probeDeleteStatus: ContinuityCheckStatus
  status: ContinuityAttemptStatus
  failedLoginCount: number
  deadlineAt: number
  assignmentOutcome: ContinuityAssignmentOutcome
  currentAttemptId: string | null
}

const loadAttemptContext = async (
  db: ContinuityDb,
  accountId: string,
  attemptId: string
): Promise<AttemptContext | null> => {
  const row = await db
    .select({
      id: continuityAttempts.id,
      assignmentId: continuityAttempts.assignmentId,
      accountId: continuityAttempts.accountId,
      cohortId: continuityAttempts.cohortId,
      deviceMode: continuityAttempts.deviceMode,
      targetKeyEpoch: continuityAttempts.targetKeyEpoch,
      hadPriorData: continuityAttempts.hadPriorData,
      platform: continuityAttempts.platform,
      appBuild: continuityAttempts.appBuild,
      challenge: continuityAttempts.challenge,
      probeObjectToken: continuityAttempts.probeObjectToken,
      probeGeneration: continuityAttempts.probeGeneration,
      probeWriteStatus: continuityAttempts.probeWriteStatus,
      probeReadStatus: continuityAttempts.probeReadStatus,
      probeDeleteStatus: continuityAttempts.probeDeleteStatus,
      status: continuityAttempts.status,
      failedLoginCount: continuityAttempts.failedLoginCount,
      deadlineAt: continuityAttempts.deadlineAt,
      assignmentOutcome: continuityAssignments.outcome,
      currentAttemptId: continuityAssignments.currentAttemptId,
    })
    .from(continuityAttempts)
    .innerJoin(
      continuityAssignments,
      eq(continuityAssignments.id, continuityAttempts.assignmentId)
    )
    .where(
      and(
        eq(continuityAttempts.id, attemptId),
        eq(continuityAttempts.accountId, accountId),
        eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
    )
    .get()
  if (!row) return null
  return { ...row, deadlineAt: row.deadlineAt.getTime() }
}

const readRolloutPaused = async (db: ContinuityDb): Promise<boolean> => {
  const row = await db
    .select({ status: continuityRolloutState.status })
    .from(continuityRolloutState)
    .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
    .get()
  return row?.status === 'paused'
}

const hasObservation = async (
  db: ContinuityDb,
  scopeKey: string,
  kind: ContinuityObservationKind,
  dedupKey: string
): Promise<boolean> => {
  const row = await db
    .select({ id: continuityObservations.id })
    .from(continuityObservations)
    .where(
      and(
        eq(continuityObservations.scopeKey, scopeKey),
        eq(continuityObservations.observationKind, kind),
        eq(continuityObservations.dedupKey, dedupKey)
      )
    )
    .get()
  return row != null
}

const notSeenObservation = (
  scopeKey: string,
  kind: ContinuityObservationKind,
  dedupKey: string
) => sql`NOT EXISTS (
  SELECT 1 FROM ${continuityObservations}
  WHERE scope_key = ${scopeKey}
    AND observation_kind = ${kind}
    AND dedup_key = ${dedupKey}
)`

/** SQL predicate confirming `attemptId` is still live and unexpired (`deadline_at > now`). */
const attemptIsLiveSql = (attemptId: string, now: number) => sql`EXISTS (
  SELECT 1 FROM ${continuityAttempts}
  WHERE id = ${attemptId}
    AND status IN ('started', 'verifying')
    AND deadline_at > ${now}
)`

/**
 * Inserts an observation dedup row ONLY when the target attempt is still live
 * (and an optional extra SQL guard holds).
 * Columns in schema order: id, scope_key, observation_kind, dedup_key, outcome,
 * created_at.
 */
export const insertObservationIfLive = (
  db: ContinuityDb,
  scopeKey: string,
  kind: ContinuityObservationKind,
  dedupKey: string,
  outcome: 'passed' | 'failed' | 'pre_existing',
  now: number,
  liveAttemptId?: string,
  extraGuardSql?: ReturnType<typeof sql>
) =>
  db.insert(continuityObservations).select(
    sql`SELECT
        NULL,
        ${scopeKey},
        ${kind},
        ${dedupKey},
        ${outcome},
        ${now}
      WHERE ${liveAttemptId ? attemptIsLiveSql(liveAttemptId, now) : sql`1`}
        ${extraGuardSql ? sql`AND ${extraGuardSql}` : sql``}
      ON CONFLICT (scope_key, observation_kind, dedup_key) DO NOTHING`
  )

const markAttemptTimedOut = async (
  db: ContinuityDb,
  attempt: AttemptContext,
  now: number
): Promise<void> => {
  await db.batch([
    db
      .update(continuityAssignments)
      .set({
        timedOutAttemptCount: sql`${continuityAssignments.timedOutAttemptCount} + 1`,
        outcome: sql`CASE WHEN ${continuityAssignments.outcome} = 'in_progress' THEN 'stalled' ELSE ${continuityAssignments.outcome} END`,
        lastActivityAt: new Date(now),
        updatedAt: new Date(now),
      })
      .where(
        and(
          eq(continuityAssignments.id, attempt.assignmentId),
          eq(continuityAssignments.currentAttemptId, attempt.id),
          sql`EXISTS (
            SELECT 1 FROM ${continuityAttempts}
            WHERE id = ${attempt.id}
              AND status IN ('started', 'verifying')
          )`
        )
      ),
    db
      .update(continuityAttempts)
      .set({
        status: 'timed_out',
        failureCode: sql`COALESCE(${continuityAttempts.failureCode}, 'attempt_timed_out')`,
        completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
      })
      .where(
        and(
          eq(continuityAttempts.id, attempt.id),
          inArray(continuityAttempts.status, ['started', 'verifying'])
        )
      ),
  ])
}

const prepareAttemptObservation = async (
  db: ContinuityDb,
  accountId: string,
  attemptId: string,
  kind: ContinuityObservationKind,
  dedupKey: string,
  now: number
): Promise<
  | { kind: 'ready'; attempt: AttemptContext; scopeKey: string }
  | { kind: 'result'; result: ObservationResult }
> => {
  const attempt = await loadAttemptContext(db, accountId, attemptId)
  if (!attempt)
    return { kind: 'result', result: { ok: false, code: 'attempt_not_found' } }

  const scopeKey = `attempt:${attempt.id}`
  if (await hasObservation(db, scopeKey, kind, dedupKey)) {
    return {
      kind: 'result',
      result: {
        ok: true,
        deduplicated: true,
        attemptStatus: attempt.status,
        assignmentOutcome: attempt.assignmentOutcome,
        verified: attempt.status === 'verified',
        incidentTriggered: false,
        rolloutPaused: await readRolloutPaused(db),
        verificationAndRecoveryOpen: true,
      },
    }
  }

  if (attempt.currentAttemptId !== attempt.id)
    return { kind: 'result', result: { ok: false, code: 'stale_attempt' } }

  if (attempt.status === 'timed_out')
    return { kind: 'result', result: { ok: false, code: 'attempt_timed_out' } }

  if (attempt.status !== 'started' && attempt.status !== 'verifying')
    return { kind: 'result', result: { ok: false, code: 'attempt_terminal' } }

  if (now >= attempt.deadlineAt) {
    await markAttemptTimedOut(db, attempt, now)
    return { kind: 'result', result: { ok: false, code: 'attempt_timed_out' } }
  }

  return { kind: 'ready', attempt, scopeKey }
}

/**
 * Deferred promotion statements placed at the end of a passing observation's
 * atomic `db.batch(...)`.
 */
export const promoteAttemptToVerifiedStatements = (
  db: ContinuityDb,
  attempt: Pick<
    AttemptContext,
    'id' | 'assignmentId' | 'appBuild' | 'deviceMode'
  >,
  now: number,
  guards?: {
    attemptGuardSql?: ReturnType<typeof sql>
    assignmentGuardSql?: ReturnType<typeof sql>
  }
): [BatchItem<'sqlite'>, BatchItem<'sqlite'>] => [
  db
    .update(continuityAttempts)
    .set({
      status: 'verified',
      completedAt: new Date(now),
      lastObservedAt: new Date(now),
    })
    .where(
      and(
        eq(continuityAttempts.id, attempt.id),
        inArray(continuityAttempts.status, ['started', 'verifying']),
        sql`${continuityAttempts.deadlineAt} > ${now}`,
        sql`${continuityAttempts.failedLoginCount} < ${CONTINUITY_DEFAULTS.lockoutFailureThreshold}`,
        eq(continuityAttempts.freshV2LoginStatus, 'passed'),
        sql`(
          (${continuityAttempts.deviceMode} = 'clean_device_restore'
            AND ${continuityAttempts.cleanRecoveryProofStatus} = 'passed'
            AND ${continuityAttempts.cleanRecoveryMethod} IS NOT NULL)
          OR (${continuityAttempts.deviceMode} = 'returning_device'
            AND ${continuityAttempts.cleanRecoveryProofStatus} IN ('not_required', 'passed'))
        )`,
        eq(continuityAttempts.readRevisionsStatus, 'passed'),
        eq(continuityAttempts.probeWriteStatus, 'passed'),
        eq(continuityAttempts.probeReadStatus, 'passed'),
        eq(continuityAttempts.probeDeleteStatus, 'passed'),
        eq(continuityAttempts.membershipStatus, 'passed'),
        eq(continuityAttempts.clientResultStatus, 'passed'),
        ...(guards?.attemptGuardSql ? [guards.attemptGuardSql] : [])
      )
    ),
  db
    .update(continuityAssignments)
    .set({
      outcome: 'verified',
      currentAppBuild: attempt.appBuild,
      verifiedAppBuild: attempt.appBuild,
      verifiedDeviceMode: attempt.deviceMode,
      verifiedAfterRetry: sql`CASE
        WHEN ${continuityAssignments.outcome} = 'verified'
          AND ${continuityAssignments.verifiedAfterRetry} = 0
        THEN 0
        WHEN ${continuityAssignments.attemptCount} = 1
          AND ${continuityAssignments.failedStartCount} = 0
          AND ${continuityAssignments.failedLoginCount} = 0
          AND ${continuityAssignments.timedOutAttemptCount} = 0
          AND ${continuityAssignments.hadIncident} = 0
          AND ${continuityAssignments.preExistingRepairedAt} IS NULL
        THEN 0
        ELSE 1
      END`,
      verifiedAt: new Date(now),
      lastActivityAt: new Date(now),
      updatedAt: new Date(now),
    })
    .where(
      and(
        eq(continuityAssignments.id, attempt.assignmentId),
        eq(continuityAssignments.currentAttemptId, attempt.id),
        sql`${continuityAssignments.outcome} != 'pre_existing_issue'`,
        sql`EXISTS (
          SELECT 1 FROM ${continuityAttempts}
          WHERE id = ${attempt.id}
            AND status = 'verified'
        )`,
        ...(guards?.assignmentGuardSql ? [guards.assignmentGuardSql] : [])
      )
    ),
]

const readAttemptOutcome = async (db: ContinuityDb, attempt: AttemptContext) => {
  const refreshed = await loadAttemptContext(db, attempt.accountId, attempt.id)
  const attemptStatus = refreshed?.status ?? attempt.status
  const assignmentOutcome =
    refreshed?.assignmentOutcome ?? attempt.assignmentOutcome
  return {
    attemptStatus,
    assignmentOutcome,
    verified:
      attemptStatus === 'verified' && assignmentOutcome === 'verified',
  }
}

export interface AtomicIncidentParams {
  db: ContinuityDb
  incidentClass: ContinuityIncidentClass
  summaryCode: string
  dedupKey: string
  cohortId: string
  assignmentId: number | null
  attemptId: string | null
  platform: ContinuityPlatform
  appBuild: string
  hadPriorData: boolean
  now: number
  alertSink?: ContinuityOperationOptions['alertSink']
  extraBeforeStatements?: BatchItem<'sqlite'>[]
  observation?: {
    scopeKey: string
    kind: ContinuityObservationKind
    dedupKey: string
  }
  /**
   * Optional additional observation dedup entries written inside the same
   * atomic transaction (used when `transactionGuardSql` is provided).
   */
  extraObservations?: {
    scopeKey: string
    kind: ContinuityObservationKind
    dedupKey: string
    outcome: 'passed' | 'failed' | 'pre_existing'
    guardSql?: ReturnType<typeof sql>
  }[]
  attemptFailureSet?: Partial<typeof continuityAttempts.$inferInsert>
  /**
   * Optional transactional SQL guard. When supplied, the incident insert runs
   * first gated by `transactionGuardSql AND notDup`; all rollout pause,
   * attempt/assignment failure, observation, and owner-alert writes are gated
   * on this transaction actually having inserted the incident so a pre-batch
   * race leaves zero DB mutations.
   */
  transactionGuardSql?: ReturnType<typeof sql>
  /**
   * Optional read-only snapshot statements appended to the same atomic
   * `db.batch(...)` and returned in `snapshotResults`.
   */
  snapshotStatements?: BatchItem<'sqlite'>[]
}

/**
 * Records a confirmed severe incident, atomically pauses all new migration
 * starts, bumps `state_version` + `sticky_incident_total`, and durably queues
 * the sanitized owner alert row in D1 inside ONE atomic `db.batch(...)`.
 */
export const recordConfirmedIncidentAtomic = async (
  params: AtomicIncidentParams
): Promise<{
  inserted: boolean
  deduplicated: boolean
  incidentNumber: number
  stickyIncidentTotal: number
  alert: SanitizedOwnerAlertRecord | null
  snapshotResults?: unknown[]
}> => {
  const {
    db,
    incidentClass,
    summaryCode,
    dedupKey,
    cohortId,
    assignmentId,
    attemptId,
    platform,
    appBuild,
    hadPriorData,
    now,
  } = params
  const pauseReason = pauseReasonForIncidentClass(incidentClass)
  const notDup = sql`NOT EXISTS (
    SELECT 1 FROM ${continuityIncidents}
    WHERE migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND incident_class = ${incidentClass}
      AND dedup_key = ${dedupKey}
  )`
  const incidentIdSubquery = sql`(
    SELECT id FROM ${continuityIncidents}
    WHERE migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND incident_class = ${incidentClass}
      AND dedup_key = ${dedupKey}
  )`

  const statements: BatchItem<'sqlite'>[] = []
  let incidentInsertIndex: number

  if (params.transactionGuardSql) {
    const incidentJustInsertedSql = sql`(
      EXISTS (
        SELECT 1 FROM ${continuityIncidents}
        WHERE migration_version = ${CONTINUITY_MIGRATION_VERSION}
          AND incident_class = ${incidentClass}
          AND dedup_key = ${dedupKey}
      )
      AND NOT EXISTS (
        SELECT 1 FROM ${continuityOwnerAlerts}
        WHERE incident_id = ${incidentIdSubquery}
      )
    )`

    incidentInsertIndex = statements.length
    statements.push(
      db.insert(continuityIncidents).select(
        sql`SELECT
            NULL,
            ${incidentClass},
            ${summaryCode},
            ${cohortId},
            ${assignmentId},
            ${CONTINUITY_MIGRATION_VERSION},
            ${platform},
            ${appBuild},
            ${hadPriorData ? 1 : 0},
            ${dedupKey},
            1,
            ${now},
            NULL,
            NULL
          WHERE ${params.transactionGuardSql}
            AND ${notDup}
          ON CONFLICT (migration_version, incident_class, dedup_key) DO NOTHING`
      )
    )

    // Columns of `continuity_rollout_state` in schema order (17 columns).
    statements.push(
      db.insert(continuityRolloutState).select(
        sql`SELECT
            ${CONTINUITY_ROLLOUT_STATE_ID},
            ${CONTINUITY_MIGRATION_VERSION},
            'disabled',
            0,
            NULL,
            0,
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            0,
            ${now},
            NULL
          WHERE ${incidentJustInsertedSql}
          ON CONFLICT (id) DO NOTHING`
      )
    )

    statements.push(
      db
        .update(continuityRolloutState)
        .set({
          status: 'paused',
          pauseReason,
          pausedAt: sql`COALESCE(${continuityRolloutState.pausedAt}, ${now})`,
          stickyIncidentTotal: sql`${continuityRolloutState.stickyIncidentTotal} + 1`,
          stateVersion: sql`${continuityRolloutState.stateVersion} + 1`,
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
            incidentJustInsertedSql
          )
        )
    )

    for (const obs of params.extraObservations ?? []) {
      statements.push(
        db.insert(continuityObservations).select(
          sql`SELECT
              NULL,
              ${obs.scopeKey},
              ${obs.kind},
              ${obs.dedupKey},
              ${obs.outcome},
              ${now}
            WHERE ${incidentJustInsertedSql}
              ${obs.guardSql ? sql`AND ${obs.guardSql}` : sql``}
            ON CONFLICT (scope_key, observation_kind, dedup_key) DO NOTHING`
        )
      )
    }

    if (params.observation) {
      statements.push(
        db.insert(continuityObservations).select(
          sql`SELECT
              NULL,
              ${params.observation.scopeKey},
              ${params.observation.kind},
              ${params.observation.dedupKey},
              'failed',
              ${now}
            WHERE ${incidentJustInsertedSql}
            ON CONFLICT (scope_key, observation_kind, dedup_key) DO NOTHING`
        )
      )
    }

    if (attemptId) {
      statements.push(
        db
          .update(continuityAttempts)
          .set({
            status: 'failed',
            failureCode: summaryCode,
            lastObservedAt: new Date(now),
            completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
            ...params.attemptFailureSet,
          })
          .where(
            and(eq(continuityAttempts.id, attemptId), incidentJustInsertedSql)
          )
      )
    }

    if (assignmentId != null) {
      statements.push(
        db
          .update(continuityAssignments)
          .set({
            outcome: 'failed',
            hadIncident: true,
            lastIncidentClass: incidentClass,
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, assignmentId),
              attemptId
                ? eq(continuityAssignments.currentAttemptId, attemptId)
                : sql`1`,
              incidentJustInsertedSql
            )
          )
      )
    }

    statements.push(
      db
        .update(continuityRolloutState)
        .set({
          pauseFirstIncidentId: sql`CASE
            WHEN ${continuityRolloutState.pauseFirstIncidentId} IS NOT NULL
              THEN ${continuityRolloutState.pauseFirstIncidentId}
            WHEN ${continuityRolloutState.pauseIncidentId} IS NOT NULL
              THEN 1
            ELSE ${incidentIdSubquery}
          END`,
          pauseIncidentId: sql`CASE
            WHEN ${continuityRolloutState.pauseIncidentId} IS NULL
              OR ${continuityRolloutState.pauseIncidentId} < ${incidentIdSubquery}
            THEN ${incidentIdSubquery}
            ELSE ${continuityRolloutState.pauseIncidentId}
          END`,
        })
        .where(
          and(
            eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
            eq(continuityRolloutState.status, 'paused'),
            incidentJustInsertedSql
          )
        )
    )

    statements.push(
      db.insert(continuityOwnerAlerts).select(
        sql`SELECT
            NULL,
            i.id,
            i.incident_class,
            i.summary_code,
            i.cohort_id,
            i.platform,
            i.app_build,
            i.had_prior_data,
            s.sticky_incident_total,
            ${now},
            'pending',
            0,
            ${CONTINUITY_DEFAULTS.alertMaxAttempts},
            ${now},
            NULL,
            NULL,
            NULL
          FROM continuity_incidents AS i
          INNER JOIN continuity_rollout_state AS s
            ON s.id = ${CONTINUITY_ROLLOUT_STATE_ID}
          WHERE i.migration_version = ${CONTINUITY_MIGRATION_VERSION}
            AND i.incident_class = ${incidentClass}
            AND i.dedup_key = ${dedupKey}
            AND ${incidentJustInsertedSql}
          ON CONFLICT (incident_id) DO NOTHING`
      )
    )
  } else {
    statements.push(
      ...(params.extraBeforeStatements ?? []),
      db
        .insert(continuityRolloutState)
        .values({
          id: CONTINUITY_ROLLOUT_STATE_ID,
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          status: 'disabled',
          stateVersion: 0,
          stageOrder: 0,
          stickyIncidentTotal: 0,
          updatedAt: new Date(now),
        })
        .onConflictDoNothing({ target: continuityRolloutState.id }),
      db
        .update(continuityRolloutState)
        .set({
          status: 'paused',
          pauseReason,
          pausedAt: sql`COALESCE(${continuityRolloutState.pausedAt}, ${now})`,
          stickyIncidentTotal: sql`${continuityRolloutState.stickyIncidentTotal} + 1`,
          stateVersion: sql`${continuityRolloutState.stateVersion} + 1`,
          updatedAt: new Date(now),
        })
        .where(
          and(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID), notDup)
        )
    )

    if (params.observation) {
      statements.push(
        insertObservationIfLive(
          db,
          params.observation.scopeKey,
          params.observation.kind,
          params.observation.dedupKey,
          'failed',
          now,
          attemptId ?? undefined
        )
      )
    }

    if (attemptId) {
      statements.push(
        db
          .update(continuityAttempts)
          .set({
            status: 'failed',
            failureCode: summaryCode,
            lastObservedAt: new Date(now),
            completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
            ...params.attemptFailureSet,
          })
          .where(
            and(
              eq(continuityAttempts.id, attemptId),
              inArray(continuityAttempts.status, [
                'started',
                'verifying',
                'verified',
              ]),
              notDup
            )
          )
      )
    }

    if (assignmentId != null) {
      statements.push(
        db
          .update(continuityAssignments)
          .set({
            outcome: 'failed',
            hadIncident: true,
            lastIncidentClass: incidentClass,
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, assignmentId),
              attemptId
                ? eq(continuityAssignments.currentAttemptId, attemptId)
                : sql`1`,
              notDup
            )
          )
      )
    }

    incidentInsertIndex = statements.length
    statements.push(
      db
        .insert(continuityIncidents)
        .values({
          incidentClass,
          summaryCode,
          cohortId,
          assignmentId,
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          platform,
          appBuild,
          hadPriorData,
          dedupKey,
          triggeredPause: true,
          createdAt: new Date(now),
        })
        .onConflictDoNothing({
          target: [
            continuityIncidents.migrationVersion,
            continuityIncidents.incidentClass,
            continuityIncidents.dedupKey,
          ],
        })
    )

    statements.push(
      db
        .update(continuityRolloutState)
        .set({
          // Preserve any already-latched lower bound; if upgrading/racing a legacy
          // incident pause where pause_incident_id was already set without
          // pause_first_incident_id, latch conservatively to 1 so a new incident
          // can never narrow the conservative bound.
          pauseFirstIncidentId: sql`CASE
            WHEN ${continuityRolloutState.pauseFirstIncidentId} IS NOT NULL
              THEN ${continuityRolloutState.pauseFirstIncidentId}
            WHEN ${continuityRolloutState.pauseIncidentId} IS NOT NULL
              THEN 1
            ELSE ${incidentIdSubquery}
          END`,
          pauseIncidentId: sql`CASE
            WHEN ${continuityRolloutState.pauseIncidentId} IS NULL
              OR ${continuityRolloutState.pauseIncidentId} < ${incidentIdSubquery}
            THEN ${incidentIdSubquery}
            ELSE ${continuityRolloutState.pauseIncidentId}
          END`,
        })
        .where(
          and(
            eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
            eq(continuityRolloutState.status, 'paused'),
            // Only update pause incident bounds when THIS batch actually inserted
            // the incident (owner-alert row is inserted atomically right below,
            // so its absence uniquely identifies a brand-new, non-deduped incident).
            sql`NOT EXISTS (
              SELECT 1 FROM ${continuityOwnerAlerts}
              WHERE incident_id = ${incidentIdSubquery}
            )`
          )
        )
    )

    // Columns of `continuity_owner_alerts` in schema order (17 columns).
    statements.push(
      db.insert(continuityOwnerAlerts).select(
        sql`SELECT
            NULL,
            i.id,
            i.incident_class,
            i.summary_code,
            i.cohort_id,
            i.platform,
            i.app_build,
            i.had_prior_data,
            s.sticky_incident_total,
            ${now},
            'pending',
            0,
            ${CONTINUITY_DEFAULTS.alertMaxAttempts},
            ${now},
            NULL,
            NULL,
            NULL
          FROM continuity_incidents AS i
          INNER JOIN continuity_rollout_state AS s
            ON s.id = ${CONTINUITY_ROLLOUT_STATE_ID}
          WHERE i.migration_version = ${CONTINUITY_MIGRATION_VERSION}
            AND i.incident_class = ${incidentClass}
            AND i.dedup_key = ${dedupKey}
          ON CONFLICT (incident_id) DO NOTHING`
      )
    )
  }

  const snapshotStartIndex = statements.length
  if (params.snapshotStatements?.length) {
    statements.push(...params.snapshotStatements)
  }

  const results = await db.batch(
    statements as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
  )
  const inserted = batchChanges(results[incidentInsertIndex]) > 0
  const snapshotResults = params.snapshotStatements?.length
    ? results.slice(snapshotStartIndex)
    : undefined

  if (!inserted && params.transactionGuardSql) {
    return {
      inserted: false,
      deduplicated: false,
      incidentNumber: 0,
      stickyIncidentTotal: 0,
      alert: null,
      snapshotResults,
    }
  }

  const [incidentRow, stateRow] = await Promise.all([
    db
      .select({ id: continuityIncidents.id })
      .from(continuityIncidents)
      .where(
        and(
          eq(continuityIncidents.migrationVersion, CONTINUITY_MIGRATION_VERSION),
          eq(continuityIncidents.incidentClass, incidentClass),
          eq(continuityIncidents.dedupKey, dedupKey)
        )
      )
      .get(),
    db
      .select({ stickyIncidentTotal: continuityRolloutState.stickyIncidentTotal })
      .from(continuityRolloutState)
      .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
      .get(),
  ])

  const incidentNumber = incidentRow?.id ?? 1
  const stickyIncidentTotal = stateRow?.stickyIncidentTotal ?? 1

  if (!inserted) {
    return {
      inserted: false,
      deduplicated: true,
      incidentNumber,
      stickyIncidentTotal,
      alert: null,
      snapshotResults,
    }
  }

  const alertRow = await db
    .select()
    .from(continuityOwnerAlerts)
    .where(eq(continuityOwnerAlerts.incidentId, incidentNumber))
    .get()

  const alert = alertRow
    ? await deliverOwnerAlertRow(db, alertRow, {
        alertSink: params.alertSink,
        now,
        logEvent: true,
      })
    : null

  return {
    inserted: true,
    deduplicated: false,
    incidentNumber,
    stickyIncidentTotal,
    alert,
    snapshotResults,
  }
}

/**
 * Records a server-observed fresh v2 login checkpoint.
 * - Requires explicit `migrationVersion: 2`, matching `observedKeyEpoch`, and
 *   `freshSignIn: true` to pass.
 * - Accepted protocol version `< 2` confirms `accepted_downgrade`.
 * - `lockoutConfirmed` OR post-increment `failedLoginCount >= threshold`
 *   triggers confirmed `lockout` (safe under concurrent failed logins).
 */
export const observeFreshV2Login = async (
  env: ContinuityEnv,
  input: ObserveFreshV2LoginInput
): Promise<ObservationResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isAttemptId(input.attemptId) ||
    !isDedupKey(input.dedupKey) ||
    (input.outcome !== 'passed' && input.outcome !== 'failed') ||
    !Number.isInteger(input.observedProtocolVersion) ||
    input.observedProtocolVersion < 1 ||
    !isKeyEpoch(input.observedKeyEpoch) ||
    typeof input.freshSignIn !== 'boolean' ||
    (input.failureCode !== undefined && !isReasonCode(input.failureCode))
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const prep = await prepareAttemptObservation(
      db,
      input.accountId,
      input.attemptId,
      'fresh_v2_login',
      input.dedupKey,
      now
    )
    if (prep.kind === 'result') return prep.result
    const { attempt, scopeKey } = prep

    if (
      input.outcome === 'passed' &&
      input.observedProtocolVersion < CONTINUITY_MIGRATION_VERSION
    ) {
      const incident = await recordConfirmedIncidentAtomic({
        db,
        incidentClass: 'accepted_downgrade',
        summaryCode: input.failureCode ?? 'accepted_v1_downgrade',
        dedupKey: `${attempt.id}:downgrade:${input.dedupKey}`,
        cohortId: attempt.cohortId,
        assignmentId: attempt.assignmentId,
        attemptId: attempt.id,
        platform: attempt.platform,
        appBuild: attempt.appBuild,
        hadPriorData: attempt.hadPriorData,
        now,
        alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
        observation: {
          scopeKey,
          kind: 'fresh_v2_login',
          dedupKey: input.dedupKey,
        },
        attemptFailureSet: { freshV2LoginStatus: 'failed' },
      })
      return {
        ok: true,
        deduplicated: incident.deduplicated,
        attemptStatus: 'failed',
        assignmentOutcome: 'failed',
        verified: false,
        incidentTriggered: !incident.deduplicated,
        incidentNumber: incident.incidentNumber,
        rolloutPaused: true,
        verificationAndRecoveryOpen: true,
      }
    }

    const notSeen = notSeenObservation(scopeKey, 'fresh_v2_login', input.dedupKey)
    const liveAttempt = attemptIsLiveSql(attempt.id, now)

    if (input.outcome === 'failed') {
      // Explicit server lockout confirmation fires in one atomic transaction.
      if (input.lockoutConfirmed === true) {
        const incident = await recordConfirmedIncidentAtomic({
          db,
          incidentClass: 'lockout',
          summaryCode: input.failureCode ?? 'fresh_v2_login_lockout',
          dedupKey: `${attempt.id}:lockout_threshold`,
          cohortId: attempt.cohortId,
          assignmentId: attempt.assignmentId,
          attemptId: attempt.id,
          platform: attempt.platform,
          appBuild: attempt.appBuild,
          hadPriorData: attempt.hadPriorData,
          now,
          alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
          extraBeforeStatements: [
            db
              .update(continuityAttempts)
              .set({
                failedLoginCount: sql`${continuityAttempts.failedLoginCount} + 1`,
              })
              .where(
                and(
                  eq(continuityAttempts.id, attempt.id),
                  inArray(continuityAttempts.status, ['started', 'verifying']),
                  sql`${continuityAttempts.deadlineAt} > ${now}`,
                  notSeen
                )
              ),
            db
              .update(continuityAssignments)
              .set({
                failedLoginCount: sql`${continuityAssignments.failedLoginCount} + 1`,
              })
              .where(
                and(
                  eq(continuityAssignments.id, attempt.assignmentId),
                  eq(continuityAssignments.currentAttemptId, attempt.id),
                  liveAttempt,
                  notSeen
                )
              ),
          ],
          observation: {
            scopeKey,
            kind: 'fresh_v2_login',
            dedupKey: input.dedupKey,
          },
          attemptFailureSet: { freshV2LoginStatus: 'failed' },
        })
        return {
          ok: true,
          deduplicated: incident.deduplicated,
          attemptStatus: 'failed',
          assignmentOutcome: 'failed',
          verified: false,
          incidentTriggered: !incident.deduplicated,
          incidentNumber: incident.incidentNumber,
          rolloutPaused: true,
          verificationAndRecoveryOpen: true,
        }
      }

      // Single atomic db.batch: increment failed_login_count, record dedup row,
      // and if the threshold is reached in the same transaction, fail the
      // attempt/assignment, pause rollout, insert the lockout incident, and
      // enqueue the durable owner alert — eliminating split-brain and retry holes.
      const lockoutDedupKey = `${attempt.id}:lockout_threshold`
      const lockoutSummaryCode = input.failureCode ?? 'fresh_v2_login_lockout'
      const thresholdReached = sql`EXISTS (
        SELECT 1 FROM ${continuityAttempts}
        WHERE id = ${attempt.id}
          AND failed_login_count >= ${CONTINUITY_DEFAULTS.lockoutFailureThreshold}
      )`
      const lockoutNotDup = sql`NOT EXISTS (
        SELECT 1 FROM ${continuityIncidents}
        WHERE migration_version = ${CONTINUITY_MIGRATION_VERSION}
          AND incident_class = 'lockout'
          AND dedup_key = ${lockoutDedupKey}
      )`
      const lockoutIncidentIdSubquery = sql`(
        SELECT id FROM ${continuityIncidents}
        WHERE migration_version = ${CONTINUITY_MIGRATION_VERSION}
          AND incident_class = 'lockout'
          AND dedup_key = ${lockoutDedupKey}
      )`

      const results = await db.batch([
        db
          .insert(continuityRolloutState)
          .values({
            id: CONTINUITY_ROLLOUT_STATE_ID,
            migrationVersion: CONTINUITY_MIGRATION_VERSION,
            status: 'disabled',
            stateVersion: 0,
            stageOrder: 0,
            stickyIncidentTotal: 0,
            updatedAt: new Date(now),
          })
          .onConflictDoNothing({ target: continuityRolloutState.id }),
        db
          .update(continuityAttempts)
          .set({
            status: 'verifying',
            failedLoginCount: sql`${continuityAttempts.failedLoginCount} + 1`,
            failureCode: sql`COALESCE(${input.failureCode ?? null}, ${continuityAttempts.failureCode})`,
            lastObservedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`,
              notSeen
            )
          ),
        db
          .update(continuityAssignments)
          .set({
            failedLoginCount: sql`${continuityAssignments.failedLoginCount} + 1`,
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, attempt.assignmentId),
              eq(continuityAssignments.currentAttemptId, attempt.id),
              liveAttempt,
              notSeen
            )
          ),
        insertObservationIfLive(
          db,
          scopeKey,
          'fresh_v2_login',
          input.dedupKey,
          'failed',
          now,
          attempt.id
        ),
        db
          .update(continuityRolloutState)
          .set({
            status: 'paused',
            pauseReason: 'incident_lockout',
            pausedAt: sql`COALESCE(${continuityRolloutState.pausedAt}, ${now})`,
            stickyIncidentTotal: sql`${continuityRolloutState.stickyIncidentTotal} + 1`,
            stateVersion: sql`${continuityRolloutState.stateVersion} + 1`,
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
              thresholdReached,
              lockoutNotDup
            )
          ),
        db
          .update(continuityAttempts)
          .set({
            status: 'failed',
            freshV2LoginStatus: 'failed',
            failureCode: lockoutSummaryCode,
            lastObservedAt: new Date(now),
            completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, [
                'started',
                'verifying',
                'verified',
              ]),
              thresholdReached,
              lockoutNotDup
            )
          ),
        db
          .update(continuityAssignments)
          .set({
            outcome: 'failed',
            hadIncident: true,
            lastIncidentClass: 'lockout',
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, attempt.assignmentId),
              eq(continuityAssignments.currentAttemptId, attempt.id),
              thresholdReached,
              lockoutNotDup
            )
          ),
        db.insert(continuityIncidents).select(
          sql`SELECT
              NULL,
              'lockout',
              ${lockoutSummaryCode},
              ${attempt.cohortId},
              ${attempt.assignmentId},
              ${CONTINUITY_MIGRATION_VERSION},
              ${attempt.platform},
              ${attempt.appBuild},
              ${attempt.hadPriorData ? 1 : 0},
              ${lockoutDedupKey},
              1,
              ${now},
              NULL,
              NULL
            WHERE ${thresholdReached}
              AND ${lockoutNotDup}
            ON CONFLICT (migration_version, incident_class, dedup_key) DO NOTHING`
        ),
        db
          .update(continuityRolloutState)
          .set({
            pauseFirstIncidentId: sql`CASE
              WHEN ${continuityRolloutState.pauseFirstIncidentId} IS NOT NULL
                THEN ${continuityRolloutState.pauseFirstIncidentId}
              WHEN ${continuityRolloutState.pauseIncidentId} IS NOT NULL
                THEN 1
              ELSE ${lockoutIncidentIdSubquery}
            END`,
            pauseIncidentId: sql`CASE
              WHEN ${continuityRolloutState.pauseIncidentId} IS NULL
                OR ${continuityRolloutState.pauseIncidentId} < ${lockoutIncidentIdSubquery}
              THEN ${lockoutIncidentIdSubquery}
              ELSE ${continuityRolloutState.pauseIncidentId}
            END`,
          })
          .where(
            and(
              eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
              eq(continuityRolloutState.status, 'paused'),
              thresholdReached,
              sql`NOT EXISTS (
                SELECT 1 FROM ${continuityOwnerAlerts}
                WHERE incident_id = ${lockoutIncidentIdSubquery}
              )`
            )
          ),
        db.insert(continuityOwnerAlerts).select(
          sql`SELECT
              NULL,
              i.id,
              i.incident_class,
              i.summary_code,
              i.cohort_id,
              i.platform,
              i.app_build,
              i.had_prior_data,
              s.sticky_incident_total,
              ${now},
              'pending',
              0,
              ${CONTINUITY_DEFAULTS.alertMaxAttempts},
              ${now},
              NULL,
              NULL,
              NULL
            FROM continuity_incidents AS i
            INNER JOIN continuity_rollout_state AS s
              ON s.id = ${CONTINUITY_ROLLOUT_STATE_ID}
            WHERE i.migration_version = ${CONTINUITY_MIGRATION_VERSION}
              AND i.incident_class = 'lockout'
              AND i.dedup_key = ${lockoutDedupKey}
              AND ${thresholdReached}
            ON CONFLICT (incident_id) DO NOTHING`
        ),
      ])

      const deduplicated = batchChanges(results[3]) === 0
      const lockoutInserted = batchChanges(results[7]) > 0
      const updatedAttempt = await loadAttemptContext(
        db,
        attempt.accountId,
        attempt.id
      )

      if (
        lockoutInserted ||
        (updatedAttempt &&
          updatedAttempt.failedLoginCount >=
            CONTINUITY_DEFAULTS.lockoutFailureThreshold)
      ) {
        const incidentRow = await db
          .select({ id: continuityIncidents.id })
          .from(continuityIncidents)
          .where(
            and(
              eq(
                continuityIncidents.migrationVersion,
                CONTINUITY_MIGRATION_VERSION
              ),
              eq(continuityIncidents.incidentClass, 'lockout'),
              eq(continuityIncidents.dedupKey, lockoutDedupKey)
            )
          )
          .get()
        const incidentNumber = incidentRow?.id ?? 0
        if (lockoutInserted && incidentNumber > 0) {
          const alertRow = await db
            .select()
            .from(continuityOwnerAlerts)
            .where(eq(continuityOwnerAlerts.incidentId, incidentNumber))
            .get()
          if (alertRow) {
            await deliverOwnerAlertRow(db, alertRow, {
              alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
              now,
              logEvent: true,
            })
          }
        }
        return {
          ok: true,
          deduplicated: deduplicated && !lockoutInserted,
          attemptStatus: 'failed',
          assignmentOutcome: 'failed',
          verified: false,
          incidentTriggered: lockoutInserted,
          incidentNumber,
          rolloutPaused: true,
          verificationAndRecoveryOpen: true,
        }
      }

      return {
        ok: true,
        deduplicated,
        attemptStatus: updatedAttempt?.status ?? 'verifying',
        assignmentOutcome:
          updatedAttempt?.assignmentOutcome ?? attempt.assignmentOutcome,
        verified: false,
        incidentTriggered: false,
        rolloutPaused: await readRolloutPaused(db),
        verificationAndRecoveryOpen: true,
      }
    }

    if (input.observedKeyEpoch !== attempt.targetKeyEpoch)
      return { ok: false, code: 'epoch_mismatch' }
    if (!input.freshSignIn) return { ok: false, code: 'incomplete_evidence' }

    const [promoteAttempt, promoteAssignment] =
      promoteAttemptToVerifiedStatements(db, attempt, now)
    const results = await db.batch([
      db
        .update(continuityAttempts)
        .set({
          status: 'verifying',
          freshV2LoginStatus: 'passed',
          freshV2LoginAt: sql`COALESCE(${continuityAttempts.freshV2LoginAt}, ${now})`,
          lastObservedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAttempts.id, attempt.id),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`,
            notSeen
          )
        ),
      db
        .update(continuityAssignments)
        .set({
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, attempt.assignmentId),
            eq(continuityAssignments.currentAttemptId, attempt.id),
            liveAttempt,
            notSeen
          )
        ),
      insertObservationIfLive(
        db,
        scopeKey,
        'fresh_v2_login',
        input.dedupKey,
        'passed',
        now,
        attempt.id
      ),
      promoteAttempt,
      promoteAssignment,
    ])

    const promoted = await readAttemptOutcome(db, attempt)
    return {
      ok: true,
      deduplicated: batchChanges(results[2]) === 0,
      attemptStatus: promoted.attemptStatus,
      assignmentOutcome: promoted.assignmentOutcome,
      verified: promoted.verified,
      incidentTriggered: false,
      rolloutPaused: await readRolloutPaused(db),
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/observeFreshV2Login')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Records authentic server-verified clean-device recovery evidence scoped to
 * the current account, attempt, challenge, key epoch, and fresh v2 sign-in
 * with no cached pre-existing keys. Required before any `clean_device_restore`
 * attempt can verify.
 */
export const observeCleanDeviceRecovery = async (
  env: ContinuityEnv,
  input: ObserveCleanDeviceRecoveryInput
): Promise<ObservationResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isAttemptId(input.attemptId) ||
    !isChallengeToken(input.challenge) ||
    !isDedupKey(input.dedupKey) ||
    !isKeyEpoch(input.observedKeyEpoch) ||
    typeof input.noCachedKeysConfirmed !== 'boolean' ||
    typeof input.recoveryProofVerified !== 'boolean' ||
    typeof input.freshV2SignInVerified !== 'boolean' ||
    !isRecoveryMethod(input.recoveryMethod) ||
    (input.failureCode !== undefined && !isReasonCode(input.failureCode))
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const attempt = await loadAttemptContext(
      db,
      input.accountId,
      input.attemptId
    )
    if (!attempt) return { ok: false, code: 'attempt_not_found' }
    if (!timingSafeEqual(input.challenge, attempt.challenge))
      return { ok: false, code: 'invalid_challenge' }
    if (input.observedKeyEpoch !== attempt.targetKeyEpoch)
      return { ok: false, code: 'epoch_mismatch' }

    const prep = await prepareAttemptObservation(
      db,
      input.accountId,
      input.attemptId,
      'clean_device_recovery',
      input.dedupKey,
      now
    )
    if (prep.kind === 'result') return prep.result
    const { scopeKey } = prep
    const notSeen = notSeenObservation(
      scopeKey,
      'clean_device_recovery',
      input.dedupKey
    )
    const liveAttempt = attemptIsLiveSql(attempt.id, now)

    const proofComplete =
      input.noCachedKeysConfirmed &&
      input.recoveryProofVerified &&
      input.freshV2SignInVerified

    if (!proofComplete) {
      await db.batch([
        insertObservationIfLive(
          db,
          scopeKey,
          'clean_device_recovery',
          input.dedupKey,
          'failed',
          now,
          attempt.id
        ),
        db
          .update(continuityAssignments)
          .set({
            outcome: 'failed',
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, attempt.assignmentId),
              eq(continuityAssignments.currentAttemptId, attempt.id),
              sql`${continuityAssignments.outcome} != 'verified'`,
              liveAttempt
            )
          ),
        db
          .update(continuityAttempts)
          .set({
            status: 'failed',
            cleanRecoveryProofStatus: 'failed',
            cleanRecoveryMethod: input.recoveryMethod,
            failureCode:
              input.failureCode ?? 'clean_device_recovery_proof_incomplete',
            lastObservedAt: new Date(now),
            completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`
            )
          ),
      ])
      return { ok: false, code: 'incomplete_evidence' }
    }

    const [promoteAttempt, promoteAssignment] =
      promoteAttemptToVerifiedStatements(db, attempt, now)
    const results = await db.batch([
      db
        .update(continuityAttempts)
        .set({
          status: 'verifying',
          cleanRecoveryProofStatus: 'passed',
          cleanRecoveryMethod: input.recoveryMethod,
          cleanRecoveryVerifiedAt: sql`COALESCE(${continuityAttempts.cleanRecoveryVerifiedAt}, ${now})`,
          lastObservedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAttempts.id, attempt.id),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`,
            notSeen
          )
        ),
      db
        .update(continuityAssignments)
        .set({
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, attempt.assignmentId),
            eq(continuityAssignments.currentAttemptId, attempt.id),
            liveAttempt,
            notSeen
          )
        ),
      insertObservationIfLive(
        db,
        scopeKey,
        'clean_device_recovery',
        input.dedupKey,
        'passed',
        now,
        attempt.id
      ),
      promoteAttempt,
      promoteAssignment,
    ])

    const promoted = await readAttemptOutcome(db, attempt)
    return {
      ok: true,
      deduplicated: batchChanges(results[2]) === 0,
      attemptStatus: promoted.attemptStatus,
      assignmentOutcome: promoted.assignmentOutcome,
      verified: promoted.verified,
      incidentTriggered: false,
      rolloutPaused: await readRolloutPaused(db),
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/observeCleanDeviceRecovery')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Records server-observed revision reads under v2.
 * - Requires exact inventory match (`observedRevisionCount === expectedRevisionCount`),
 *   `expectedRevisionSetMatched`, `generationMatched`, `checksumMatched`, and
 *   `inventoryComplete`.
 * - Legitimate revision identity/count growth (`observed > expected` or
 *   `reconciliationRequired: true`) fails closed with `reconciliation_required`
 *   instead of immediately passing.
 */
export const observeReadRevisions = async (
  env: ContinuityEnv,
  input: ObserveReadRevisionsInput
): Promise<ObservationResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isAttemptId(input.attemptId) ||
    !isDedupKey(input.dedupKey) ||
    !isKeyEpoch(input.observedKeyEpoch) ||
    !Number.isInteger(input.expectedRevisionCount) ||
    input.expectedRevisionCount < 0 ||
    !Number.isInteger(input.observedRevisionCount) ||
    input.observedRevisionCount < 0 ||
    typeof input.expectedRevisionSetMatched !== 'boolean' ||
    typeof input.generationMatched !== 'boolean' ||
    typeof input.checksumMatched !== 'boolean' ||
    typeof input.inventoryComplete !== 'boolean' ||
    (input.failureCode !== undefined && !isReasonCode(input.failureCode))
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const prep = await prepareAttemptObservation(
      db,
      input.accountId,
      input.attemptId,
      'read_revisions',
      input.dedupKey,
      now
    )
    if (prep.kind === 'result') return prep.result
    const { attempt, scopeKey } = prep

    if (input.observedKeyEpoch !== attempt.targetKeyEpoch)
      return { ok: false, code: 'epoch_mismatch' }

    const notSeen = notSeenObservation(scopeKey, 'read_revisions', input.dedupKey)
    const liveAttempt = attemptIsLiveSql(attempt.id, now)

    if (input.preExistingIssue === true) {
      const results = await db.batch([
        insertObservationIfLive(
          db,
          scopeKey,
          'read_revisions',
          input.dedupKey,
          'pre_existing',
          now,
          attempt.id
        ),
        db
          .update(continuityAssignments)
          .set({
            outcome: 'pre_existing_issue',
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, attempt.assignmentId),
              eq(continuityAssignments.currentAttemptId, attempt.id),
              sql`${continuityAssignments.outcome} != 'verified'`,
              liveAttempt
            )
          ),
        db
          .update(continuityAttempts)
          .set({
            status: 'failed',
            readRevisionsStatus: 'failed',
            readRevisionsAt: new Date(now),
            expectedRevisionCount: input.expectedRevisionCount,
            observedRevisionCount: input.observedRevisionCount,
            failureCode: input.failureCode ?? 'pre_existing_issue',
            lastObservedAt: new Date(now),
            completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`
            )
          ),
      ])
      return {
        ok: true,
        deduplicated: batchChanges(results[0]) === 0,
        attemptStatus: 'failed',
        assignmentOutcome: 'pre_existing_issue',
        verified: false,
        incidentTriggered: false,
        rolloutPaused: await readRolloutPaused(db),
        verificationAndRecoveryOpen: true,
      }
    }

    const dataLoss =
      (!input.reconciliationRequired && !input.expectedRevisionSetMatched) ||
      (attempt.hadPriorData &&
        (input.expectedRevisionCount === 0 ||
          input.observedRevisionCount < input.expectedRevisionCount)) ||
      (!attempt.hadPriorData &&
        input.observedRevisionCount < input.expectedRevisionCount)

    const mismatch = !input.checksumMatched || !input.generationMatched

    if (dataLoss || mismatch) {
      const incidentClass: ContinuityIncidentClass = dataLoss
        ? 'data_loss'
        : 'checksum_mismatch'
      const summaryCode =
        input.failureCode ??
        (dataLoss
          ? 'revision_set_data_loss'
          : !input.generationMatched
            ? 'revision_generation_mismatch'
            : 'revision_checksum_mismatch')
      const incident = await recordConfirmedIncidentAtomic({
        db,
        incidentClass,
        summaryCode,
        dedupKey: `${attempt.id}:revisions:${input.dedupKey}`,
        cohortId: attempt.cohortId,
        assignmentId: attempt.assignmentId,
        attemptId: attempt.id,
        platform: attempt.platform,
        appBuild: attempt.appBuild,
        hadPriorData: attempt.hadPriorData,
        now,
        alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
        observation: {
          scopeKey,
          kind: 'read_revisions',
          dedupKey: input.dedupKey,
        },
        attemptFailureSet: {
          readRevisionsStatus: 'failed',
          readRevisionsAt: new Date(now),
          expectedRevisionCount: input.expectedRevisionCount,
          observedRevisionCount: input.observedRevisionCount,
        },
      })
      return {
        ok: true,
        deduplicated: incident.deduplicated,
        attemptStatus: 'failed',
        assignmentOutcome: 'failed',
        verified: false,
        incidentTriggered: !incident.deduplicated,
        incidentNumber: incident.incidentNumber,
        rolloutPaused: true,
        verificationAndRecoveryOpen: true,
      }
    }

    // Legitimate concurrent revision additions or identity changes require
    // explicit reconciliation and re-observation of exact inventory equality.
    if (
      input.reconciliationRequired === true ||
      input.observedRevisionCount !== input.expectedRevisionCount
    ) {
      return { ok: false, code: 'reconciliation_required' }
    }

    if (!input.inventoryComplete) {
      return { ok: false, code: 'incomplete_evidence' }
    }

    const [promoteAttempt, promoteAssignment] =
      promoteAttemptToVerifiedStatements(db, attempt, now)
    const results = await db.batch([
      db
        .update(continuityAttempts)
        .set({
          status: 'verifying',
          readRevisionsStatus: 'passed',
          readRevisionsAt: sql`COALESCE(${continuityAttempts.readRevisionsAt}, ${now})`,
          expectedRevisionCount: input.expectedRevisionCount,
          observedRevisionCount: input.observedRevisionCount,
          lastObservedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAttempts.id, attempt.id),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`,
            notSeen
          )
        ),
      db
        .update(continuityAssignments)
        .set({
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, attempt.assignmentId),
            eq(continuityAssignments.currentAttemptId, attempt.id),
            liveAttempt,
            notSeen
          )
        ),
      insertObservationIfLive(
        db,
        scopeKey,
        'read_revisions',
        input.dedupKey,
        'passed',
        now,
        attempt.id
      ),
      promoteAttempt,
      promoteAssignment,
    ])

    const promoted = await readAttemptOutcome(db, attempt)
    return {
      ok: true,
      deduplicated: batchChanges(results[2]) === 0,
      attemptStatus: promoted.attemptStatus,
      assignmentOutcome: promoted.assignmentOutcome,
      verified: promoted.verified,
      incidentTriggered: false,
      rolloutPaused: await readRolloutPaused(db),
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/observeReadRevisions')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Shared `observeIsolatedProbe` phase-order WHERE clause (`write` -> `read` ->
 * `delete`). When `expectedGeneration` is supplied for `read` or `delete`,
 * also enforces `probe_generation = expectedGeneration` atomically in SQL.
 */
export const probePhaseOrderCondition = (
  phase: ContinuityProbePhase,
  expectedGeneration?: number
) =>
  phase === 'write'
    ? and(
        eq(continuityAttempts.probeWriteStatus, 'pending'),
        eq(continuityAttempts.probeReadStatus, 'pending'),
        eq(continuityAttempts.probeDeleteStatus, 'pending')
      )
    : phase === 'read'
      ? and(
          eq(continuityAttempts.probeWriteStatus, 'passed'),
          eq(continuityAttempts.probeReadStatus, 'pending'),
          eq(continuityAttempts.probeDeleteStatus, 'pending'),
          ...(expectedGeneration !== undefined
            ? [eq(continuityAttempts.probeGeneration, expectedGeneration)]
            : [])
        )
      : and(
          eq(continuityAttempts.probeWriteStatus, 'passed'),
          eq(continuityAttempts.probeReadStatus, 'passed'),
          eq(continuityAttempts.probeDeleteStatus, 'pending'),
          ...(expectedGeneration !== undefined
            ? [eq(continuityAttempts.probeGeneration, expectedGeneration)]
            : [])
        )

/**
 * Shared `EXISTS` predicate mirroring `probePhaseOrderCondition` for guarding
 * observation inserts in the same atomic `db.batch(...)`.
 */
export const probePhaseOrderGuardSql = (
  attemptId: string,
  phase: ContinuityProbePhase,
  expectedGeneration?: number
) =>
  phase === 'write'
    ? sql`EXISTS (
        SELECT 1 FROM ${continuityAttempts}
        WHERE id = ${attemptId}
          AND probe_write_status = 'pending'
          AND probe_read_status = 'pending'
          AND probe_delete_status = 'pending'
      )`
    : phase === 'read'
      ? sql`EXISTS (
          SELECT 1 FROM ${continuityAttempts}
          WHERE id = ${attemptId}
            AND probe_write_status = 'passed'
            AND probe_read_status = 'pending'
            AND probe_delete_status = 'pending'
            ${
              expectedGeneration !== undefined
                ? sql`AND probe_generation = ${expectedGeneration}`
                : sql``
            }
        )`
      : sql`EXISTS (
          SELECT 1 FROM ${continuityAttempts}
          WHERE id = ${attemptId}
            AND probe_write_status = 'passed'
            AND probe_read_status = 'passed'
            AND probe_delete_status = 'pending'
            ${
              expectedGeneration !== undefined
                ? sql`AND probe_generation = ${expectedGeneration}`
                : sql``
            }
        )`

/**
 * Records a server-observed isolated probe phase (`write` -> `read` -> `delete`)
 * tracked on the SAME opaque `probeObjectToken` in strict order, verifying
 * checksum and generation parity on `read` and confirmed cleanup on `delete`.
 */
export const observeIsolatedProbe = async (
  env: ContinuityEnv,
  input: ObserveIsolatedProbeInput
): Promise<ObservationResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isAttemptId(input.attemptId) ||
    !isProbeObjectToken(input.probeObjectToken) ||
    !isDedupKey(input.dedupKey) ||
    !isKeyEpoch(input.observedKeyEpoch) ||
    !isProbePhase(input.phase) ||
    (input.outcome !== 'passed' && input.outcome !== 'failed') ||
    (input.failureCode !== undefined && !isReasonCode(input.failureCode))
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)
  const kind: ContinuityObservationKind =
    input.phase === 'write'
      ? 'probe_write'
      : input.phase === 'read'
        ? 'probe_read'
        : 'probe_delete'
  const phaseField = (status: 'passed' | 'failed') =>
    input.phase === 'write'
      ? { probeWriteStatus: status }
      : input.phase === 'read'
        ? { probeReadStatus: status }
        : { probeDeleteStatus: status }

  try {
    const attemptRow = await loadAttemptContext(
      db,
      input.accountId,
      input.attemptId
    )
    if (!attemptRow) return { ok: false, code: 'attempt_not_found' }
    if (!timingSafeEqual(input.probeObjectToken, attemptRow.probeObjectToken))
      return { ok: false, code: 'probe_object_mismatch' }
    if (input.observedKeyEpoch !== attemptRow.targetKeyEpoch)
      return { ok: false, code: 'epoch_mismatch' }

    const prep = await prepareAttemptObservation(
      db,
      input.accountId,
      input.attemptId,
      kind,
      input.dedupKey,
      now
    )
    if (prep.kind === 'result') return prep.result
    const { attempt, scopeKey } = prep

    if (
      input.phase === 'write' &&
      (attempt.probeWriteStatus !== 'pending' ||
        attempt.probeReadStatus !== 'pending' ||
        attempt.probeDeleteStatus !== 'pending')
    ) {
      return { ok: false, code: 'probe_out_of_order' }
    }
    if (
      input.phase === 'read' &&
      (attempt.probeWriteStatus !== 'passed' ||
        attempt.probeReadStatus !== 'pending' ||
        attempt.probeDeleteStatus !== 'pending')
    ) {
      return { ok: false, code: 'probe_out_of_order' }
    }
    if (
      input.phase === 'delete' &&
      (attempt.probeWriteStatus !== 'passed' ||
        attempt.probeReadStatus !== 'passed' ||
        attempt.probeDeleteStatus !== 'pending')
    ) {
      return { ok: false, code: 'probe_out_of_order' }
    }

    if (input.permissionDenied === true) {
      const incident = await recordConfirmedIncidentAtomic({
        db,
        incidentClass: 'permission_regression',
        summaryCode: input.failureCode ?? `probe_${input.phase}_permission_denied`,
        dedupKey: `${attempt.id}:probe_perm:${input.phase}:${input.dedupKey}`,
        cohortId: attempt.cohortId,
        assignmentId: attempt.assignmentId,
        attemptId: attempt.id,
        platform: attempt.platform,
        appBuild: attempt.appBuild,
        hadPriorData: attempt.hadPriorData,
        now,
        alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
        observation: { scopeKey, kind, dedupKey: input.dedupKey },
        attemptFailureSet: phaseField('failed'),
      })
      return {
        ok: true,
        deduplicated: incident.deduplicated,
        attemptStatus: 'failed',
        assignmentOutcome: 'failed',
        verified: false,
        incidentTriggered: !incident.deduplicated,
        incidentNumber: incident.incidentNumber,
        rolloutPaused: true,
        verificationAndRecoveryOpen: true,
      }
    }

    if (input.phase === 'read') {
      const generationProvided = input.objectGeneration !== undefined
      const generationMismatch =
        input.outcome === 'passed'
          ? !isPositiveGeneration(input.objectGeneration) ||
            attempt.probeGeneration == null ||
            input.objectGeneration !== attempt.probeGeneration
          : generationProvided &&
            (!isPositiveGeneration(input.objectGeneration) ||
              attempt.probeGeneration == null ||
              input.objectGeneration !== attempt.probeGeneration)
      const checksumMismatch =
        input.checksumMatched === false ||
        (input.outcome === 'passed' && input.checksumMatched !== true)
      if (checksumMismatch || generationMismatch) {
        const incident = await recordConfirmedIncidentAtomic({
          db,
          incidentClass: 'checksum_mismatch',
          summaryCode:
            input.failureCode ??
            (generationMismatch
              ? 'probe_read_generation_mismatch'
              : 'probe_read_checksum_mismatch'),
          dedupKey: `${attempt.id}:probe_mismatch:${input.dedupKey}`,
          cohortId: attempt.cohortId,
          assignmentId: attempt.assignmentId,
          attemptId: attempt.id,
          platform: attempt.platform,
          appBuild: attempt.appBuild,
          hadPriorData: attempt.hadPriorData,
          now,
          alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
          observation: { scopeKey, kind, dedupKey: input.dedupKey },
          attemptFailureSet: { probeReadStatus: 'failed' },
        })
        return {
          ok: true,
          deduplicated: incident.deduplicated,
          attemptStatus: 'failed',
          assignmentOutcome: 'failed',
          verified: false,
          incidentTriggered: !incident.deduplicated,
          incidentNumber: incident.incidentNumber,
          rolloutPaused: true,
          verificationAndRecoveryOpen: true,
        }
      }
    }

    if (input.phase === 'write' && input.outcome === 'passed') {
      if (!isPositiveGeneration(input.objectGeneration)) {
        return { ok: false, code: 'invalid_input' }
      }
    }

    if (
      input.phase === 'delete' &&
      input.outcome === 'passed' &&
      input.cleanupConfirmed !== true
    ) {
      return { ok: false, code: 'probe_cleanup_incomplete' }
    }

    const notSeen = notSeenObservation(scopeKey, kind, input.dedupKey)
    const liveAttempt = attemptIsLiveSql(attempt.id, now)

    if (input.outcome === 'failed') {
      const results = await db.batch([
        insertObservationIfLive(
          db,
          scopeKey,
          kind,
          input.dedupKey,
          'failed',
          now,
          attempt.id
        ),
        db
          .update(continuityAssignments)
          .set({
            outcome: 'failed',
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, attempt.assignmentId),
              eq(continuityAssignments.currentAttemptId, attempt.id),
              sql`${continuityAssignments.outcome} != 'verified'`,
              liveAttempt
            )
          ),
        db
          .update(continuityAttempts)
          .set({
            status: 'failed',
            ...phaseField('failed'),
            failureCode: input.failureCode ?? `probe_${input.phase}_failed`,
            lastObservedAt: new Date(now),
            completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`
            )
          ),
      ])
      return {
        ok: true,
        deduplicated: batchChanges(results[0]) === 0,
        attemptStatus: 'failed',
        assignmentOutcome: 'failed',
        verified: false,
        incidentTriggered: false,
        rolloutPaused: await readRolloutPaused(db),
        verificationAndRecoveryOpen: true,
      }
    }

    const orderCondition = probePhaseOrderCondition(input.phase)
    const orderGuardSql = probePhaseOrderGuardSql(attempt.id, input.phase)

    const [promoteAttempt, promoteAssignment] =
      promoteAttemptToVerifiedStatements(db, attempt, now)
    const results = await db.batch([
      insertObservationIfLive(
        db,
        scopeKey,
        kind,
        input.dedupKey,
        'passed',
        now,
        attempt.id,
        orderGuardSql
      ),
      db
        .update(continuityAttempts)
        .set({
          status: 'verifying',
          ...phaseField('passed'),
          ...(input.phase === 'write'
            ? { probeGeneration: input.objectGeneration }
            : {}),
          ...(input.phase === 'delete'
            ? {
                probeCompletedAt: sql`COALESCE(${continuityAttempts.probeCompletedAt}, ${now})`,
              }
            : {}),
          lastObservedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAttempts.id, attempt.id),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`,
            orderCondition
          )
        ),
      db
        .update(continuityAssignments)
        .set({
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, attempt.assignmentId),
            eq(continuityAssignments.currentAttemptId, attempt.id),
            liveAttempt
          )
        ),
      promoteAttempt,
      promoteAssignment,
    ])

    if (batchChanges(results[1]) === 0) {
      if (await hasObservation(db, scopeKey, kind, input.dedupKey)) {
        const promoted = await readAttemptOutcome(db, attempt)
        return {
          ok: true,
          deduplicated: true,
          attemptStatus: promoted.attemptStatus,
          assignmentOutcome: promoted.assignmentOutcome,
          verified: promoted.verified,
          incidentTriggered: false,
          rolloutPaused: await readRolloutPaused(db),
          verificationAndRecoveryOpen: true,
        }
      }
      return { ok: false, code: 'probe_out_of_order' }
    }

    const promoted = await readAttemptOutcome(db, attempt)
    return {
      ok: true,
      deduplicated: batchChanges(results[0]) === 0,
      attemptStatus: promoted.attemptStatus,
      assignmentOutcome: promoted.assignmentOutcome,
      verified: promoted.verified,
      incidentTriggered: false,
      rolloutPaused: await readRolloutPaused(db),
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/observeIsolatedProbe')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Records server-observed membership & permission parity.
 * Never infers coverage from equal counts alone: requires
 * `expectedMemberSetMatched`, `generationMatched`, `permissionSetMatched`, and
 * `coverageComplete` alongside matching `observedKeyEpoch`.
 */
export const observeMembershipCheck = async (
  env: ContinuityEnv,
  input: ObserveMembershipCheckInput
): Promise<ObservationResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isAttemptId(input.attemptId) ||
    !isDedupKey(input.dedupKey) ||
    !isKeyEpoch(input.observedKeyEpoch) ||
    !Number.isInteger(input.expectedMembershipCount) ||
    input.expectedMembershipCount < 0 ||
    !Number.isInteger(input.observedMembershipCount) ||
    input.observedMembershipCount < 0 ||
    typeof input.expectedMemberSetMatched !== 'boolean' ||
    typeof input.generationMatched !== 'boolean' ||
    typeof input.permissionSetMatched !== 'boolean' ||
    typeof input.coverageComplete !== 'boolean' ||
    (input.failureCode !== undefined && !isReasonCode(input.failureCode))
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const prep = await prepareAttemptObservation(
      db,
      input.accountId,
      input.attemptId,
      'membership',
      input.dedupKey,
      now
    )
    if (prep.kind === 'result') return prep.result
    const { attempt, scopeKey } = prep

    if (input.observedKeyEpoch !== attempt.targetKeyEpoch)
      return { ok: false, code: 'epoch_mismatch' }

    const permissionRegressed =
      input.permissionRegression === true || !input.permissionSetMatched
    const membershipLost =
      input.membershipLossConfirmed === true ||
      !input.expectedMemberSetMatched ||
      input.observedMembershipCount < input.expectedMembershipCount
    const generationMismatch = !input.generationMatched

    if (permissionRegressed || membershipLost || generationMismatch) {
      const incidentClass: ContinuityIncidentClass = permissionRegressed
        ? 'permission_regression'
        : membershipLost
          ? 'data_loss'
          : 'checksum_mismatch'
      const summaryCode =
        input.failureCode ??
        (permissionRegressed
          ? 'membership_permission_regression'
          : membershipLost
            ? 'membership_set_data_loss'
            : 'membership_generation_mismatch')
      const incident = await recordConfirmedIncidentAtomic({
        db,
        incidentClass,
        summaryCode,
        dedupKey: `${attempt.id}:membership:${input.dedupKey}`,
        cohortId: attempt.cohortId,
        assignmentId: attempt.assignmentId,
        attemptId: attempt.id,
        platform: attempt.platform,
        appBuild: attempt.appBuild,
        hadPriorData: attempt.hadPriorData,
        now,
        alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
        observation: {
          scopeKey,
          kind: 'membership',
          dedupKey: input.dedupKey,
        },
        attemptFailureSet: {
          membershipStatus: 'failed',
          membershipCheckedAt: new Date(now),
          expectedMembershipCount: input.expectedMembershipCount,
          observedMembershipCount: input.observedMembershipCount,
        },
      })
      return {
        ok: true,
        deduplicated: incident.deduplicated,
        attemptStatus: 'failed',
        assignmentOutcome: 'failed',
        verified: false,
        incidentTriggered: !incident.deduplicated,
        incidentNumber: incident.incidentNumber,
        rolloutPaused: true,
        verificationAndRecoveryOpen: true,
      }
    }

    if (input.observedMembershipCount !== input.expectedMembershipCount) {
      return { ok: false, code: 'reconciliation_required' }
    }

    if (!input.coverageComplete) {
      return { ok: false, code: 'incomplete_evidence' }
    }

    const notSeen = notSeenObservation(scopeKey, 'membership', input.dedupKey)
    const liveAttempt = attemptIsLiveSql(attempt.id, now)
    const [promoteAttempt, promoteAssignment] =
      promoteAttemptToVerifiedStatements(db, attempt, now)
    const results = await db.batch([
      db
        .update(continuityAttempts)
        .set({
          status: 'verifying',
          membershipStatus: 'passed',
          membershipCheckedAt: sql`COALESCE(${continuityAttempts.membershipCheckedAt}, ${now})`,
          expectedMembershipCount: input.expectedMembershipCount,
          observedMembershipCount: input.observedMembershipCount,
          lastObservedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAttempts.id, attempt.id),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`,
            notSeen
          )
        ),
      db
        .update(continuityAssignments)
        .set({
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, attempt.assignmentId),
            eq(continuityAssignments.currentAttemptId, attempt.id),
            liveAttempt,
            notSeen
          )
        ),
      insertObservationIfLive(
        db,
        scopeKey,
        'membership',
        input.dedupKey,
        'passed',
        now,
        attempt.id
      ),
      promoteAttempt,
      promoteAssignment,
    ])

    const promoted = await readAttemptOutcome(db, attempt)
    return {
      ok: true,
      deduplicated: batchChanges(results[2]) === 0,
      attemptStatus: promoted.attemptStatus,
      assignmentOutcome: promoted.assignmentOutcome,
      verified: promoted.verified,
      incidentTriggered: false,
      rolloutPaused: await readRolloutPaused(db),
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/observeMembershipCheck')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Records a client-submitted verification result bound to the current attempt,
 * server-issued challenge nonce, and target key epoch.
 *
 * Never trusts client success alone: `outcome: 'passed'` promotes to `verified`
 * solely when every server-side observation (including `clean_device_recovery`
 * for `clean_device_restore`) has also independently passed.
 */
export const recordClientVerificationResult = async (
  env: ContinuityEnv,
  input: RecordClientVerificationResultInput
): Promise<ObservationResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isAttemptId(input.attemptId) ||
    !isChallengeToken(input.challenge) ||
    !isDedupKey(input.dedupKey) ||
    !isKeyEpoch(input.observedKeyEpoch) ||
    (input.outcome !== 'passed' && input.outcome !== 'failed') ||
    (input.failureCode !== undefined && !isReasonCode(input.failureCode))
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const attempt = await loadAttemptContext(
      db,
      input.accountId,
      input.attemptId
    )
    if (!attempt) return { ok: false, code: 'attempt_not_found' }
    if (!timingSafeEqual(input.challenge, attempt.challenge))
      return { ok: false, code: 'invalid_challenge' }
    if (input.observedKeyEpoch !== attempt.targetKeyEpoch)
      return { ok: false, code: 'epoch_mismatch' }

    const prep = await prepareAttemptObservation(
      db,
      input.accountId,
      input.attemptId,
      'client_result',
      input.dedupKey,
      now
    )
    if (prep.kind === 'result') return prep.result
    const { scopeKey } = prep
    const notSeen = notSeenObservation(scopeKey, 'client_result', input.dedupKey)
    const liveAttempt = attemptIsLiveSql(attempt.id, now)

    if (input.outcome === 'failed') {
      const results = await db.batch([
        insertObservationIfLive(
          db,
          scopeKey,
          'client_result',
          input.dedupKey,
          'failed',
          now,
          attempt.id
        ),
        db
          .update(continuityAssignments)
          .set({
            outcome: 'failed',
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, attempt.assignmentId),
              eq(continuityAssignments.currentAttemptId, attempt.id),
              sql`${continuityAssignments.outcome} != 'verified'`,
              liveAttempt
            )
          ),
        db
          .update(continuityAttempts)
          .set({
            status: 'failed',
            clientResultStatus: 'failed',
            clientResultAt: new Date(now),
            failureCode: input.failureCode ?? 'client_verification_failed',
            lastObservedAt: new Date(now),
            completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`
            )
          ),
      ])
      return {
        ok: true,
        deduplicated: batchChanges(results[0]) === 0,
        attemptStatus: 'failed',
        assignmentOutcome: 'failed',
        verified: false,
        incidentTriggered: false,
        rolloutPaused: await readRolloutPaused(db),
        verificationAndRecoveryOpen: true,
      }
    }

    const [promoteAttempt, promoteAssignment] =
      promoteAttemptToVerifiedStatements(db, attempt, now)
    const results = await db.batch([
      db
        .update(continuityAttempts)
        .set({
          status: 'verifying',
          clientResultStatus: 'passed',
          clientResultAt: sql`COALESCE(${continuityAttempts.clientResultAt}, ${now})`,
          lastObservedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAttempts.id, attempt.id),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`,
            notSeen
          )
        ),
      db
        .update(continuityAssignments)
        .set({
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, attempt.assignmentId),
            eq(continuityAssignments.currentAttemptId, attempt.id),
            liveAttempt,
            notSeen
          )
        ),
      insertObservationIfLive(
        db,
        scopeKey,
        'client_result',
        input.dedupKey,
        'passed',
        now,
        attempt.id
      ),
      promoteAttempt,
      promoteAssignment,
    ])

    const promoted = await readAttemptOutcome(db, attempt)
    return {
      ok: true,
      deduplicated: batchChanges(results[2]) === 0,
      attemptStatus: promoted.attemptStatus,
      assignmentOutcome: promoted.assignmentOutcome,
      verified: promoted.verified,
      incidentTriggered: false,
      rolloutPaused: await readRolloutPaused(db),
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/recordClientVerificationResult')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Directly records a server-confirmed severe incident (loss, mismatch, lockout,
 * permission regression, or accepted downgrade), atomically pausing all new
 * migration starts and durably queuing a sanitized owner alert while keeping
 * verification and recovery open.
 */
export const recordConfirmedIncident = async (
  env: ContinuityEnv,
  input: RecordConfirmedIncidentInput
): Promise<RecordConfirmedIncidentResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (
    !isIncidentClass(input.incidentClass) ||
    !isReasonCode(input.summaryCode) ||
    !isDedupKey(input.dedupKey)
  ) {
    return { ok: false, code: 'invalid_input' }
  }
  if (input.accountId !== undefined && !isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_input' }
  if (input.attemptId !== undefined && !isAttemptId(input.attemptId))
    return { ok: false, code: 'invalid_input' }
  if (input.cohortId !== undefined && !isCohortId(input.cohortId))
    return { ok: false, code: 'invalid_input' }
  if (input.platform !== undefined && !isContinuityPlatform(input.platform))
    return { ok: false, code: 'invalid_input' }
  if (input.appBuild !== undefined && !isAppBuild(input.appBuild))
    return { ok: false, code: 'invalid_input' }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    let assignmentId: number | null = null
    let cohortId = input.cohortId ?? 'unscoped'
    let platform: ContinuityPlatform = input.platform ?? 'dev'
    let appBuild = input.appBuild ?? '0.0.0'
    let hadPriorData = input.hadPriorData ?? true
    let attemptId: string | null = input.attemptId ?? null

    if (attemptId !== null) {
      const attempt = await db
        .select({
          assignmentId: continuityAttempts.assignmentId,
          cohortId: continuityAttempts.cohortId,
          platform: continuityAttempts.platform,
          appBuild: continuityAttempts.appBuild,
          hadPriorData: continuityAttempts.hadPriorData,
        })
        .from(continuityAttempts)
        .innerJoin(
          continuityAssignments,
          and(
            eq(continuityAssignments.id, continuityAttempts.assignmentId),
            eq(continuityAssignments.accountId, continuityAttempts.accountId),
            eq(continuityAssignments.cohortId, continuityAttempts.cohortId),
            eq(continuityAssignments.migrationVersion, CONTINUITY_MIGRATION_VERSION)
          )
        )
        .where(
          and(
            eq(continuityAttempts.id, attemptId),
            eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION),
            input.accountId === undefined
              ? undefined
              : eq(continuityAttempts.accountId, input.accountId)
          )
        )
        .get()
      if (attempt) {
        assignmentId = attempt.assignmentId
        cohortId = attempt.cohortId
        platform = attempt.platform
        appBuild = attempt.appBuild
        hadPriorData = attempt.hadPriorData
      } else {
        // Keep the global pause without attributing an unresolved attempt to
        // a caller-supplied cohort or changing an unrelated assignment.
        attemptId = null
        cohortId = 'unscoped'
      }
    } else if (input.accountId) {
      const assignment = await db
        .select({
          id: continuityAssignments.id,
          cohortId: continuityAssignments.cohortId,
          platform: continuityAssignments.platform,
          appBuild: continuityAssignments.appBuild,
          priorData: continuityAssignments.priorData,
        })
        .from(continuityAssignments)
        .where(
          and(
            eq(continuityAssignments.accountId, input.accountId),
            eq(
              continuityAssignments.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            )
          )
        )
        .get()
      if (assignment) {
        assignmentId = assignment.id
        cohortId = assignment.cohortId
        platform = assignment.platform
        appBuild = assignment.appBuild
        hadPriorData = assignment.priorData
      }
    }

    const result = await recordConfirmedIncidentAtomic({
      db,
      incidentClass: input.incidentClass,
      summaryCode: input.summaryCode,
      dedupKey: input.dedupKey,
      cohortId,
      assignmentId,
      attemptId,
      platform,
      appBuild,
      hadPriorData,
      now,
      alertSink: input.alertSink ?? configuredOwnerAlertSink(env),
    })

    return {
      ok: true,
      deduplicated: result.deduplicated,
      incidentNumber: result.incidentNumber,
      rolloutStatus: 'paused',
      stickyIncidentTotal: result.stickyIncidentTotal,
      alert: result.alert,
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/recordConfirmedIncident')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Transitions all in-flight attempts past `deadlineAt` to `timed_out` and marks
 * their in-progress assignments as `stalled`. Safe to call repeatedly.
 */
export const sweepTimedOutAttempts = async (
  env: ContinuityEnv,
  options: { now?: number } = {}
): Promise<
  | { ok: true; timedOutAttempts: number; stalledAssignments: number }
  | { ok: false; code: 'db_unavailable' | 'guard_error' }
> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const now = options.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const results = await db.batch([
      db
        .update(continuityAssignments)
        .set({
          timedOutAttemptCount: sql`${continuityAssignments.timedOutAttemptCount} + (
            SELECT COUNT(*) FROM ${continuityAttempts} t
            WHERE t.assignment_id = ${continuityAssignments.id}
              AND t.status IN ('started', 'verifying')
              AND t.deadline_at <= ${now}
          )`,
          outcome: sql`CASE WHEN ${continuityAssignments.outcome} = 'in_progress' THEN 'stalled' ELSE ${continuityAssignments.outcome} END`,
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          sql`EXISTS (
            SELECT 1 FROM ${continuityAttempts} t
            WHERE t.assignment_id = ${continuityAssignments.id}
              AND t.status IN ('started', 'verifying')
              AND t.deadline_at <= ${now}
          )`
        ),
      db
        .update(continuityAttempts)
        .set({
          status: 'timed_out',
          failureCode: sql`COALESCE(${continuityAttempts.failureCode}, 'attempt_timed_out')`,
          completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
        })
        .where(
          and(
            inArray(continuityAttempts.status, ['started', 'verifying']),
            lte(continuityAttempts.deadlineAt, new Date(now))
          )
        ),
    ])

    return {
      ok: true,
      stalledAssignments: batchChanges(results[0]),
      timedOutAttempts: batchChanges(results[1]),
    }
  } catch (error) {
    captureFailure(error, 'continuity/sweepTimedOutAttempts')
    return { ok: false, code: 'guard_error' }
  }
}
