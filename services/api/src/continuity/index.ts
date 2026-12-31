/**
 * Typed internal integration surface for post-quantum migration continuity
 * (migration version 2).
 *
 * The isolated HTTP probe routes (`POST /accounts/v1/continuity/probe/{put,get,delete,report}`)
 * are mounted under `/accounts/v1` but stay disabled by default in every
 * environment unless `CONTINUITY_PROBE_ROUTES_ENABLED="true"`. Other migration
 * protocol endpoints integrate against these exports:
 * - Rollout gate & atomic staging: `canStartMigration`, `stageMigrationStart`,
 *   `activeRolloutGuardSql`, `compareAppBuilds`, `recordMigrationStartFailure`,
 *   `beginRecoveryVerificationAttempt`.
 * - Server-side observation ledger (remains OPEN when rollout is paused):
 *   `observeFreshV2Login`, `observeCleanDeviceRecovery`,
 *   `observeReadRevisions`, `observeIsolatedProbe`, `observeMembershipCheck`,
 *   `recordClientVerificationResult`, `recordConfirmedIncident`,
 *   `sweepTimedOutAttempts`.
 * - Durable alert delivery/retry: `buildSanitizedOwnerAlert`,
 *   `retryPendingOwnerAlerts`.
 * - Operator controls & sanitized aggregate dashboard:
 *   `freezeMigrationPopulation`, `createDraftCohort`, `addDraftCohortMembers`,
 *   `freezeCohort`, `expandRolloutToCohort`, `pauseRollout`,
 *   `acknowledgeIncident`, `recordRemediation`, `resumeRollout`,
 *   `getContinuityDashboard`, `createContinuityAdminRoutes`.
 */

export {
  CONTINUITY_ALERT_DELIVERY_STATUSES,
  CONTINUITY_ASSIGNMENT_OUTCOMES,
  CONTINUITY_ATTEMPT_STATUSES,
  CONTINUITY_CHECK_STATUSES,
  CONTINUITY_COHORT_STATUSES,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_DEFAULTS,
  CONTINUITY_DEVICE_MODES,
  CONTINUITY_INCIDENT_CLASSES,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_OBSERVATION_KINDS,
  CONTINUITY_PAUSE_REASONS,
  CONTINUITY_PLATFORMS,
  CONTINUITY_PROBE_PHASES,
  CONTINUITY_PROBE_RECORD_STATES,
  CONTINUITY_RECOVERY_METHODS,
  CONTINUITY_ROLLOUT_STATE_ID,
  CONTINUITY_ROLLOUT_STATUSES,
  appBuildSortKey,
  emptyStickyIncidentsByClass,
  isAppBuild,
  isAttemptId,
  isChallengeToken,
  isCohortId,
  isContinuityPlatform,
  isDedupKey,
  isDeviceMode,
  isIncidentClass,
  isKeyEpoch,
  isMigrationVersionV2,
  isPositiveEpoch,
  isPositiveGeneration,
  isProbeObjectToken,
  isProbePhase,
  isReasonCode,
  isRecoveryMethod,
  isValidAccountId,
  parseAppBuild,
  pauseReasonForIncidentClass,
} from './contracts'

export type {
  BeginRecoveryAttemptInput,
  BeginRecoveryAttemptResult,
  CanStartMigrationResult,
  ContinuityAlertDeliveryStatus,
  ContinuityAssignmentOutcome,
  ContinuityAttemptStatus,
  ContinuityCheckStatus,
  ContinuityCohortStatus,
  ContinuityCohortSummary,
  ContinuityDashboard,
  ContinuityDeviceMode,
  ContinuityEnv,
  ContinuityIncidentClass,
  ContinuityMetricsBucket,
  ContinuityObservationKind,
  ContinuityOperationOptions,
  ContinuityPauseReason,
  ContinuityPlatform,
  ContinuityProbePhase,
  ContinuityProbeRecordState,
  ContinuityRecoveryMethod,
  ContinuityRolloutStatus,
  ExpansionGateStatus,
  ObservationResult,
  ObserveCleanDeviceRecoveryInput,
  ObserveFreshV2LoginInput,
  ObserveIsolatedProbeInput,
  ObserveMembershipCheckInput,
  ObserveReadRevisionsInput,
  OwnerAlertSink,
  ParsedAppBuild,
  RecordClientVerificationResultInput,
  RecordConfirmedIncidentInput,
  RecordConfirmedIncidentResult,
  RecordStartFailureInput,
  RecordStartFailureResult,
  ResumeGateStatus,
  SanitizedIncidentRecord,
  SanitizedOwnerAlert,
  SanitizedOwnerAlertRecord,
  StageMigrationStartInput,
  StageMigrationStartResult,
  StartDenyReason,
  StickyIncidentsByClass,
} from './contracts'

export {
  activeRolloutGuardSql,
  beginRecoveryVerificationAttempt,
  canStartMigration,
  compareAppBuilds,
  continuityDb,
  recordMigrationStartFailure,
  stageMigrationStart,
  type ContinuityDb,
} from './guard'

export {
  observeCleanDeviceRecovery,
  observeFreshV2Login,
  observeIsolatedProbe,
  observeMembershipCheck,
  observeReadRevisions,
  recordClientVerificationResult,
  recordConfirmedIncident,
  sweepTimedOutAttempts,
} from './observations'

export {
  evaluateExpansionGate,
  evaluateResumeGate,
  getContinuityDashboard,
  type DashboardQueryOptions,
} from './dashboard'

export {
  acknowledgeIncident,
  addDraftCohortMembers,
  createDraftCohort,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  isUniqueConstraintError,
  pauseRollout,
  recordRemediation,
  reopenPreExistingIssue,
  resumeRollout,
  type DraftCohortMemberInput,
  type RolloutControlError,
} from './rollout'

export {
  buildSanitizedOwnerAlert,
  retryPendingOwnerAlerts,
  type BuildOwnerAlertInput,
} from './alerts'

export { createContinuityAdminRoutes } from './admin'

export {
  CONTINUITY_PROBE_MAX_BYTES,
  CONTINUITY_PROBE_MIN_BYTES,
  CONTINUITY_PROBE_STORE_DEFAULTS,
  cleanupExpiredContinuityProbes,
  deleteContinuityProbe,
  getContinuityProbe,
  isPositiveSafeGeneration,
  putContinuityProbe,
  readContinuityProbeReceipt,
  type CleanupExpiredContinuityProbesOptions,
  type CleanupExpiredContinuityProbesResult,
  type ContinuityProbeBindingInput,
  type ContinuityProbeReceipt,
  type ContinuityProbeStoreErrorCode,
  type DeleteContinuityProbeInput,
  type DeleteContinuityProbeResult,
  type GetContinuityProbeInput,
  type GetContinuityProbeResult,
  type PutContinuityProbeInput,
  type PutContinuityProbeResult,
  type ReadContinuityProbeReceiptInput,
  type ReadContinuityProbeReceiptResult,
} from './probeStore'

export {
  CONTINUITY_PROBE_LOCAL_COMPARISONS,
  isContinuityProbeLocalComparison,
  reconcileContinuityProbe,
  type ContinuityProbeLocalComparison,
  type ReconcileContinuityProbeErrorCode,
  type ReconcileContinuityProbeEvidence,
  type ReconcileContinuityProbeResult,
} from './probeReconciliation'

export {
  continuityProbeHandlers,
  isContinuityProbeRoutesEnabled,
} from './probeRoute'

export {
  continuityProbeDeleteDocs,
  continuityProbeGetDocs,
  continuityProbePutDocs,
  continuityProbeReportDocs,
} from './probeOpenapi'
