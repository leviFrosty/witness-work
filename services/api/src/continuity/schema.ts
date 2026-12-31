import { sql } from 'drizzle-orm'
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'
import {
  CONTINUITY_ALERT_DELIVERY_STATUSES,
  CONTINUITY_ASSIGNMENT_OUTCOMES,
  CONTINUITY_ATTEMPT_STATUSES,
  CONTINUITY_CHECK_STATUSES,
  CONTINUITY_COHORT_STATUSES,
  CONTINUITY_DEFAULTS,
  CONTINUITY_DEVICE_MODES,
  CONTINUITY_INCIDENT_CLASSES,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_OBSERVATION_KINDS,
  CONTINUITY_PAUSE_REASONS,
  CONTINUITY_PLATFORMS,
  CONTINUITY_PROBE_RECORD_STATES,
  CONTINUITY_RECOVERY_METHODS,
  CONTINUITY_ROLLOUT_STATUSES,
} from './contracts'

/**
 * Durable D1 schema for post-quantum migration continuity (migration version 2).
 *
 * Lives in `ACCOUNTS_DB` alongside the accounts tables, generated into
 * `migrations/accounts/`. Intentionally holds no cascading foreign keys to
 * `accounts`: frozen denominators, cohort membership, and sticky incident
 * totals must stay immutable even if an account is later changed or deleted.
 */

/**
 * Singleton rollout control row (`id = 1`). Missing row, unfrozen denominator,
 * or `status != 'active'` fails closed (default DENY in every environment).
 */
export const continuityRolloutState = sqliteTable('continuity_rollout_state', {
  /** Always 1 (singleton row). */
  id: integer('id').primaryKey(),
  migrationVersion: integer('migration_version')
    .notNull()
    .default(CONTINUITY_MIGRATION_VERSION),
  status: text('status', { enum: CONTINUITY_ROLLOUT_STATUSES })
    .notNull()
    .default('disabled'),
  /** Monotonic optimistic-concurrency version bumped on every control change. */
  stateVersion: integer('state_version').notNull().default(0),
  /** Currently active frozen cohort accepting new migration starts. */
  activeCohortId: text('active_cohort_id'),
  /** Strictly increasing rollout stage counter across enrolled cohorts. */
  stageOrder: integer('stage_order').notNull().default(0),
  /**
   * Single migration-wide frozen count of all eligible accounts WITH DATA.
   * Frozen once independent of cohort drafts/retries; never summed across cohorts.
   */
  eligibleWithDataPopulation: integer('eligible_with_data_population'),
  /** Separate frozen count of eligible no-data accounts. */
  eligibleNoDataPopulation: integer('eligible_no_data_population'),
  /** When the migration-wide eligible population denominator was frozen. */
  populationFrozenAt: integer('population_frozen_at', { mode: 'timestamp_ms' }),
  /** Minimum fixed appBuild required for new starts after remediation (null if unset). */
  minAppBuild: text('min_app_build'),
  /** Fixed-width canonical sort key for monotonic SQL comparisons of `minAppBuild`. */
  minAppBuildSortKey: text('min_app_build_sort_key'),
  pauseReason: text('pause_reason', { enum: CONTINUITY_PAUSE_REASONS }),
  pausedAt: integer('paused_at', { mode: 'timestamp_ms' }),
  /** Latest confirmed incident id that triggered or reinforced pause. */
  pauseIncidentId: integer('pause_incident_id'),
  /** Lifetime sticky confirmed incident counter; never reset on resume. */
  stickyIncidentTotal: integer('sticky_incident_total').notNull().default(0),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  /**
   * First confirmed incident id atomically latched for the active pause window
   * and cleared only on explicit resume. Establishes durable monotonic incident
   * membership (`id >= pause_first_incident_id`) immune to Worker clock skew.
   */
  pauseFirstIncidentId: integer('pause_first_incident_id'),
})

/**
 * Rollout cohorts. Must be frozen (`status = 'frozen'`, `frozen_at IS NOT NULL`)
 * before enrollment; once frozen, membership is immutable.
 */
export const continuityCohorts = sqliteTable(
  'continuity_cohorts',
  {
    cohortId: text('cohort_id').primaryKey(),
    migrationVersion: integer('migration_version')
      .notNull()
      .default(CONTINUITY_MIGRATION_VERSION),
    status: text('status', { enum: CONTINUITY_COHORT_STATUSES })
      .notNull()
      .default('draft'),
    stageOrder: integer('stage_order'),
    /** Planned cap for draft member additions in this cohort (never summed as coverage denominator). */
    plannedMemberCount: integer('planned_member_count').notNull(),
    /** Immutable member count stamped atomically at freeze time. */
    frozenMemberCount: integer('frozen_member_count'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    frozenAt: integer('frozen_at', { mode: 'timestamp_ms' }),
    activatedAt: integer('activated_at', { mode: 'timestamp_ms' }),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('continuity_cohorts_status_idx').on(t.status),
    index('continuity_cohorts_stage_idx').on(t.stageOrder),
  ]
)

/**
 * Distinct per-account cohort assignments for migration version 2.
 * `UNIQUE(account_id, migration_version)` prevents enrolling an account twice
 * across any cohorts for the same migration version.
 */
export const continuityAssignments = sqliteTable(
  'continuity_assignments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    cohortId: text('cohort_id')
      .notNull()
      .references(() => continuityCohorts.cohortId),
    /** Pseudonymous account id; never surfaced in dashboards, alerts, or logs. */
    accountId: text('account_id').notNull(),
    migrationVersion: integer('migration_version')
      .notNull()
      .default(CONTINUITY_MIGRATION_VERSION),
    /** Frozen prior-data classification before enrollment. */
    priorData: integer('prior_data', { mode: 'boolean' }).notNull(),
    /** Frozen canary designation allowing post-remediation canary rerun during pause. */
    isCanary: integer('is_canary', { mode: 'boolean' })
      .notNull()
      .default(false),
    platform: text('platform', { enum: CONTINUITY_PLATFORMS }).notNull(),
    /** Immutable frozen assignment appBuild recorded before cohort freeze. */
    appBuild: text('app_build').notNull(),
    /** Latest observed attempt appBuild (distinct from frozen assignment `appBuild`). */
    currentAppBuild: text('current_app_build'),
    /** AppBuild on which this assignment last verified (distinct from frozen assignment `appBuild`). */
    verifiedAppBuild: text('verified_app_build'),
    outcome: text('outcome', { enum: CONTINUITY_ASSIGNMENT_OUTCOMES })
      .notNull()
      .default('not_started'),
    /** Actual authenticated device mode of the verified attempt (never inferred from retries). */
    verifiedDeviceMode: text('verified_device_mode', {
      enum: CONTINUITY_DEVICE_MODES,
    }),
    /** True when verification succeeded after a retry, failed start, failed login, timeout, or incident. */
    verifiedAfterRetry: integer('verified_after_retry', { mode: 'boolean' }),
    currentAttemptId: text('current_attempt_id'),
    attemptCount: integer('attempt_count').notNull().default(0),
    failedStartCount: integer('failed_start_count').notNull().default(0),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    timedOutAttemptCount: integer('timed_out_attempt_count')
      .notNull()
      .default(0),
    hadIncident: integer('had_incident', { mode: 'boolean' })
      .notNull()
      .default(false),
    lastIncidentClass: text('last_incident_class', {
      enum: CONTINUITY_INCIDENT_CLASSES,
    }),
    /** Audited repair timestamp when a `pre_existing_issue` was reopened for genuine re-verification. */
    preExistingRepairedAt: integer('pre_existing_repaired_at', {
      mode: 'timestamp_ms',
    }),
    preExistingRepairCode: text('pre_existing_repair_code'),
    assignedAt: integer('assigned_at', { mode: 'timestamp_ms' }).notNull(),
    firstStartedAt: integer('first_started_at', { mode: 'timestamp_ms' }),
    lastActivityAt: integer('last_activity_at', { mode: 'timestamp_ms' }),
    verifiedAt: integer('verified_at', { mode: 'timestamp_ms' }),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    uniqueIndex('continuity_assignments_account_version_uniq').on(
      t.accountId,
      t.migrationVersion
    ),
    index('continuity_assignments_cohort_outcome_idx').on(
      t.cohortId,
      t.outcome
    ),
    index('continuity_assignments_platform_build_idx').on(
      t.platform,
      t.appBuild
    ),
  ]
)

/**
 * Individual staged migration / verification attempts for an assignment.
 * Each attempt carries a unique server-generated `challenge` and
 * `probeObjectToken`, an explicit `deviceMode` and `targetKeyEpoch`, and
 * tracks every server-side checkpoint independently of client reports.
 */
export const continuityAttempts = sqliteTable(
  'continuity_attempts',
  {
    /** Opaque random b64u attempt id; never exposed in dashboards/logs. */
    id: text('id').primaryKey(),
    assignmentId: integer('assignment_id')
      .notNull()
      .references(() => continuityAssignments.id),
    accountId: text('account_id').notNull(),
    cohortId: text('cohort_id').notNull(),
    migrationVersion: integer('migration_version')
      .notNull()
      .default(CONTINUITY_MIGRATION_VERSION),
    attemptNumber: integer('attempt_number').notNull(),
    isRetry: integer('is_retry', { mode: 'boolean' }).notNull().default(false),
    isRecovery: integer('is_recovery', { mode: 'boolean' })
      .notNull()
      .default(false),
    deviceMode: text('device_mode', { enum: CONTINUITY_DEVICE_MODES }).notNull(),
    targetKeyEpoch: integer('target_key_epoch').notNull(),
    hadPriorData: integer('had_prior_data', { mode: 'boolean' }).notNull(),
    platform: text('platform', { enum: CONTINUITY_PLATFORMS }).notNull(),
    appBuild: text('app_build').notNull(),
    /** Fixed-width canonical sort key for atomic SQL floor comparisons. */
    appBuildSortKey: text('app_build_sort_key').notNull(),
    /** Deduplicates retried start calls for the same account + version. */
    idempotencyKey: text('idempotency_key').notNull(),
    /** Server-generated challenge nonce binding client/recovery proofs to this attempt. */
    challenge: text('challenge').notNull(),
    /** Internal opaque object token tying ordered probe write -> read -> delete together. */
    probeObjectToken: text('probe_object_token').notNull(),
    /** Generation integer written during probe write and verified during probe read. */
    probeGeneration: integer('probe_generation'),
    status: text('status', { enum: CONTINUITY_ATTEMPT_STATUSES })
      .notNull()
      .default('started'),
    freshV2LoginStatus: text('fresh_v2_login_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('pending'),
    freshV2LoginAt: integer('fresh_v2_login_at', { mode: 'timestamp_ms' }),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    /** Required (`pending` -> `passed`) for `clean_device_restore`; `not_required` for `returning_device`. */
    cleanRecoveryProofStatus: text('clean_recovery_proof_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('not_required'),
    cleanRecoveryMethod: text('clean_recovery_method', {
      enum: CONTINUITY_RECOVERY_METHODS,
    }),
    cleanRecoveryVerifiedAt: integer('clean_recovery_verified_at', {
      mode: 'timestamp_ms',
    }),
    readRevisionsStatus: text('read_revisions_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('pending'),
    readRevisionsAt: integer('read_revisions_at', { mode: 'timestamp_ms' }),
    expectedRevisionCount: integer('expected_revision_count'),
    observedRevisionCount: integer('observed_revision_count'),
    probeWriteStatus: text('probe_write_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('pending'),
    probeReadStatus: text('probe_read_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('pending'),
    probeDeleteStatus: text('probe_delete_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('pending'),
    probeCompletedAt: integer('probe_completed_at', { mode: 'timestamp_ms' }),
    membershipStatus: text('membership_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('pending'),
    membershipCheckedAt: integer('membership_checked_at', {
      mode: 'timestamp_ms',
    }),
    expectedMembershipCount: integer('expected_membership_count'),
    observedMembershipCount: integer('observed_membership_count'),
    clientResultStatus: text('client_result_status', {
      enum: CONTINUITY_CHECK_STATUSES,
    })
      .notNull()
      .default('pending'),
    clientResultAt: integer('client_result_at', { mode: 'timestamp_ms' }),
    failureCode: text('failure_code'),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).notNull(),
    deadlineAt: integer('deadline_at', { mode: 'timestamp_ms' }).notNull(),
    lastObservedAt: integer('last_observed_at', { mode: 'timestamp_ms' }),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    /**
     * Durable `MAX(continuity_remediations.id)` latched when this attempt was
     * inserted. Ensures pre-remediation recovery attempts can never count as
     * post-remediation verifications or canary reruns even under clock skew or
     * same-millisecond timestamps.
     */
    remediationWatermark: integer('remediation_watermark').notNull().default(0),
  },
  (t) => [
    uniqueIndex('continuity_attempts_idempotency_uniq').on(
      t.accountId,
      t.migrationVersion,
      t.idempotencyKey
    ),
    index('continuity_attempts_assignment_idx').on(
      t.assignmentId,
      t.attemptNumber
    ),
    index('continuity_attempts_status_deadline_idx').on(t.status, t.deadlineAt),
    index('continuity_attempts_canary_idx').on(
      t.deviceMode,
      t.hadPriorData,
      t.status,
      t.completedAt
    ),
  ]
)

/**
 * Deduplication ledger for retried observation and start-failure callbacks.
 */
export const continuityObservations = sqliteTable(
  'continuity_observations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    scopeKey: text('scope_key').notNull(),
    observationKind: text('observation_kind', {
      enum: CONTINUITY_OBSERVATION_KINDS,
    }).notNull(),
    dedupKey: text('dedup_key').notNull(),
    outcome: text('outcome').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    uniqueIndex('continuity_observations_dedup_uniq').on(
      t.scopeKey,
      t.observationKind,
      t.dedupKey
    ),
  ]
)

/**
 * Confirmed severe continuity incidents. Each confirmed incident atomically
 * pauses all new migration starts, increments sticky totals, and requires
 * explicit operator acknowledgement + durable remediation + post-remediation
 * ledger reverification + fresh clean-device canary rerun before resume.
 */
export const continuityIncidents = sqliteTable(
  'continuity_incidents',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    incidentClass: text('incident_class', {
      enum: CONTINUITY_INCIDENT_CLASSES,
    }).notNull(),
    summaryCode: text('summary_code').notNull(),
    cohortId: text('cohort_id').notNull(),
    /** Internal integer link to the assignment; never returned in APIs/logs. */
    assignmentId: integer('assignment_id'),
    migrationVersion: integer('migration_version')
      .notNull()
      .default(CONTINUITY_MIGRATION_VERSION),
    platform: text('platform', { enum: CONTINUITY_PLATFORMS }).notNull(),
    appBuild: text('app_build').notNull(),
    hadPriorData: integer('had_prior_data', { mode: 'boolean' }).notNull(),
    /** Internal retry deduplication key; never returned in APIs/logs. */
    dedupKey: text('dedup_key').notNull(),
    triggeredPause: integer('triggered_pause', { mode: 'boolean' })
      .notNull()
      .default(true),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    acknowledgedAt: integer('acknowledged_at', { mode: 'timestamp_ms' }),
    acknowledgedCode: text('acknowledged_code'),
  },
  (t) => [
    uniqueIndex('continuity_incidents_dedup_uniq').on(
      t.migrationVersion,
      t.incidentClass,
      t.dedupKey
    ),
    index('continuity_incidents_cohort_idx').on(t.cohortId, t.incidentClass),
    index('continuity_incidents_ack_idx').on(t.acknowledgedAt),
  ]
)

/**
 * Durable operator remediation records linked to confirmed incidents.
 * Establishes the `remediated_at` cutoff timestamp after which genuine
 * server-side reverification of affected accounts, affected groups, and a
 * fresh clean-device canary rerun must complete before resume is allowed.
 */
export const continuityRemediations = sqliteTable(
  'continuity_remediations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    incidentId: integer('incident_id')
      .notNull()
      .references(() => continuityIncidents.id),
    remediationCode: text('remediation_code').notNull(),
    fixedAppBuild: text('fixed_app_build').notNull(),
    fixedAppBuildSortKey: text('fixed_app_build_sort_key').notNull(),
    remediatedAt: integer('remediated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    uniqueIndex('continuity_remediations_incident_uniq').on(t.incidentId),
    index('continuity_remediations_at_idx').on(t.remediatedAt),
  ]
)

/**
 * Durable record and delivery/retry state of sanitized owner alerts emitted on
 * auto-pause incidents. Contains strictly non-identifying metadata only.
 */
export const continuityOwnerAlerts = sqliteTable(
  'continuity_owner_alerts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    incidentId: integer('incident_id')
      .notNull()
      .references(() => continuityIncidents.id),
    incidentClass: text('incident_class', {
      enum: CONTINUITY_INCIDENT_CLASSES,
    }).notNull(),
    summaryCode: text('summary_code').notNull(),
    cohortId: text('cohort_id').notNull(),
    platform: text('platform', { enum: CONTINUITY_PLATFORMS }).notNull(),
    appBuild: text('app_build').notNull(),
    hadPriorData: integer('had_prior_data', { mode: 'boolean' }).notNull(),
    stickyIncidentTotal: integer('sticky_incident_total').notNull(),
    dispatchedAt: integer('dispatched_at', { mode: 'timestamp_ms' }).notNull(),
    deliveryStatus: text('delivery_status', {
      enum: CONTINUITY_ALERT_DELIVERY_STATUSES,
    })
      .notNull()
      .default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts')
      .notNull()
      .default(CONTINUITY_DEFAULTS.alertMaxAttempts),
    nextRetryAt: integer('next_retry_at', { mode: 'timestamp_ms' }),
    lastAttemptAt: integer('last_attempt_at', { mode: 'timestamp_ms' }),
    deliveredAt: integer('delivered_at', { mode: 'timestamp_ms' }),
    lastErrorCode: text('last_error_code'),
  },
  (t) => [
    uniqueIndex('continuity_owner_alerts_incident_uniq').on(t.incidentId),
    index('continuity_owner_alerts_delivery_idx').on(
      t.deliveryStatus,
      t.nextRetryAt
    ),
  ]
)

/**
 * Isolated encrypted probe storage for post-quantum continuity roundtrips
 * (migration version 2). Completely separate from user backup/sync/photo
 * slots and R2 buckets.
 *
 * Enforces one immutable probe per attempt (`UNIQUE(attempt_id)`), with a
 * strictly positive monotonic server-assigned `object_generation` that is
 * never reused even after pruning. Ciphertext (`blob_b64`) is wiped to NULL
 * on authorized delete or bounded orphan expiry, and tombstones prevent
 * resurrection after delete.
 *
 * Records only objective server-observed write/read/delete/absence receipts;
 * never infers client plaintext match or marks continuity verification passed.
 */
export const continuityProbes = sqliteTable(
  'continuity_probes',
  {
    /** Strictly positive, monotonic server-assigned generation (>= 1). */
    objectGeneration: integer('object_generation').primaryKey({
      autoIncrement: true,
    }),
    /** One immutable probe per attempt; tombstone prevents resurrection after delete. */
    attemptId: text('attempt_id')
      .notNull()
      .references(() => continuityAttempts.id),
    /** Pseudonymous account id bound at write; never logged or surfaced. */
    accountId: text('account_id').notNull(),
    migrationVersion: integer('migration_version')
      .notNull()
      .default(CONTINUITY_MIGRATION_VERSION),
    /** Key epoch bound to account, proof, session, and attempt at write. */
    keyEpoch: integer('key_epoch').notNull(),
    /** Committed `account_proofs.generation` bound at write. */
    committedGeneration: integer('committed_generation').notNull(),
    state: text('state', { enum: CONTINUITY_PROBE_RECORD_STATES })
      .notNull()
      .default('active'),
    /** Canonical b64u of the opaque encrypted probe blob (1..4096 bytes); NULL once cleared. */
    blobB64: text('blob_b64'),
    /** Original ciphertext byte length while active; NULL once cleared. */
    blobSize: integer('blob_size'),
    /** Live v2 session that created the probe; distinct session required for verify GET. */
    writeSessionId: text('write_session_id').notNull(),
    writtenAt: integer('written_at', { mode: 'timestamp_ms' }).notNull(),
    /** First distinct live v2 session observed reading the active probe. */
    readSessionId: text('read_session_id'),
    readAt: integer('read_at', { mode: 'timestamp_ms' }),
    readCount: integer('read_count').notNull().default(0),
    /** Live v2 session observed performing authorized DELETE on an active probe. */
    deleteSessionId: text('delete_session_id'),
    deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),
    /** Post-delete GET by the writer, deleter, or authorized replacement omitting the generation. */
    postDeleteAbsenceConfirmedAt: integer('post_delete_absence_confirmed_at', {
      mode: 'timestamp_ms',
    }),
    /** Bounded orphan expiry timestamp: <= MIN(attempt.deadline_at, written_at + ttl). */
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    /** Set only when swept by bounded orphan cleanup (never records a delete receipt). */
    expiredAt: integer('expired_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    uniqueIndex('continuity_probes_attempt_uniq').on(t.attemptId),
    index('continuity_probes_account_idx').on(t.accountId, t.migrationVersion),
    index('continuity_probes_state_expires_idx').on(t.state, t.expiresAt),
  ]
)

/**
 * Durable per-attempt evidence for post-0016 v2 returning-device recovery
 * attempts (`continuity_attempts` with `migration_version = 2`,
 * `is_recovery = 1`, `device_mode = 'returning_device'`).
 *
 * Rows are created automatically by SQLite migration triggers on newly
 * inserted matching attempts (never backfilled for pre-0016 attempts, whose
 * missing evidence remains unknown) and latch `probe_created = 1` atomically
 * when a `continuity_probes` row is inserted, surviving probe deletion,
 * expiry, and tombstone pruning. `verification_started` is reserved for a
 * future atomic pre-verification claim.
 *
 * Holds only an opaque `attempt_id` foreign key (`ON DELETE CASCADE`) and two
 * monotonic 0/1 flags — no account identifiers, secrets, dates, or payloads.
 */
export const continuityRecoveryEvidence = sqliteTable(
  'continuity_recovery_evidence',
  {
    /** Opaque attempt id referencing a tracked post-0016 returning-device recovery attempt. */
    attemptId: text('attempt_id')
      .primaryKey()
      .references(() => continuityAttempts.id, { onDelete: 'cascade' }),
    /** Monotonic 0 -> 1 flag set atomically by trigger when a probe is created. */
    probeCreated: integer('probe_created').notNull().default(0),
    /** Monotonic 0 -> 1 flag reserved for future atomic pre-verification claim. */
    verificationStarted: integer('verification_started').notNull().default(0),
  },
  (t) => [
    check(
      'continuity_recovery_evidence_probe_created_check',
      sql`${t.probeCreated} IN (0, 1)`
    ),
    check(
      'continuity_recovery_evidence_verification_started_check',
      sql`${t.verificationStarted} IN (0, 1)`
    ),
  ]
)
