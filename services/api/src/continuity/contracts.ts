import { isAccountId } from '../accounts/contracts'
import { parseMinAppVersion } from '../notesImport/config'

/**
 * Shared types, constants, and validation helpers for the post-quantum
 * migration continuity ledger, rollout controls, and aggregate dashboard.
 *
 * Privacy invariant: no account id, attempt id, session id, challenge nonce,
 * probe object token, deduplication key, user content, or comparison/device
 * fingerprint may ever appear in dashboard payloads, owner alerts, or logs.
 */

export const CONTINUITY_MIGRATION_VERSION = 2 as const

export const CONTINUITY_ROLLOUT_STATE_ID = 1 as const

export const CONTINUITY_ROLLOUT_STATUSES = [
  'disabled',
  'active',
  'paused',
] as const
export type ContinuityRolloutStatus =
  (typeof CONTINUITY_ROLLOUT_STATUSES)[number]

export const CONTINUITY_COHORT_STATUSES = [
  'draft',
  'frozen',
  'active',
  'completed',
] as const
export type ContinuityCohortStatus =
  (typeof CONTINUITY_COHORT_STATUSES)[number]

export const CONTINUITY_PLATFORMS = ['ios', 'android', 'web', 'dev'] as const
export type ContinuityPlatform = (typeof CONTINUITY_PLATFORMS)[number]

/**
 * Authenticated device mode observed at migration/verification time.
 * Completely orthogonal to retry count: a returning device on attempt #1 is
 * `returning_device`, and a clean device restore on attempt #2 is still
 * `clean_device_restore`.
 */
export const CONTINUITY_DEVICE_MODES = [
  'clean_device_restore',
  'returning_device',
] as const
export type ContinuityDeviceMode = (typeof CONTINUITY_DEVICE_MODES)[number]

export const CONTINUITY_RECOVERY_METHODS = [
  'recovery_key',
  'passkey_prf',
  'device_approval',
] as const
export type ContinuityRecoveryMethod =
  (typeof CONTINUITY_RECOVERY_METHODS)[number]

export const CONTINUITY_ASSIGNMENT_OUTCOMES = [
  'not_started',
  'start_failed',
  'in_progress',
  'stalled',
  'failed',
  'pre_existing_issue',
  'verified',
] as const
export type ContinuityAssignmentOutcome =
  (typeof CONTINUITY_ASSIGNMENT_OUTCOMES)[number]

export const CONTINUITY_ATTEMPT_STATUSES = [
  'started',
  'verifying',
  'verified',
  'failed',
  'timed_out',
  'superseded',
] as const
export type ContinuityAttemptStatus =
  (typeof CONTINUITY_ATTEMPT_STATUSES)[number]

export const CONTINUITY_CHECK_STATUSES = [
  'pending',
  'passed',
  'failed',
  'not_required',
] as const
export type ContinuityCheckStatus = (typeof CONTINUITY_CHECK_STATUSES)[number]

export const CONTINUITY_PROBE_PHASES = ['write', 'read', 'delete'] as const
export type ContinuityProbePhase = (typeof CONTINUITY_PROBE_PHASES)[number]

export const CONTINUITY_PROBE_RECORD_STATES = [
  'active',
  'deleted',
  'expired',
] as const
export type ContinuityProbeRecordState =
  (typeof CONTINUITY_PROBE_RECORD_STATES)[number]

export const CONTINUITY_OBSERVATION_KINDS = [
  'cohort_member_batch',
  'start_failure',
  'fresh_v2_login',
  'clean_device_recovery',
  'read_revisions',
  'probe_write',
  'probe_read',
  'probe_delete',
  'membership',
  'client_result',
] as const
export type ContinuityObservationKind =
  (typeof CONTINUITY_OBSERVATION_KINDS)[number]

export const CONTINUITY_INCIDENT_CLASSES = [
  'data_loss',
  'checksum_mismatch',
  'lockout',
  'permission_regression',
  'accepted_downgrade',
] as const
export type ContinuityIncidentClass =
  (typeof CONTINUITY_INCIDENT_CLASSES)[number]

export const CONTINUITY_PAUSE_REASONS = [
  'manual',
  'incident_data_loss',
  'incident_checksum_mismatch',
  'incident_lockout',
  'incident_permission_regression',
  'incident_accepted_downgrade',
] as const
export type ContinuityPauseReason = (typeof CONTINUITY_PAUSE_REASONS)[number]

export const CONTINUITY_ALERT_DELIVERY_STATUSES = [
  'pending',
  'retry_scheduled',
  'delivered',
  'failed',
] as const
export type ContinuityAlertDeliveryStatus =
  (typeof CONTINUITY_ALERT_DELIVERY_STATUSES)[number]

export const CONTINUITY_CONFIRMATIONS = {
  freezePopulation: 'FREEZE_ELIGIBLE_POPULATION',
  expandRollout: 'EXPAND_ROLLOUT',
  resumeStarts: 'RESUME_MIGRATION_STARTS',
  acknowledgeIncident: 'ACKNOWLEDGE_INCIDENT',
  recordRemediation: 'RECORD_REMEDIATION',
  reopenPreExisting: 'REOPEN_PRE_EXISTING_ISSUE',
} as const

export const CONTINUITY_DEFAULTS = {
  /** Default time before an in-flight verification attempt times out (15 min). */
  attemptTimeoutMs: 15 * 60 * 1000,
  /** Default age without completion before an active attempt is treated as stalled (30 min). */
  stalledThresholdMs: 30 * 60 * 1000,
  /** Repeated fresh v2 login failures on one attempt that confirm lockout. */
  lockoutFailureThreshold: 5,
  /** Maximum members accepted per draft-cohort batch call. */
  maxMembersPerBatch: 500,
  /** Default maximum delivery attempts for an owner alert before terminal failure. */
  alertMaxAttempts: 5,
  /** Base retry backoff for failed owner-alert delivery (30 s, exponential). */
  alertRetryBaseMs: 30_000,
  /** Upper bound for owner-alert retry backoff (15 min). */
  alertRetryMaxMs: 15 * 60 * 1000,
} as const

export type StartDenyReason =
  | 'db_unavailable'
  | 'invalid_account'
  | 'population_not_frozen'
  | 'rollout_disabled'
  | 'rollout_paused'
  | 'rollout_inactive'
  | 'not_assigned'
  | 'cohort_not_active'
  | 'build_below_minimum'
  | 'already_verified'
  | 'pre_existing_issue'
  | 'guard_error'

export type CanStartMigrationResult =
  | {
      allowed: true
      migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
      cohortId: string
      assignmentId: number
      priorData: boolean
      isCanary: boolean
      platform: ContinuityPlatform
      /** Current effective appBuild evaluated against minAppBuild. */
      appBuild: string
      /** Immutable frozen cohort assignment build. */
      assignmentAppBuild: string
    }
  | {
      allowed: false
      reason: StartDenyReason
    }

export interface ContinuityEnv {
  CONTINUITY_ALERT_URL?: string
  CONTINUITY_ALERT_TOKEN?: string
  CONTINUITY_PROBE_ROUTES_ENABLED?: string
  ACCOUNTS_DB?: D1Database
}

export interface SanitizedOwnerAlert {
  event: 'continuity_rollout_auto_paused'
  severity: 'critical'
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  incidentNumber: number
  incidentClass: ContinuityIncidentClass
  summaryCode: string
  cohortId: string
  platform: ContinuityPlatform
  appBuild: string
  hadPriorData: boolean
  rolloutStatus: 'paused'
  stickyIncidentTotal: number
  verificationAndRecoveryOpen: true
  occurredAt: string
}

export interface SanitizedOwnerAlertRecord extends SanitizedOwnerAlert {
  deliveryStatus: ContinuityAlertDeliveryStatus
  attemptCount: number
  maxAttempts: number
  nextRetryAt: number | null
  lastAttemptAt: number | null
  deliveredAt: number | null
  lastErrorCode: string | null
}

export type OwnerAlertSink = (
  alert: SanitizedOwnerAlert
) => Promise<void> | void

export interface ContinuityOperationOptions {
  now?: number
  alertSink?: OwnerAlertSink
}

export interface StageMigrationStartInput extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  /** Caller-provided idempotency key so retried start calls deduplicate cleanly. */
  idempotencyKey: string
  /** Authenticated device mode for this attempt. */
  deviceMode: ContinuityDeviceMode
  /** Target v2 account key epoch bound to this attempt (non-negative integer >= 0). */
  targetKeyEpoch: number
  /** Optional observed platform/build; falls back to frozen assignment metadata. */
  platform?: ContinuityPlatform
  appBuild?: string
  attemptTimeoutMs?: number
}

export type StageMigrationStartResult =
  | {
      ok: true
      deduplicated: boolean
      attemptId: string
      challenge: string
      /** Internal opaque object token shared across ordered probe write->read->delete. */
      probeObjectToken: string
      attemptNumber: number
      cohortId: string
      migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
      deviceMode: ContinuityDeviceMode
      targetKeyEpoch: number
      priorData: boolean
      platform: ContinuityPlatform
      /** Current attempt appBuild. */
      appBuild: string
      /** Immutable frozen cohort assignment build. */
      assignmentAppBuild: string
      deadlineAt: number
    }
  | {
      ok: false
      code:
        | StartDenyReason
        | 'invalid_input'
        | 'unsupported_migration_version'
        | 'attempt_in_progress'
        | 'attempt_terminal'
        | 'rollout_state_changed'
    }

export interface BeginRecoveryAttemptInput extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  idempotencyKey: string
  deviceMode: ContinuityDeviceMode
  targetKeyEpoch: number
  platform?: ContinuityPlatform
  appBuild?: string
  attemptTimeoutMs?: number
}

export type BeginRecoveryAttemptResult =
  | {
      ok: true
      deduplicated: boolean
      attemptId: string
      challenge: string
      probeObjectToken: string
      attemptNumber: number
      cohortId: string
      migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
      deviceMode: ContinuityDeviceMode
      targetKeyEpoch: number
      priorData: boolean
      platform: ContinuityPlatform
      /** Current attempt appBuild. */
      appBuild: string
      /** Immutable frozen cohort assignment build. */
      assignmentAppBuild: string
      deadlineAt: number
      rolloutStatus: ContinuityRolloutStatus
      verificationAndRecoveryOpen: true
    }
  | {
      ok: false
      code:
        | 'db_unavailable'
        | 'invalid_account'
        | 'invalid_input'
        | 'unsupported_migration_version'
        | 'not_assigned'
        | 'not_previously_started'
        | 'cohort_not_enrolled'
        | 'not_remediated_canary'
        | 'build_below_minimum'
        | 'already_verified'
        | 'pre_existing_issue'
        | 'attempt_in_progress'
        | 'attempt_terminal'
        | 'guard_error'
    }

export interface RecordStartFailureInput extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  dedupKey: string
  failureCode: string
}

export type RecordStartFailureResult =
  | {
      ok: true
      deduplicated: boolean
      failedStartCount: number
    }
  | {
      ok: false
      code:
        | 'db_unavailable'
        | 'invalid_account'
        | 'invalid_input'
        | 'unsupported_migration_version'
        | 'not_assigned'
        | 'already_verified'
        | 'guard_error'
    }

export interface ObserveFreshV2LoginInput extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  attemptId: string
  dedupKey: string
  outcome: 'passed' | 'failed'
  /** Protocol version accepted by the server; `< 2` with `passed` confirms downgrade. */
  observedProtocolVersion: number
  /** Server-observed key epoch on the session; must match `attempt.targetKeyEpoch` to pass. */
  observedKeyEpoch: number
  /** Server confirmed this was a fresh sign-in rather than a reused pre-migration session. */
  freshSignIn: boolean
  /** Server confirmed lockout on this login check. */
  lockoutConfirmed?: boolean
  failureCode?: string
}

export interface ObserveCleanDeviceRecoveryInput
  extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  attemptId: string
  /** Must timing-safe match `attempt.challenge`. */
  challenge: string
  dedupKey: string
  /** Server-observed key epoch restored; must match `attempt.targetKeyEpoch`. */
  observedKeyEpoch: number
  /** Server/attestation verified no cached pre-existing keys were present on device. */
  noCachedKeysConfirmed: boolean
  /** Server verified authentic recovery proof scoped to this account + challenge + attempt. */
  recoveryProofVerified: boolean
  /** Server verified recovery completed with a fresh v2 sign-in. */
  freshV2SignInVerified: boolean
  recoveryMethod: ContinuityRecoveryMethod
  failureCode?: string
}

export interface ObserveReadRevisionsInput extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  attemptId: string
  dedupKey: string
  observedKeyEpoch: number
  expectedRevisionCount: number
  observedRevisionCount: number
  /** Server verified the exact expected revision set (not just equal count). */
  expectedRevisionSetMatched: boolean
  /** Server verified revision generation/epoch parity without storing fingerprints. */
  generationMatched: boolean
  /** Server verified payload integrity/checksums without storing contents. */
  checksumMatched: boolean
  /** Server confirmed full inventory evaluation completed with no truncated/pending checks. */
  inventoryComplete: boolean
  /** True when legitimate revision identity/count changes occurred and reconciliation is required before pass. */
  reconciliationRequired?: boolean
  /** True when the inconsistency was confirmed to predate migration v2. */
  preExistingIssue?: boolean
  failureCode?: string
}

export interface ObserveIsolatedProbeInput extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  attemptId: string
  /** Must timing-safe match the attempt's `probeObjectToken` across write->read->delete. */
  probeObjectToken: string
  dedupKey: string
  observedKeyEpoch: number
  phase: ContinuityProbePhase
  outcome: 'passed' | 'failed'
  /** Positive generation integer written on `write` and verified on `read`. */
  objectGeneration?: number
  /** On `read`, `false` confirms checksum mismatch. */
  checksumMatched?: boolean
  /** On `delete`, server must confirm cleanup succeeded and object is gone. */
  cleanupConfirmed?: boolean
  /** True when the account lost permission to its own isolated probe record. */
  permissionDenied?: boolean
  failureCode?: string
}

export interface ObserveMembershipCheckInput
  extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  attemptId: string
  dedupKey: string
  observedKeyEpoch: number
  expectedMembershipCount: number
  observedMembershipCount: number
  /** Server verified the exact expected member set (not merely equal counts). */
  expectedMemberSetMatched: boolean
  /** Server verified membership/key generation parity. */
  generationMatched: boolean
  /** Server verified all member permissions/roles match expected permissions. */
  permissionSetMatched: boolean
  /** Server confirmed membership/permission audit completed with no skipped/pending entries. */
  coverageComplete: boolean
  permissionRegression?: boolean
  membershipLossConfirmed?: boolean
  failureCode?: string
}

export interface RecordClientVerificationResultInput
  extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  attemptId: string
  /** Server-issued challenge nonce bound to `attemptId`. */
  challenge: string
  dedupKey: string
  observedKeyEpoch: number
  outcome: 'passed' | 'failed'
  failureCode?: string
}

export interface RecordConfirmedIncidentInput
  extends ContinuityOperationOptions {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  incidentClass: ContinuityIncidentClass
  summaryCode: string
  dedupKey: string
  accountId?: string
  attemptId?: string
  cohortId?: string
  platform?: ContinuityPlatform
  appBuild?: string
  hadPriorData?: boolean
}

export type ObservationResult =
  | {
      ok: true
      deduplicated: boolean
      attemptStatus: ContinuityAttemptStatus
      assignmentOutcome: ContinuityAssignmentOutcome
      verified: boolean
      incidentTriggered: boolean
      incidentNumber?: number
      rolloutPaused: boolean
      verificationAndRecoveryOpen: true
    }
  | {
      ok: false
      code:
        | 'db_unavailable'
        | 'invalid_account'
        | 'invalid_input'
        | 'unsupported_migration_version'
        | 'attempt_not_found'
        | 'stale_attempt'
        | 'invalid_challenge'
        | 'epoch_mismatch'
        | 'probe_object_mismatch'
        | 'probe_out_of_order'
        | 'probe_cleanup_incomplete'
        | 'incomplete_evidence'
        | 'reconciliation_required'
        | 'attempt_timed_out'
        | 'attempt_terminal'
        | 'guard_error'
    }

export type RecordConfirmedIncidentResult =
  | {
      ok: true
      deduplicated: boolean
      incidentNumber: number
      rolloutStatus: 'paused'
      stickyIncidentTotal: number
      alert: SanitizedOwnerAlertRecord | null
      verificationAndRecoveryOpen: true
    }
  | {
      ok: false
      code:
        | 'db_unavailable'
        | 'invalid_input'
        | 'unsupported_migration_version'
        | 'guard_error'
    }

export interface StickyIncidentsByClass {
  data_loss: number
  checksum_mismatch: number
  lockout: number
  permission_regression: number
  accepted_downgrade: number
}

export interface ContinuityMetricsBucket {
  /** Single frozen migration-wide count of all eligible accounts WITH DATA (set on `totals`, `null` on slices). */
  eligibleWithDataPopulation: number | null
  /** Single frozen migration-wide count of eligible no-data accounts (set on `totals`, `null` on slices). */
  eligibleNoDataPopulation: number | null
  assignedTotal: number
  /** Migration-wide coverage: `verifiedWithData / eligibleWithDataPopulation` (`null` on slices or before denominator freeze). */
  coverageRate: number | null
  assignedWithData: number
  assignedNoData: number
  verifiedTotal: number
  verifiedWithData: number
  verifiedNoData: number
  /** Group rate: `verifiedWithData / assignedWithData` (keeps missing, pending, stalled, failed, pre-existing in denominator). */
  verifiedWithDataRate: number | null
  /** Separate no-data rate: `verifiedNoData / assignedNoData`. */
  verifiedNoDataRate: number | null
  verifiedOverallRate: number | null
  /** Authenticated device-mode totals (completely separate from retries). */
  cleanDeviceRestoreVerifiedCount: number
  returningDeviceVerifiedCount: number
  cleanDeviceRestoreVerifiedWithDataCount: number
  returningDeviceVerifiedWithDataCount: number
  cleanDeviceRestoreVerifiedNoDataCount: number
  returningDeviceVerifiedNoDataCount: number
  /** Retry-pass totals (completely separate from authenticated deviceMode). */
  firstPassVerifiedCount: number
  retriedVerifiedCount: number
  notStartedCount: number
  startFailedCount: number
  totalFailedStarts: number
  inProgressCount: number
  stalledCount: number
  missingCount: number
  pendingCount: number
  failedCount: number
  preExistingCount: number
  failedLoginTotal: number
  timedOutAttemptTotal: number
  oldestPendingAt: number | null
  oldestPendingAgeMs: number | null
  stickyIncidentTotal: number
  stickyIncidentsByClass: StickyIncidentsByClass
}

export interface ExpansionGateStatus {
  canExpand: boolean
  blockedReasons: string[]
  blockingCounts: {
    missing: number
    inProgress: number
    stalled: number
    failed: number
    preExisting: number
    unacknowledgedIncidents: number
    cleanDeviceCanaryVerifiedWithData: number
  }
}

export interface ResumeGateStatus {
  canResume: boolean
  blockedReasons: string[]
  unacknowledgedIncidents: number
  unremediatedIncidents: number
  latestRemediatedAt: number | null
  affectedAccountsUnverified: number
  affectedGroupsUnverified: number
  freshCleanDeviceCanaryVerified: boolean
}

export interface ContinuityCohortSummary {
  cohortId: string
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  status: ContinuityCohortStatus
  stageOrder: number | null
  plannedMemberCount: number
  frozenMemberCount: number | null
  createdAt: number
  frozenAt: number | null
  activatedAt: number | null
  completedAt: number | null
  metrics: ContinuityMetricsBucket
}

export interface SanitizedIncidentRecord {
  incidentNumber: number
  incidentClass: ContinuityIncidentClass
  summaryCode: string
  cohortId: string
  platform: ContinuityPlatform
  appBuild: string
  hadPriorData: boolean
  triggeredPause: boolean
  createdAt: number
  acknowledgedAt: number | null
  acknowledgedCode: string | null
  remediatedAt: number | null
  remediationCode: string | null
  fixedAppBuild: string | null
}

export interface ContinuityDashboard {
  generatedAt: number
  rollout: {
    migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
    status: ContinuityRolloutStatus
    stateVersion: number
    activeCohortId: string | null
    stageOrder: number
    eligibleWithDataPopulation: number | null
    eligibleNoDataPopulation: number | null
    populationFrozenAt: number | null
    minAppBuild: string | null
    verificationAndRecoveryOpen: true
    pauseReason: ContinuityPauseReason | null
    pausedAt: number | null
    pauseFirstIncidentNumber: number | null
    pauseIncidentNumber: number | null
    unacknowledgedIncidentCount: number
    pendingOwnerAlertCount: number
    failedOwnerAlertCount: number
    ownerAlertConfigured: boolean
    stickyIncidentTotal: number
    stickyIncidentsByClass: StickyIncidentsByClass
    expansionGate: ExpansionGateStatus
    resumeGate: ResumeGateStatus
  }
  totals: ContinuityMetricsBucket
  byCohort: ContinuityCohortSummary[]
  byBuild: { appBuild: string; metrics: ContinuityMetricsBucket }[]
  byPlatform: {
    platform: ContinuityPlatform
    metrics: ContinuityMetricsBucket
  }[]
  byCohortBuildPlatform: {
    cohortId: string
    appBuild: string
    platform: ContinuityPlatform
    metrics: ContinuityMetricsBucket
  }[]
  incidents: SanitizedIncidentRecord[]
  alerts: SanitizedOwnerAlertRecord[]
}

const COHORT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,47}$/
const BUILD_SUFFIX_PATTERN = /^(?:0|[1-9]\d{0,8})$/
const CODE_PATTERN = /^[a-z0-9][a-z0-9_.-]{1,63}$/
const KEY_PATTERN = /^[A-Za-z0-9:._-]{4,128}$/
const ATTEMPT_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{24,96}$/
const PROBE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

export const isMigrationVersionV2 = (
  value: unknown
): value is typeof CONTINUITY_MIGRATION_VERSION =>
  value === CONTINUITY_MIGRATION_VERSION

export const isValidAccountId = (value: unknown): value is string =>
  isAccountId(value)

export const isCohortId = (value: unknown): value is string =>
  typeof value === 'string' && COHORT_ID_PATTERN.test(value)

export interface ParsedAppBuild {
  raw: string
  major: number
  minor: number
  patch: number
  build: number
  /** Fixed-width lexicographically sortable key for atomic SQLite comparisons. */
  sortKey: string
}

/**
 * Parses a strict `major.minor.patch` or `major.minor.patch+<build>` version
 * reusing `parseMinAppVersion` for the semver prefix. Rejects non-semver,
 * leading-zero, negative, or out-of-range values fail-closed.
 */
export const parseAppBuild = (value: unknown): ParsedAppBuild | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed !== value || trimmed.length === 0 || trimmed.length > 48) {
    return null
  }
  const plusIndex = trimmed.indexOf('+')
  const semverPart = plusIndex === -1 ? trimmed : trimmed.slice(0, plusIndex)
  const buildPart = plusIndex === -1 ? null : trimmed.slice(plusIndex + 1)

  const validSemver = parseMinAppVersion(semverPart)
  if (!validSemver || validSemver !== semverPart) return null

  const parts = semverPart.split('.')
  if (parts.length !== 3) return null
  const [majorStr, minorStr, patchStr] = parts
  for (const part of [majorStr, minorStr, patchStr]) {
    if (part.length > 1 && part.startsWith('0')) return null
  }
  const major = Number(majorStr)
  const minor = Number(minorStr)
  const patch = Number(patchStr)
  if (
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    !Number.isInteger(patch) ||
    major < 0 ||
    major > 999_999 ||
    minor < 0 ||
    minor > 999_999 ||
    patch < 0 ||
    patch > 999_999
  ) {
    return null
  }

  let build = 0
  if (buildPart !== null) {
    if (!BUILD_SUFFIX_PATTERN.test(buildPart)) return null
    build = Number(buildPart)
    if (!Number.isInteger(build) || build < 0 || build > 999_999_999) {
      return null
    }
  }

  const sortKey = `${String(major).padStart(6, '0')}.${String(minor).padStart(6, '0')}.${String(patch).padStart(6, '0')}+${String(build).padStart(9, '0')}`
  return { raw: trimmed, major, minor, patch, build, sortKey }
}

export const isAppBuild = (value: unknown): value is string =>
  parseAppBuild(value) !== null

export const appBuildSortKey = (value: string): string => {
  const parsed = parseAppBuild(value)
  if (!parsed) throw new Error('continuity: invalid appBuild')
  return parsed.sortKey
}

export const isContinuityPlatform = (
  value: unknown
): value is ContinuityPlatform =>
  typeof value === 'string' &&
  (CONTINUITY_PLATFORMS as readonly string[]).includes(value)

export const isDeviceMode = (value: unknown): value is ContinuityDeviceMode =>
  typeof value === 'string' &&
  (CONTINUITY_DEVICE_MODES as readonly string[]).includes(value)

export const isRecoveryMethod = (
  value: unknown
): value is ContinuityRecoveryMethod =>
  typeof value === 'string' &&
  (CONTINUITY_RECOVERY_METHODS as readonly string[]).includes(value)

export const isIncidentClass = (
  value: unknown
): value is ContinuityIncidentClass =>
  typeof value === 'string' &&
  (CONTINUITY_INCIDENT_CLASSES as readonly string[]).includes(value)

export const isProbePhase = (value: unknown): value is ContinuityProbePhase =>
  typeof value === 'string' &&
  (CONTINUITY_PROBE_PHASES as readonly string[]).includes(value)

export const isReasonCode = (value: unknown): value is string =>
  typeof value === 'string' && CODE_PATTERN.test(value)

export const isDedupKey = (value: unknown): value is string =>
  typeof value === 'string' && KEY_PATTERN.test(value)

export const isAttemptId = (value: unknown): value is string =>
  typeof value === 'string' && ATTEMPT_ID_PATTERN.test(value)

export const isChallengeToken = (value: unknown): value is string =>
  typeof value === 'string' && CHALLENGE_PATTERN.test(value)

export const isProbeObjectToken = (value: unknown): value is string =>
  typeof value === 'string' && PROBE_TOKEN_PATTERN.test(value)

/** Non-negative integer key epoch (`>= 0`). */
export const isKeyEpoch = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

/** Strictly positive integer generation (`> 0`). */
export const isPositiveGeneration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1

export const isPositiveEpoch = isPositiveGeneration

export const pauseReasonForIncidentClass = (
  incidentClass: ContinuityIncidentClass
): ContinuityPauseReason => {
  switch (incidentClass) {
    case 'data_loss':
      return 'incident_data_loss'
    case 'checksum_mismatch':
      return 'incident_checksum_mismatch'
    case 'lockout':
      return 'incident_lockout'
    case 'permission_regression':
      return 'incident_permission_regression'
    case 'accepted_downgrade':
      return 'incident_accepted_downgrade'
  }
}

export const emptyStickyIncidentsByClass = (): StickyIncidentsByClass => ({
  data_loss: 0,
  checksum_mismatch: 0,
  lockout: 0,
  permission_regression: 0,
  accepted_downgrade: 0,
})
