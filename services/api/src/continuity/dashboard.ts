import { configuredOwnerAlertSink } from './alerts'
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import {
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  emptyStickyIncidentsByClass,
  type ContinuityAssignmentOutcome,
  type ContinuityCohortStatus,
  type ContinuityCohortSummary,
  type ContinuityDashboard,
  type ContinuityDeviceMode,
  type ContinuityEnv,
  type ContinuityIncidentClass,
  type ContinuityMetricsBucket,
  type ContinuityPauseReason,
  type ContinuityPlatform,
  type ContinuityRolloutStatus,
  type ExpansionGateStatus,
  type ResumeGateStatus,
  type SanitizedIncidentRecord,
  type SanitizedOwnerAlertRecord,
} from './contracts'
import { continuityDb, type ContinuityDb } from './guard'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityIncidents,
  continuityOwnerAlerts,
  continuityRemediations,
  continuityRolloutState,
} from './schema'

/**
 * Aggregate continuity dashboard, expansion-gate evaluation, and post-incident
 * resume-gate evaluation.
 *
 * Strictly zero-PII: never selects or emits account ids, attempt ids, session
 * ids, challenges, probe object tokens, deduplication keys, content, or
 * fingerprints.
 *
 * Canary invariants:
 * - Only explicitly designated `isCanary === true` assignments in ENROLLED
 *   (`active` / `completed`) cohorts with `priorData === true` that complete
 *   `clean_device_restore` with verified clean-device recovery proof satisfy
 *   expansion and post-remediation canary gates.
 * - `totals`, `byBuild`, `byPlatform`, and `byCohortBuildPlatform` share the
 *   exact same enrolled cohort scope (or explicit `cohortId` filter).
 */

export interface AssignmentAggregateRow {
  assignmentId: number
  cohortId: string
  cohortStatus: ContinuityCohortStatus
  cohortActivatedAt: number | null
  priorData: boolean
  isCanary: boolean
  platform: ContinuityPlatform
  /** Frozen cohort assignment build. */
  appBuild: string
  /** Latest observed attempt build (if started). */
  currentAppBuild: string | null
  /** Build on which this assignment last verified. */
  verifiedAppBuild: string | null
  outcome: ContinuityAssignmentOutcome
  verifiedDeviceMode: ContinuityDeviceMode | null
  verifiedAfterRetry: boolean | null
  failedStartCount: number
  failedLoginCount: number
  timedOutAttemptCount: number
  hadIncident: boolean
  assignedAt: number
  firstStartedAt: number | null
  lastActivityAt: number | null
  verifiedAt: number | null
  currentAttemptDeadlineAt: number | null
  currentAttemptStatus: string | null
}

export interface VerifiedAttemptSummaryRow {
  assignmentId: number
  isCanary: boolean
  cohortId: string
  cohortStatus: ContinuityCohortStatus
  platform: ContinuityPlatform
  appBuild: string
  appBuildSortKey: string
  deviceMode: ContinuityDeviceMode
  hadPriorData: boolean
  cleanRecoveryProofPassed: boolean
  startedAt: number
  completedAt: number
  remediationWatermark: number
}

export interface IncidentAggregateRow {
  id: number
  incidentClass: ContinuityIncidentClass
  summaryCode: string
  cohortId: string
  assignmentId: number | null
  platform: ContinuityPlatform
  appBuild: string
  hadPriorData: boolean
  triggeredPause: boolean
  createdAt: number
  acknowledgedAt: number | null
  acknowledgedCode: string | null
  remediationId: number | null
  remediatedAt: number | null
  remediationCode: string | null
  fixedAppBuild: string | null
  fixedAppBuildSortKey: string | null
}

export const effectiveOutcome = (
  row: Pick<
    AssignmentAggregateRow,
    | 'outcome'
    | 'currentAttemptStatus'
    | 'currentAttemptDeadlineAt'
    | 'lastActivityAt'
    | 'firstStartedAt'
  >,
  now: number,
  stalledThresholdMs: number
): ContinuityAssignmentOutcome => {
  if (row.outcome !== 'in_progress') return row.outcome
  if (
    row.currentAttemptStatus === 'timed_out' ||
    (row.currentAttemptDeadlineAt != null && row.currentAttemptDeadlineAt <= now)
  ) {
    return 'stalled'
  }
  const reference = row.lastActivityAt ?? row.firstStartedAt
  if (reference != null && now - reference >= stalledThresholdMs) {
    return 'stalled'
  }
  return 'in_progress'
}

const pendingAnchorTime = (row: AssignmentAggregateRow): number =>
  row.firstStartedAt ?? row.cohortActivatedAt ?? row.assignedAt

const buildMetricsBucket = (
  assignments: readonly AssignmentAggregateRow[],
  incidents: readonly IncidentAggregateRow[],
  population: {
    eligibleWithDataPopulation: number | null
    eligibleNoDataPopulation: number | null
  } | null,
  now: number,
  stalledThresholdMs: number
): ContinuityMetricsBucket => {
  let assignedWithData = 0
  let assignedNoData = 0
  let verifiedWithData = 0
  let verifiedNoData = 0
  let cleanDeviceRestoreVerifiedWithDataCount = 0
  let returningDeviceVerifiedWithDataCount = 0
  let cleanDeviceRestoreVerifiedNoDataCount = 0
  let returningDeviceVerifiedNoDataCount = 0
  let firstPassVerifiedCount = 0
  let retriedVerifiedCount = 0
  let notStartedCount = 0
  let startFailedCount = 0
  let totalFailedStarts = 0
  let inProgressCount = 0
  let stalledCount = 0
  let failedCount = 0
  let preExistingCount = 0
  let failedLoginTotal = 0
  let timedOutAttemptTotal = 0
  let oldestPendingAt: number | null = null

  for (const row of assignments) {
    if (row.priorData) assignedWithData++
    else assignedNoData++
    totalFailedStarts += row.failedStartCount
    failedLoginTotal += row.failedLoginCount
    timedOutAttemptTotal += row.timedOutAttemptCount

    const outcome = effectiveOutcome(row, now, stalledThresholdMs)
    switch (outcome) {
      case 'verified':
        if (row.verifiedAfterRetry) retriedVerifiedCount++
        else firstPassVerifiedCount++
        if (row.priorData) {
          verifiedWithData++
          if (row.verifiedDeviceMode === 'clean_device_restore')
            cleanDeviceRestoreVerifiedWithDataCount++
          else returningDeviceVerifiedWithDataCount++
        } else {
          verifiedNoData++
          if (row.verifiedDeviceMode === 'clean_device_restore')
            cleanDeviceRestoreVerifiedNoDataCount++
          else returningDeviceVerifiedNoDataCount++
        }
        break
      case 'not_started':
        notStartedCount++
        break
      case 'start_failed':
        startFailedCount++
        break
      case 'in_progress':
        inProgressCount++
        break
      case 'stalled':
        stalledCount++
        break
      case 'failed':
        failedCount++
        break
      case 'pre_existing_issue':
        preExistingCount++
        break
    }

    if (
      outcome === 'not_started' ||
      outcome === 'start_failed' ||
      outcome === 'in_progress' ||
      outcome === 'stalled'
    ) {
      const anchor = pendingAnchorTime(row)
      if (oldestPendingAt == null || anchor < oldestPendingAt) {
        oldestPendingAt = anchor
      }
    }
  }

  const assignedTotal = assignedWithData + assignedNoData
  const verifiedTotal = verifiedWithData + verifiedNoData
  const cleanDeviceRestoreVerifiedCount =
    cleanDeviceRestoreVerifiedWithDataCount +
    cleanDeviceRestoreVerifiedNoDataCount
  const returningDeviceVerifiedCount =
    returningDeviceVerifiedWithDataCount + returningDeviceVerifiedNoDataCount
  const missingCount = notStartedCount + startFailedCount
  const pendingCount = missingCount + inProgressCount + stalledCount

  const stickyIncidentsByClass = emptyStickyIncidentsByClass()
  for (const incident of incidents) {
    stickyIncidentsByClass[incident.incidentClass]++
  }

  const eligibleWithDataPopulation =
    population?.eligibleWithDataPopulation ?? null
  const eligibleNoDataPopulation = population?.eligibleNoDataPopulation ?? null

  return {
    eligibleWithDataPopulation,
    eligibleNoDataPopulation,
    assignedTotal,
    coverageRate:
      eligibleWithDataPopulation != null && eligibleWithDataPopulation > 0
        ? verifiedWithData / eligibleWithDataPopulation
        : null,
    assignedWithData,
    assignedNoData,
    verifiedTotal,
    verifiedWithData,
    verifiedNoData,
    verifiedWithDataRate:
      assignedWithData > 0 ? verifiedWithData / assignedWithData : null,
    verifiedNoDataRate:
      assignedNoData > 0 ? verifiedNoData / assignedNoData : null,
    verifiedOverallRate:
      assignedTotal > 0 ? verifiedTotal / assignedTotal : null,
    cleanDeviceRestoreVerifiedCount,
    returningDeviceVerifiedCount,
    cleanDeviceRestoreVerifiedWithDataCount,
    returningDeviceVerifiedWithDataCount,
    cleanDeviceRestoreVerifiedNoDataCount,
    returningDeviceVerifiedNoDataCount,
    firstPassVerifiedCount,
    retriedVerifiedCount,
    notStartedCount,
    startFailedCount,
    totalFailedStarts,
    inProgressCount,
    stalledCount,
    missingCount,
    pendingCount,
    failedCount,
    preExistingCount,
    failedLoginTotal,
    timedOutAttemptTotal,
    oldestPendingAt,
    oldestPendingAgeMs:
      oldestPendingAt != null ? Math.max(0, now - oldestPendingAt) : null,
    stickyIncidentTotal: incidents.length,
    stickyIncidentsByClass,
  }
}

export const loadDashboardInputs = async (db: ContinuityDb) => {
  const [
    stateRow,
    cohortRows,
    assignmentRows,
    verifiedAttemptRows,
    incidentRows,
    remediationRows,
    alertRows,
  ] = await Promise.all([
    db
      .select()
      .from(continuityRolloutState)
      .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
      .get(),
    db
      .select()
      .from(continuityCohorts)
      .orderBy(
        sql`CASE WHEN ${continuityCohorts.stageOrder} IS NULL THEN 1 ELSE 0 END`,
        asc(continuityCohorts.stageOrder),
        asc(continuityCohorts.createdAt)
      )
      .all(),
    db
      .select({
        assignmentId: continuityAssignments.id,
        cohortId: continuityAssignments.cohortId,
        cohortStatus: continuityCohorts.status,
        cohortActivatedAt: continuityCohorts.activatedAt,
        priorData: continuityAssignments.priorData,
        isCanary: continuityAssignments.isCanary,
        platform: continuityAssignments.platform,
        appBuild: continuityAssignments.appBuild,
        currentAppBuild: continuityAssignments.currentAppBuild,
        verifiedAppBuild: continuityAssignments.verifiedAppBuild,
        outcome: continuityAssignments.outcome,
        verifiedDeviceMode: continuityAssignments.verifiedDeviceMode,
        verifiedAfterRetry: continuityAssignments.verifiedAfterRetry,
        failedStartCount: continuityAssignments.failedStartCount,
        failedLoginCount: continuityAssignments.failedLoginCount,
        timedOutAttemptCount: continuityAssignments.timedOutAttemptCount,
        hadIncident: continuityAssignments.hadIncident,
        assignedAt: continuityAssignments.assignedAt,
        firstStartedAt: continuityAssignments.firstStartedAt,
        lastActivityAt: continuityAssignments.lastActivityAt,
        verifiedAt: continuityAssignments.verifiedAt,
        currentAttemptDeadlineAt: continuityAttempts.deadlineAt,
        currentAttemptStatus: continuityAttempts.status,
      })
      .from(continuityAssignments)
      .innerJoin(
        continuityCohorts,
        eq(continuityCohorts.cohortId, continuityAssignments.cohortId)
      )
      .leftJoin(
        continuityAttempts,
        eq(continuityAttempts.id, continuityAssignments.currentAttemptId)
      )
      .where(
        eq(continuityAssignments.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
      .all(),
    db
      .select({
        assignmentId: continuityAttempts.assignmentId,
        isCanary: continuityAssignments.isCanary,
        cohortId: continuityAttempts.cohortId,
        cohortStatus: continuityCohorts.status,
        platform: continuityAttempts.platform,
        appBuild: continuityAttempts.appBuild,
        appBuildSortKey: continuityAttempts.appBuildSortKey,
        deviceMode: continuityAttempts.deviceMode,
        hadPriorData: continuityAttempts.hadPriorData,
        cleanRecoveryProofStatus: continuityAttempts.cleanRecoveryProofStatus,
        startedAt: continuityAttempts.startedAt,
        completedAt: continuityAttempts.completedAt,
        remediationWatermark: continuityAttempts.remediationWatermark,
      })
      .from(continuityAttempts)
      .innerJoin(
        continuityAssignments,
        eq(continuityAssignments.id, continuityAttempts.assignmentId)
      )
      .innerJoin(
        continuityCohorts,
        eq(continuityCohorts.cohortId, continuityAttempts.cohortId)
      )
      .where(
        and(
          eq(continuityAttempts.status, 'verified'),
          eq(continuityAssignments.outcome, 'verified')
        )
      )
      .all(),
    db
      .select({
        id: continuityIncidents.id,
        incidentClass: continuityIncidents.incidentClass,
        summaryCode: continuityIncidents.summaryCode,
        cohortId: continuityIncidents.cohortId,
        assignmentId: continuityIncidents.assignmentId,
        platform: continuityIncidents.platform,
        appBuild: continuityIncidents.appBuild,
        hadPriorData: continuityIncidents.hadPriorData,
        triggeredPause: continuityIncidents.triggeredPause,
        createdAt: continuityIncidents.createdAt,
        acknowledgedAt: continuityIncidents.acknowledgedAt,
        acknowledgedCode: continuityIncidents.acknowledgedCode,
      })
      .from(continuityIncidents)
      .where(
        eq(continuityIncidents.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
      .orderBy(desc(continuityIncidents.id))
      .all(),
    db.select().from(continuityRemediations).all(),
    db
      .select()
      .from(continuityOwnerAlerts)
      .orderBy(desc(continuityOwnerAlerts.id))
      .all(),
  ])

  const remediationByIncident = new Map(
    remediationRows.map((row) => [row.incidentId, row])
  )

  const assignments: AssignmentAggregateRow[] = assignmentRows.map((row) => ({
    assignmentId: row.assignmentId,
    cohortId: row.cohortId,
    cohortStatus: row.cohortStatus,
    cohortActivatedAt: row.cohortActivatedAt?.getTime() ?? null,
    priorData: row.priorData,
    isCanary: row.isCanary,
    platform: row.platform,
    appBuild: row.appBuild,
    currentAppBuild: row.currentAppBuild ?? null,
    verifiedAppBuild: row.verifiedAppBuild ?? null,
    outcome: row.outcome,
    verifiedDeviceMode: row.verifiedDeviceMode ?? null,
    verifiedAfterRetry: row.verifiedAfterRetry ?? null,
    failedStartCount: row.failedStartCount,
    failedLoginCount: row.failedLoginCount,
    timedOutAttemptCount: row.timedOutAttemptCount,
    hadIncident: row.hadIncident,
    assignedAt: row.assignedAt.getTime(),
    firstStartedAt: row.firstStartedAt?.getTime() ?? null,
    lastActivityAt: row.lastActivityAt?.getTime() ?? null,
    verifiedAt: row.verifiedAt?.getTime() ?? null,
    currentAttemptDeadlineAt: row.currentAttemptDeadlineAt?.getTime() ?? null,
    currentAttemptStatus: row.currentAttemptStatus ?? null,
  }))

  const verifiedAttempts: VerifiedAttemptSummaryRow[] = verifiedAttemptRows
    .filter((row) => row.completedAt != null)
    .map((row) => ({
      assignmentId: row.assignmentId,
      isCanary: row.isCanary,
      cohortId: row.cohortId,
      cohortStatus: row.cohortStatus,
      platform: row.platform,
      appBuild: row.appBuild,
      appBuildSortKey: row.appBuildSortKey,
      deviceMode: row.deviceMode,
      hadPriorData: row.hadPriorData,
      cleanRecoveryProofPassed: row.cleanRecoveryProofStatus === 'passed',
      startedAt: row.startedAt.getTime(),
      completedAt: row.completedAt!.getTime(),
      remediationWatermark: row.remediationWatermark,
    }))

  const incidents: IncidentAggregateRow[] = incidentRows.map((row) => {
    const remediation = remediationByIncident.get(row.id)
    return {
      id: row.id,
      incidentClass: row.incidentClass,
      summaryCode: row.summaryCode,
      cohortId: row.cohortId,
      assignmentId: row.assignmentId ?? null,
      platform: row.platform,
      appBuild: row.appBuild,
      hadPriorData: row.hadPriorData,
      triggeredPause: row.triggeredPause,
      createdAt: row.createdAt.getTime(),
      acknowledgedAt: row.acknowledgedAt?.getTime() ?? null,
      acknowledgedCode: row.acknowledgedCode ?? null,
      remediationId: remediation?.id ?? null,
      remediatedAt: remediation?.remediatedAt.getTime() ?? null,
      remediationCode: remediation?.remediationCode ?? null,
      fixedAppBuild: remediation?.fixedAppBuild ?? null,
      fixedAppBuildSortKey: remediation?.fixedAppBuildSortKey ?? null,
    }
  })

  return {
    stateRow: stateRow ?? null,
    cohortRows,
    assignments,
    verifiedAttempts,
    incidents,
    alertRows,
  }
}

/**
 * Evaluates whether rollout activation/expansion is permitted.
 * Only explicit `isCanary === true` assignments in enrolled (`active` /
 * `completed`) cohorts with `priorData === true` that verified via
 * `clean_device_restore` with verified clean-device recovery proof count
 * toward the canary gate.
 */
export const evaluateExpansionGateFromData = (
  state: {
    status: ContinuityRolloutStatus
    populationFrozenAt: number | null
    eligibleWithDataPopulation: number | null
  },
  enrolledAssignments: readonly AssignmentAggregateRow[],
  verifiedAttempts: readonly VerifiedAttemptSummaryRow[],
  incidents: readonly IncidentAggregateRow[],
  now: number,
  stalledThresholdMs: number
): ExpansionGateStatus => {
  let missing = 0
  let inProgress = 0
  let stalled = 0
  let failed = 0
  let preExisting = 0

  for (const row of enrolledAssignments) {
    const outcome = effectiveOutcome(row, now, stalledThresholdMs)
    if (outcome === 'not_started' || outcome === 'start_failed') missing++
    else if (outcome === 'in_progress') inProgress++
    else if (outcome === 'stalled') stalled++
    else if (outcome === 'failed') failed++
    else if (outcome === 'pre_existing_issue') preExisting++
  }

  const unacknowledgedIncidents = incidents.filter(
    (incident) => incident.acknowledgedAt == null
  ).length

  const enrolledCleanCanaries = new Set(
    verifiedAttempts
      .filter(
        (attempt) =>
          attempt.isCanary &&
          (attempt.cohortStatus === 'active' ||
            attempt.cohortStatus === 'completed') &&
          attempt.deviceMode === 'clean_device_restore' &&
          attempt.hadPriorData &&
          attempt.cleanRecoveryProofPassed
      )
      .map((attempt) => attempt.assignmentId)
  ).size

  const blockedReasons: string[] = []
  if (
    state.populationFrozenAt == null ||
    (state.eligibleWithDataPopulation ?? 0) <= 0
  ) {
    blockedReasons.push('population_not_frozen')
  }
  if (state.status === 'paused') blockedReasons.push('rollout_paused')
  if (unacknowledgedIncidents > 0) blockedReasons.push('unacknowledged_incidents')
  if (missing > 0) blockedReasons.push('missing_accounts')
  if (inProgress > 0) blockedReasons.push('in_progress_accounts')
  if (stalled > 0) blockedReasons.push('stalled_accounts')
  if (failed > 0) blockedReasons.push('failed_accounts')
  if (preExisting > 0) blockedReasons.push('pre_existing_issues')
  if (enrolledAssignments.length > 0 && enrolledCleanCanaries === 0) {
    blockedReasons.push('clean_device_canary_required')
  }

  return {
    canExpand: blockedReasons.length === 0,
    blockedReasons,
    blockingCounts: {
      missing,
      inProgress,
      stalled,
      failed,
      preExisting,
      unacknowledgedIncidents,
      cleanDeviceCanaryVerifiedWithData: enrolledCleanCanaries,
    },
  }
}

/**
 * Evaluates all durable post-incident restart preconditions from ledger tables:
 * - Zero unacknowledged incidents
 * - Durable remediation recorded for every incident in the active pause
 * - Every affected account reverified AFTER `latestRemediatedAt`
 * - Every affected `(cohortId, platform)` group free of `failed` assignments
 *   and reverified AFTER `latestRemediatedAt` on a build `>= minAppBuildSortKey`
 * - Fresh post-remediation explicit `isCanary === true` enrolled with-data
 *   `clean_device_restore` canary started AND completed `>= latestRemediatedAt`
 *   on a build `>= requiredSortKey` (when an active cohort exists)
 */
export const evaluateResumeGateFromData = (
  state: {
    status: ContinuityRolloutStatus
    activeCohortId: string | null
    pauseFirstIncidentId: number | null
    pauseIncidentId: number | null
    minAppBuildSortKey: string | null
  },
  assignments: readonly AssignmentAggregateRow[],
  verifiedAttempts: readonly VerifiedAttemptSummaryRow[],
  incidents: readonly IncidentAggregateRow[]
): ResumeGateStatus => {
  const unacknowledgedIncidents = incidents.filter(
    (incident) => incident.acknowledgedAt == null
  ).length

  if (state.status !== 'paused') {
    return {
      canResume: false,
      blockedReasons: ['rollout_not_paused'],
      unacknowledgedIncidents,
      unremediatedIncidents: 0,
      latestRemediatedAt: null,
      affectedAccountsUnverified: 0,
      affectedGroupsUnverified: 0,
      freshCleanDeviceCanaryVerified: false,
    }
  }

  // Durable monotonic incident ID window (`id >= pauseFirstIncidentId`),
  // immune to Worker clock skew (no timestamp-only membership).
  const pauseFirstIncidentId =
    state.pauseIncidentId != null ? (state.pauseFirstIncidentId ?? 1) : null
  const pauseIncidents =
    pauseFirstIncidentId != null
      ? incidents.filter((incident) => incident.id >= pauseFirstIncidentId)
      : []

  const unremediatedIncidents = pauseIncidents.filter(
    (incident) => incident.remediatedAt == null
  ).length

  const latestRemediatedAt =
    pauseIncidents.length > 0 && unremediatedIncidents === 0
      ? Math.max(
          ...pauseIncidents.map((incident) => incident.remediatedAt ?? 0)
        )
      : null

  const latestRemediationId =
    pauseIncidents.length > 0 && unremediatedIncidents === 0
      ? Math.max(
          ...pauseIncidents.map((incident) => incident.remediationId ?? 0)
        )
      : null

  const requiredBuildSortKey = pauseIncidents.reduce<string | null>(
    (highest, incident) => {
      const candidate = incident.fixedAppBuildSortKey
      if (!candidate) return highest
      if (!highest || candidate > highest) return candidate
      return highest
    },
    state.minAppBuildSortKey
  )

  const blockedReasons: string[] = []
  if (unacknowledgedIncidents > 0) blockedReasons.push('unacknowledged_incidents')
  if (state.pauseIncidentId != null && pauseIncidents.length === 0) {
    blockedReasons.push('remediation_required')
  }
  if (unremediatedIncidents > 0) blockedReasons.push('remediation_required')

  let affectedAccountsUnverified = 0
  let affectedGroupsUnverified = 0
  let freshCleanDeviceCanaryVerified = state.pauseIncidentId == null

  if (state.pauseIncidentId != null && state.activeCohortId != null) {
    const assignmentsById = new Map(
      assignments.map((row) => [row.assignmentId, row])
    )
    const affectedAssignmentIds = new Set<number>()
    const affectedGroups = new Set<string>()

    for (const incident of pauseIncidents) {
      if (incident.assignmentId != null) {
        affectedAssignmentIds.add(incident.assignmentId)
      }
      if (incident.cohortId !== 'unscoped') {
        affectedGroups.add(`${incident.cohortId}\0${incident.platform}`)
      }
    }

    for (const assignmentId of affectedAssignmentIds) {
      const assignment = assignmentsById.get(assignmentId)
      if (
        !assignment ||
        (assignment.cohortStatus !== 'active' &&
          assignment.cohortStatus !== 'completed')
      ) {
        continue
      }
      const hasPostRemediationAccountVerify =
        assignment.outcome === 'verified' &&
        latestRemediationId != null &&
        latestRemediationId > 0 &&
        verifiedAttempts.some(
          (attempt) =>
            attempt.assignmentId === assignmentId &&
            (attempt.cohortStatus === 'active' ||
              attempt.cohortStatus === 'completed') &&
            attempt.remediationWatermark >= latestRemediationId &&
            (!requiredBuildSortKey ||
              attempt.appBuildSortKey >= requiredBuildSortKey)
        )
      if (!hasPostRemediationAccountVerify) {
        affectedAccountsUnverified++
      }
    }

    for (const groupKey of affectedGroups) {
      const [cohortId, platform] = groupKey.split('\0')
      const groupAssignments = assignments.filter(
        (row) =>
          row.cohortId === cohortId &&
          row.platform === platform &&
          (row.cohortStatus === 'active' || row.cohortStatus === 'completed')
      )
      if (groupAssignments.length === 0) continue
      const hasFailed = groupAssignments.some((row) => row.outcome === 'failed')
      const hasPostRemediationVerification =
        latestRemediationId != null &&
        latestRemediationId > 0 &&
        verifiedAttempts.some(
          (attempt) =>
            (attempt.cohortStatus === 'active' ||
              attempt.cohortStatus === 'completed') &&
            attempt.cohortId === cohortId &&
            attempt.platform === platform &&
            attempt.remediationWatermark >= latestRemediationId &&
            (!requiredBuildSortKey ||
              attempt.appBuildSortKey >= requiredBuildSortKey)
        )
      if (hasFailed || !hasPostRemediationVerification) {
        affectedGroupsUnverified++
      }
    }

    freshCleanDeviceCanaryVerified =
      latestRemediationId != null &&
      latestRemediationId > 0 &&
      verifiedAttempts.some(
        (attempt) =>
          attempt.isCanary &&
          (attempt.cohortStatus === 'active' ||
            attempt.cohortStatus === 'completed') &&
          attempt.deviceMode === 'clean_device_restore' &&
          attempt.hadPriorData &&
          attempt.cleanRecoveryProofPassed &&
          attempt.remediationWatermark >= latestRemediationId &&
          (!requiredBuildSortKey ||
            attempt.appBuildSortKey >= requiredBuildSortKey)
      )

    if (affectedAccountsUnverified > 0)
      blockedReasons.push('affected_accounts_not_reverified')
    if (affectedGroupsUnverified > 0)
      blockedReasons.push('affected_groups_not_reverified')
    if (!freshCleanDeviceCanaryVerified)
      blockedReasons.push('clean_device_canary_rerun_required')
  } else if (state.pauseIncidentId != null && state.activeCohortId == null) {
    // Pre-activation incident pause resets only to `disabled` (default DENY);
    // acknowledgement + remediation are still enforced above.
    freshCleanDeviceCanaryVerified = true
  }

  return {
    canResume: blockedReasons.length === 0,
    blockedReasons,
    unacknowledgedIncidents,
    unremediatedIncidents,
    latestRemediatedAt,
    affectedAccountsUnverified,
    affectedGroupsUnverified,
    freshCleanDeviceCanaryVerified,
  }
}

export const evaluateExpansionGate = async (
  db: ContinuityDb,
  options: { now?: number; stalledThresholdMs?: number } = {}
): Promise<ExpansionGateStatus> => {
  const now = options.now ?? Date.now()
  const stalledThresholdMs =
    options.stalledThresholdMs ?? CONTINUITY_DEFAULTS.stalledThresholdMs
  const { stateRow, assignments, verifiedAttempts, incidents } =
    await loadDashboardInputs(db)
  const enrolledAssignments = assignments.filter(
    (row) => row.cohortStatus === 'active' || row.cohortStatus === 'completed'
  )
  return evaluateExpansionGateFromData(
    {
      status: stateRow?.status ?? 'disabled',
      populationFrozenAt: stateRow?.populationFrozenAt?.getTime() ?? null,
      eligibleWithDataPopulation: stateRow?.eligibleWithDataPopulation ?? null,
    },
    enrolledAssignments,
    verifiedAttempts,
    incidents,
    now,
    stalledThresholdMs
  )
}

export const evaluateResumeGate = async (
  db: ContinuityDb
): Promise<ResumeGateStatus> => {
  const { stateRow, assignments, verifiedAttempts, incidents } =
    await loadDashboardInputs(db)
  return evaluateResumeGateFromData(
    {
      status: stateRow?.status ?? 'disabled',
      activeCohortId: stateRow?.activeCohortId ?? null,
      pauseFirstIncidentId: stateRow?.pauseFirstIncidentId ?? null,
      pauseIncidentId: stateRow?.pauseIncidentId ?? null,
      minAppBuildSortKey: stateRow?.minAppBuildSortKey ?? null,
    },
    assignments,
    verifiedAttempts,
    incidents
  )
}

export interface DashboardQueryOptions {
  now?: number
  cohortId?: string
  includeDrafts?: boolean
  stalledThresholdMs?: number
}

export const getContinuityDashboard = async (
  env: ContinuityEnv,
  options: DashboardQueryOptions = {}
): Promise<ContinuityDashboard> => {
  if (!env.ACCOUNTS_DB) throw new Error('continuity: ACCOUNTS_DB is unavailable')
  const db = continuityDb(env.ACCOUNTS_DB)
  const now = options.now ?? Date.now()
  const stalledThresholdMs =
    options.stalledThresholdMs ?? CONTINUITY_DEFAULTS.stalledThresholdMs

  const {
    stateRow,
    cohortRows,
    assignments,
    verifiedAttempts,
    incidents,
    alertRows,
  } = await loadDashboardInputs(db)

  const rolloutStatus: ContinuityRolloutStatus = stateRow?.status ?? 'disabled'
  const eligibleWithDataPopulation =
    stateRow?.eligibleWithDataPopulation ?? null
  const eligibleNoDataPopulation = stateRow?.eligibleNoDataPopulation ?? null
  const populationFrozenAt = stateRow?.populationFrozenAt?.getTime() ?? null

  const enrolledAllAssignments = assignments.filter(
    (row) => row.cohortStatus === 'active' || row.cohortStatus === 'completed'
  )

  const expansionGate = evaluateExpansionGateFromData(
    {
      status: rolloutStatus,
      populationFrozenAt,
      eligibleWithDataPopulation,
    },
    enrolledAllAssignments,
    verifiedAttempts,
    incidents,
    now,
    stalledThresholdMs
  )

  const resumeGate = evaluateResumeGateFromData(
    {
      status: rolloutStatus,
      activeCohortId: stateRow?.activeCohortId ?? null,
      pauseFirstIncidentId: stateRow?.pauseFirstIncidentId ?? null,
      pauseIncidentId: stateRow?.pauseIncidentId ?? null,
      minAppBuildSortKey: stateRow?.minAppBuildSortKey ?? null,
    },
    assignments,
    verifiedAttempts,
    incidents
  )

  const filteredCohorts = cohortRows.filter((cohort) => {
    if (options.cohortId) return cohort.cohortId === options.cohortId
    if (options.includeDrafts) return true
    return cohort.status !== 'draft'
  })

  const scopedCohorts = options.cohortId
    ? filteredCohorts
    : cohortRows.filter(
        (c) => c.status === 'active' || c.status === 'completed'
      )
  const scopedCohortIds = new Set(scopedCohorts.map((c) => c.cohortId))
  const scopedAssignments = assignments.filter((row) =>
    scopedCohortIds.has(row.cohortId)
  )
  const scopedIncidents = options.cohortId
    ? incidents.filter((incident) => incident.cohortId === options.cohortId)
    : incidents

  const totals = buildMetricsBucket(
    scopedAssignments,
    scopedIncidents,
    { eligibleWithDataPopulation, eligibleNoDataPopulation },
    now,
    stalledThresholdMs
  )

  const byCohort: ContinuityCohortSummary[] = filteredCohorts.map((cohort) => {
    const cohortAssignments = assignments.filter(
      (row) => row.cohortId === cohort.cohortId
    )
    const cohortIncidents = incidents.filter(
      (incident) => incident.cohortId === cohort.cohortId
    )
    return {
      cohortId: cohort.cohortId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      status: cohort.status,
      stageOrder: cohort.stageOrder ?? null,
      plannedMemberCount: cohort.plannedMemberCount,
      frozenMemberCount: cohort.frozenMemberCount ?? null,
      createdAt: cohort.createdAt.getTime(),
      frozenAt: cohort.frozenAt?.getTime() ?? null,
      activatedAt: cohort.activatedAt?.getTime() ?? null,
      completedAt: cohort.completedAt?.getTime() ?? null,
      metrics: buildMetricsBucket(
        cohortAssignments,
        cohortIncidents,
        null,
        now,
        stalledThresholdMs
      ),
    }
  })

  const sliceIncidents = options.cohortId
    ? scopedIncidents
    : incidents.filter(
        (incident) =>
          scopedCohortIds.has(incident.cohortId) ||
          incident.cohortId === 'unscoped'
      )

  // Distinguish current/verified build from frozen assignment build so
  // post-remediation verifications on fixed builds report under the fixed build.
  const effectiveAppBuild = (row: AssignmentAggregateRow): string =>
    row.verifiedAppBuild ?? row.currentAppBuild ?? row.appBuild

  const buildKeys = [
    ...new Set([
      ...scopedAssignments.map((row) => effectiveAppBuild(row)),
      ...sliceIncidents.map((incident) => incident.appBuild),
    ]),
  ].sort()
  const byBuild = buildKeys.map((appBuild) => ({
    appBuild,
    metrics: buildMetricsBucket(
      scopedAssignments.filter((row) => effectiveAppBuild(row) === appBuild),
      sliceIncidents.filter((incident) => incident.appBuild === appBuild),
      null,
      now,
      stalledThresholdMs
    ),
  }))

  const platformKeys = [
    ...new Set([
      ...scopedAssignments.map((row) => row.platform),
      ...sliceIncidents.map((incident) => incident.platform),
    ]),
  ].sort() as ContinuityPlatform[]
  const byPlatform = platformKeys.map((platform) => ({
    platform,
    metrics: buildMetricsBucket(
      scopedAssignments.filter((row) => row.platform === platform),
      sliceIncidents.filter((incident) => incident.platform === platform),
      null,
      now,
      stalledThresholdMs
    ),
  }))

  const comboMap = new Map<
    string,
    { cohortId: string; appBuild: string; platform: ContinuityPlatform }
  >()
  for (const row of scopedAssignments) {
    const build = effectiveAppBuild(row)
    const key = `${row.cohortId}\0${build}\0${row.platform}`
    if (!comboMap.has(key)) {
      comboMap.set(key, {
        cohortId: row.cohortId,
        appBuild: build,
        platform: row.platform,
      })
    }
  }
  for (const incident of sliceIncidents) {
    const key = `${incident.cohortId}\0${incident.appBuild}\0${incident.platform}`
    if (!comboMap.has(key)) {
      comboMap.set(key, {
        cohortId: incident.cohortId,
        appBuild: incident.appBuild,
        platform: incident.platform,
      })
    }
  }
  const byCohortBuildPlatform = [...comboMap.values()]
    .sort((a, b) =>
      `${a.cohortId}:${a.platform}:${a.appBuild}`.localeCompare(
        `${b.cohortId}:${b.platform}:${b.appBuild}`
      )
    )
    .map((slice) => ({
      ...slice,
      metrics: buildMetricsBucket(
        scopedAssignments.filter(
          (row) =>
            row.cohortId === slice.cohortId &&
            effectiveAppBuild(row) === slice.appBuild &&
            row.platform === slice.platform
        ),
        sliceIncidents.filter(
          (incident) =>
            incident.cohortId === slice.cohortId &&
            incident.appBuild === slice.appBuild &&
            incident.platform === slice.platform
        ),
        null,
        now,
        stalledThresholdMs
      ),
    }))

  const stickyIncidentsByClass = emptyStickyIncidentsByClass()
  for (const incident of incidents) {
    stickyIncidentsByClass[incident.incidentClass]++
  }

  const sanitizedIncidents: SanitizedIncidentRecord[] = scopedIncidents.map(
    (incident) => ({
      incidentNumber: incident.id,
      incidentClass: incident.incidentClass,
      summaryCode: incident.summaryCode,
      cohortId: incident.cohortId,
      platform: incident.platform,
      appBuild: incident.appBuild,
      hadPriorData: incident.hadPriorData,
      triggeredPause: incident.triggeredPause,
      createdAt: incident.createdAt,
      acknowledgedAt: incident.acknowledgedAt,
      acknowledgedCode: incident.acknowledgedCode,
      remediatedAt: incident.remediatedAt,
      remediationCode: incident.remediationCode,
      fixedAppBuild: incident.fixedAppBuild,
    })
  )

  const sanitizedAlerts: SanitizedOwnerAlertRecord[] = alertRows
    .filter(
      (alert) => !options.cohortId || alert.cohortId === options.cohortId
    )
    .map((alert) => ({
      event: 'continuity_rollout_auto_paused',
      severity: 'critical',
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      incidentNumber: alert.incidentId,
      incidentClass: alert.incidentClass,
      summaryCode: alert.summaryCode,
      cohortId: alert.cohortId,
      platform: alert.platform,
      appBuild: alert.appBuild,
      hadPriorData: alert.hadPriorData,
      rolloutStatus: 'paused',
      stickyIncidentTotal: alert.stickyIncidentTotal,
      verificationAndRecoveryOpen: true,
      occurredAt: alert.dispatchedAt.toISOString(),
      deliveryStatus: alert.deliveryStatus,
      attemptCount: alert.attemptCount,
      maxAttempts: alert.maxAttempts,
      nextRetryAt: alert.nextRetryAt?.getTime() ?? null,
      lastAttemptAt: alert.lastAttemptAt?.getTime() ?? null,
      deliveredAt: alert.deliveredAt?.getTime() ?? null,
      lastErrorCode: alert.lastErrorCode ?? null,
    }))

  const pendingOwnerAlertCount = alertRows.filter(
    (alert) =>
      alert.deliveryStatus === 'pending' ||
      alert.deliveryStatus === 'retry_scheduled'
  ).length

  return {
    generatedAt: now,
    rollout: {
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      status: rolloutStatus,
      stateVersion: stateRow?.stateVersion ?? 0,
      activeCohortId: stateRow?.activeCohortId ?? null,
      stageOrder: stateRow?.stageOrder ?? 0,
      eligibleWithDataPopulation,
      eligibleNoDataPopulation,
      populationFrozenAt,
      minAppBuild: stateRow?.minAppBuild ?? null,
      verificationAndRecoveryOpen: true,
      pauseReason: (stateRow?.pauseReason ?? null) as ContinuityPauseReason | null,
      pausedAt: stateRow?.pausedAt?.getTime() ?? null,
      pauseFirstIncidentNumber: stateRow?.pauseFirstIncidentId ?? null,
      pauseIncidentNumber: stateRow?.pauseIncidentId ?? null,
      unacknowledgedIncidentCount:
        expansionGate.blockingCounts.unacknowledgedIncidents,
      pendingOwnerAlertCount,
      failedOwnerAlertCount: alertRows.filter(alert => alert.deliveryStatus === 'failed').length,
      ownerAlertConfigured: configuredOwnerAlertSink(env) !== undefined,
      stickyIncidentTotal: Math.max(
        stateRow?.stickyIncidentTotal ?? 0,
        incidents.length
      ),
      stickyIncidentsByClass,
      expansionGate,
      resumeGate,
    },
    totals,
    byCohort,
    byBuild,
    byPlatform,
    byCohortBuildPlatform,
    incidents: sanitizedIncidents,
    alerts: sanitizedAlerts,
  }
}
