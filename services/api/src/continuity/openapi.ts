import { describeRoute } from 'hono-openapi'
import { z } from 'zod'
import {
  errorResponse,
  jsonBody,
  jsonResponse,
  rateLimitedResponse,
  serverErrorResponse,
} from '../openapi/schemas'
import {
  CONTINUITY_ALERT_DELIVERY_STATUSES,
  CONTINUITY_COHORT_STATUSES,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_INCIDENT_CLASSES,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_PAUSE_REASONS,
  CONTINUITY_PLATFORMS,
  CONTINUITY_ROLLOUT_STATUSES,
} from './contracts'

const adminErrors = {
  400: errorResponse('Malformed JSON or invalid field.', [
    'bad_request',
    'confirmation_required',
    'empty_cohort',
    'exceeds_planned_members',
    'invalid_fixed_app_build',
  ]),
  404: errorResponse(
    'Missing/wrong `x-ww-admin-token`, `ACCOUNTS_DB` absent, or target resource not found.',
    ['not_found', 'cohort_not_found', 'incident_not_found']
  ),
  409: errorResponse(
    'State conflict, frozen/duplicate assignment, unacknowledged incident, or blocked expansion/resume.',
    [
      'population_already_frozen',
      'cohort_exists',
      'cohort_frozen',
      'cohort_already_frozen',
      'cohort_not_frozen',
      'cohort_already_enrolled',
      'duplicate_assignment',
      'exceeds_planned_members',
      'exceeds_frozen_population',
      'first_cohort_must_be_canary',
      'expansion_blocked',
      'state_version_conflict',
      'rollout_not_paused',
      'unacknowledged_incidents',
      'remediation_required',
      'remediation_already_recorded',
      'affected_accounts_not_reverified',
      'affected_groups_not_reverified',
      'clean_device_canary_rerun_required',
      'pause_incident_mismatch',
    ]
  ),
  ...rateLimitedResponse,
  ...serverErrorResponse,
}

const cohortId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/)
  .meta({ description: 'Sanitized cohort identifier (non-PII stage name).' })

const appBuild = z
  .string()
  .regex(/^[A-Za-z0-9._+-]{1,48}$/)
  .meta({ description: 'App version/build label (e.g. `1.45.0+120`).' })

const platform = z.enum(CONTINUITY_PLATFORMS)
const incidentClass = z.enum(CONTINUITY_INCIDENT_CLASSES)

const stickyIncidentsByClassSchema = z.object({
  data_loss: z.number().int(),
  checksum_mismatch: z.number().int(),
  lockout: z.number().int(),
  permission_regression: z.number().int(),
  accepted_downgrade: z.number().int(),
})

const metricsBucketSchema = z.object({
  eligibleWithDataPopulation: z.number().int().nullable(),
  eligibleNoDataPopulation: z.number().int().nullable(),
  assignedTotal: z.number().int(),
  coverageRate: z.number().nullable(),
  assignedWithData: z.number().int(),
  assignedNoData: z.number().int(),
  verifiedTotal: z.number().int(),
  verifiedWithData: z.number().int(),
  verifiedNoData: z.number().int(),
  verifiedWithDataRate: z.number().nullable(),
  verifiedNoDataRate: z.number().nullable(),
  verifiedOverallRate: z.number().nullable(),
  cleanDeviceRestoreVerifiedCount: z.number().int(),
  returningDeviceVerifiedCount: z.number().int(),
  cleanDeviceRestoreVerifiedWithDataCount: z.number().int(),
  returningDeviceVerifiedWithDataCount: z.number().int(),
  cleanDeviceRestoreVerifiedNoDataCount: z.number().int(),
  returningDeviceVerifiedNoDataCount: z.number().int(),
  firstPassVerifiedCount: z.number().int(),
  retriedVerifiedCount: z.number().int(),
  notStartedCount: z.number().int(),
  startFailedCount: z.number().int(),
  totalFailedStarts: z.number().int(),
  inProgressCount: z.number().int(),
  stalledCount: z.number().int(),
  missingCount: z.number().int(),
  pendingCount: z.number().int(),
  failedCount: z.number().int(),
  preExistingCount: z.number().int(),
  failedLoginTotal: z.number().int(),
  timedOutAttemptTotal: z.number().int(),
  oldestPendingAt: z.number().int().nullable(),
  oldestPendingAgeMs: z.number().int().nullable(),
  stickyIncidentTotal: z.number().int(),
  stickyIncidentsByClass: stickyIncidentsByClassSchema,
})

const expansionGateSchema = z.object({
  canExpand: z.boolean(),
  blockedReasons: z.array(z.string()),
  blockingCounts: z.object({
    missing: z.number().int(),
    inProgress: z.number().int(),
    stalled: z.number().int(),
    failed: z.number().int(),
    preExisting: z.number().int(),
    unacknowledgedIncidents: z.number().int(),
    cleanDeviceCanaryVerifiedWithData: z.number().int(),
  }),
})

const resumeGateSchema = z.object({
  canResume: z.boolean(),
  blockedReasons: z.array(z.string()),
  unacknowledgedIncidents: z.number().int(),
  unremediatedIncidents: z.number().int(),
  latestRemediatedAt: z.number().int().nullable(),
  affectedAccountsUnverified: z.number().int(),
  affectedGroupsUnverified: z.number().int(),
  freshCleanDeviceCanaryVerified: z.boolean(),
})

const cohortSummarySchema = z.object({
  cohortId,
  migrationVersion: z.literal(CONTINUITY_MIGRATION_VERSION),
  status: z.enum(CONTINUITY_COHORT_STATUSES),
  stageOrder: z.number().int().nullable(),
  plannedMemberCount: z.number().int(),
  frozenMemberCount: z.number().int().nullable(),
  createdAt: z.number().int(),
  frozenAt: z.number().int().nullable(),
  activatedAt: z.number().int().nullable(),
  completedAt: z.number().int().nullable(),
  metrics: metricsBucketSchema,
})

const sanitizedIncidentSchema = z.object({
  incidentNumber: z.number().int(),
  incidentClass,
  summaryCode: z.string(),
  cohortId,
  platform,
  appBuild,
  hadPriorData: z.boolean(),
  triggeredPause: z.boolean(),
  createdAt: z.number().int(),
  acknowledgedAt: z.number().int().nullable(),
  acknowledgedCode: z.string().nullable(),
  remediatedAt: z.number().int().nullable(),
  remediationCode: z.string().nullable(),
  fixedAppBuild: appBuild.nullable(),
})

const sanitizedAlertSchema = z.object({
  event: z.literal('continuity_rollout_auto_paused'),
  severity: z.literal('critical'),
  migrationVersion: z.literal(CONTINUITY_MIGRATION_VERSION),
  incidentNumber: z.number().int(),
  incidentClass,
  summaryCode: z.string(),
  cohortId,
  platform,
  appBuild,
  hadPriorData: z.boolean(),
  rolloutStatus: z.literal('paused'),
  stickyIncidentTotal: z.number().int(),
  verificationAndRecoveryOpen: z.literal(true),
  occurredAt: z.string(),
  deliveryStatus: z.enum(CONTINUITY_ALERT_DELIVERY_STATUSES),
  attemptCount: z.number().int(),
  maxAttempts: z.number().int(),
  nextRetryAt: z.number().int().nullable(),
  lastAttemptAt: z.number().int().nullable(),
  deliveredAt: z.number().int().nullable(),
  lastErrorCode: z.string().nullable(),
})

export const continuityDashboardDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Continuity rollout aggregate dashboard',
  description:
    'Returns strictly aggregate post-quantum migration v2 continuity metrics, single frozen migration-wide coverage rate (`verifiedWithData / eligibleWithDataPopulation`), separate group rates, authenticated deviceMode totals, expansion/resume gates, and sanitized incidents/alerts. Never includes account ids, attempt ids, content, or fingerprints.',
  security: [{ adminToken: [] }],
  parameters: [
    {
      name: 'cohortId',
      in: 'query',
      required: false,
      description: 'Optional cohort id filter.',
      schema: { type: 'string' },
    },
    {
      name: 'includeDrafts',
      in: 'query',
      required: false,
      description: 'Set to `true` to include draft cohorts in `byCohort`.',
      schema: { type: 'string', enum: ['true', 'false'] },
    },
  ],
  responses: {
    200: jsonResponse(
      'Aggregate continuity rollout dashboard.',
      z.object({
        ok: z.literal(true),
        dashboard: z.object({
          generatedAt: z.number().int(),
          rollout: z.object({
            migrationVersion: z.literal(CONTINUITY_MIGRATION_VERSION),
            status: z.enum(CONTINUITY_ROLLOUT_STATUSES),
            stateVersion: z.number().int(),
            activeCohortId: cohortId.nullable(),
            stageOrder: z.number().int(),
            eligibleWithDataPopulation: z.number().int().nullable(),
            eligibleNoDataPopulation: z.number().int().nullable(),
            populationFrozenAt: z.number().int().nullable(),
            minAppBuild: appBuild.nullable(),
            verificationAndRecoveryOpen: z.literal(true),
            pauseReason: z.enum(CONTINUITY_PAUSE_REASONS).nullable(),
            pausedAt: z.number().int().nullable(),
            pauseFirstIncidentNumber: z.number().int().nullable(),
            pauseIncidentNumber: z.number().int().nullable(),
            unacknowledgedIncidentCount: z.number().int(),
            pendingOwnerAlertCount: z.number().int(),
            failedOwnerAlertCount: z.number().int(),
            ownerAlertConfigured: z.boolean(),
            stickyIncidentTotal: z.number().int(),
            stickyIncidentsByClass: stickyIncidentsByClassSchema,
            expansionGate: expansionGateSchema,
            resumeGate: resumeGateSchema,
          }),
          totals: metricsBucketSchema,
          byCohort: z.array(cohortSummarySchema),
          byBuild: z.array(
            z.object({ appBuild, metrics: metricsBucketSchema })
          ),
          byPlatform: z.array(
            z.object({ platform, metrics: metricsBucketSchema })
          ),
          byCohortBuildPlatform: z.array(
            z.object({
              cohortId,
              appBuild,
              platform,
              metrics: metricsBucketSchema,
            })
          ),
          incidents: z.array(sanitizedIncidentSchema),
          alerts: z.array(sanitizedAlertSchema),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityFreezePopulationDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Freeze the migration-wide eligible population denominator',
  description:
    'Freezes the single migration-wide denominator of eligible accounts with data (and separately no-data accounts) once, independent of cohort drafts and retries. Immutable once frozen.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      eligibleWithDataPopulation: z.number().int().positive(),
      eligibleNoDataPopulation: z.number().int().nonnegative().optional(),
      confirm: z.literal(CONTINUITY_CONFIRMATIONS.freezePopulation),
    })
  ),
  responses: {
    200: jsonResponse(
      'Migration-wide eligible population frozen.',
      z.object({
        ok: z.literal(true),
        population: z.object({
          migrationVersion: z.literal(CONTINUITY_MIGRATION_VERSION),
          eligibleWithDataPopulation: z.number().int(),
          eligibleNoDataPopulation: z.number().int(),
          populationFrozenAt: z.number().int(),
          stateVersion: z.number().int(),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityCreateCohortDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Create a draft continuity rollout cohort',
  description:
    'Creates a new draft migration v2 cohort with a planned member cap. Draft cohorts cannot start migrations until populated, frozen, and explicitly enrolled.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      cohortId,
      plannedMemberCount: z.number().int().positive(),
    })
  ),
  responses: {
    201: jsonResponse(
      'Draft cohort created.',
      z.object({
        ok: z.literal(true),
        cohort: z.object({
          cohortId,
          migrationVersion: z.literal(CONTINUITY_MIGRATION_VERSION),
          status: z.literal('draft'),
          plannedMemberCount: z.number().int(),
          createdAt: z.number().int(),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityAddMembersDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Add accounts to a draft continuity cohort',
  description:
    'Assigns accounts (with frozen `priorData`, optional `isCanary`, `platform`, and `appBuild`) to a draft cohort. Enforces distinct assignment per `(accountId, migrationVersion=2)` and refuses frozen cohorts. Never returns account ids.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      cohortId,
      members: z.array(
        z.object({
          accountId: z.string().meta({ description: 'Account identifier.' }),
          priorData: z.boolean(),
          isCanary: z.boolean().optional(),
          platform,
          appBuild,
        })
      ),
    })
  ),
  responses: {
    200: jsonResponse(
      'Aggregate counts after adding members.',
      z.object({
        ok: z.literal(true),
        cohortId,
        addedCount: z.number().int(),
        assignedCount: z.number().int(),
        plannedMemberCount: z.number().int(),
      })
    ),
    ...adminErrors,
  },
})

export const continuityFreezeCohortDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Freeze a draft continuity cohort before enrollment',
  description:
    'Atomically freezes a non-empty draft cohort so its member list and denominator become immutable before activation or expansion.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(z.object({ cohortId })),
  responses: {
    200: jsonResponse(
      'Cohort frozen.',
      z.object({
        ok: z.literal(true),
        cohort: z.object({
          cohortId,
          migrationVersion: z.literal(CONTINUITY_MIGRATION_VERSION),
          status: z.literal('frozen'),
          frozenMemberCount: z.number().int(),
          plannedMemberCount: z.number().int(),
          frozenAt: z.number().int(),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityExpandRolloutDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Activate or expand continuity rollout to a frozen cohort',
  description:
    'Enrolls a frozen cohort as the active migration stage. Blocked unless migration-wide population is frozen, rollout is not paused, zero incidents are unacknowledged, prior enrolled cohorts have zero missing/in-progress/stalled/failed/pre-existing accounts, and (for stages > 1) an authentic `clean_device_restore` with-data canary has verified.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      cohortId,
      expectedStateVersion: z.number().int().nonnegative(),
      confirm: z.literal(CONTINUITY_CONFIRMATIONS.expandRollout),
    })
  ),
  responses: {
    200: jsonResponse(
      'Rollout activated/expanded.',
      z.object({
        ok: z.literal(true),
        rollout: z.object({
          status: z.literal('active'),
          stateVersion: z.number().int(),
          activeCohortId: cohortId,
          stageOrder: z.number().int(),
          activatedAt: z.number().int(),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityPauseRolloutDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Pause all new continuity migration starts',
  description:
    'Manually pauses all new migration starts atomically while keeping verification and recovery open for already-started accounts.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      expectedStateVersion: z.number().int().nonnegative(),
      reason: z.string(),
    })
  ),
  responses: {
    200: jsonResponse(
      'Rollout paused.',
      z.object({
        ok: z.literal(true),
        rollout: z.object({
          status: z.literal('paused'),
          stateVersion: z.number().int(),
          pauseReason: z.literal('manual'),
          pausedAt: z.number().int(),
          verificationAndRecoveryOpen: z.literal(true),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityAcknowledgeIncidentDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Acknowledge a confirmed continuity incident',
  description:
    'Records explicit operator acknowledgement for a confirmed incident. Never resumes migration starts on its own.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      incidentNumber: z.number().int().positive(),
      acknowledgedCode: z.string(),
      confirm: z.literal(CONTINUITY_CONFIRMATIONS.acknowledgeIncident),
    })
  ),
  responses: {
    200: jsonResponse(
      'Incident acknowledged.',
      z.object({
        ok: z.literal(true),
        incidentNumber: z.number().int(),
        acknowledgedAt: z.number().int(),
        acknowledgedCode: z.string(),
        remainingUnacknowledged: z.number().int(),
      })
    ),
    ...adminErrors,
  },
})

export const continuityRecordRemediationDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Record durable remediation and minimum fixed app build for an incident',
  description:
    'Records a durable remediation cutoff timestamp and raises `minAppBuild` to `fixedAppBuild` so builds below the fix are denied. Never fakes reverification or canary completion.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      incidentNumber: z.number().int().positive(),
      remediationCode: z.string(),
      fixedAppBuild: appBuild,
      confirm: z.literal(CONTINUITY_CONFIRMATIONS.recordRemediation),
    })
  ),
  responses: {
    200: jsonResponse(
      'Remediation recorded.',
      z.object({
        ok: z.literal(true),
        remediation: z.object({
          incidentNumber: z.number().int(),
          remediationCode: z.string(),
          fixedAppBuild: appBuild,
          minAppBuild: appBuild,
          remediatedAt: z.number().int(),
          stateVersion: z.number().int(),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityResumeRolloutDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Resume continuity migration starts after all post-incident gates pass',
  description:
    'Re-opens new starts for the active frozen cohort (or resets to `disabled` if paused before first cohort activation). For incident pauses, atomically enforces acknowledgement, durable remediation, post-remediation reverification of affected accounts and groups, and a fresh post-remediation `clean_device_restore` with-data canary. Never resets sticky incident totals.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      expectedStateVersion: z.number().int().nonnegative(),
      expectedPauseIncidentNumber: z.number().int().positive().nullable(),
      confirm: z.literal(CONTINUITY_CONFIRMATIONS.resumeStarts),
      reason: z.string(),
    })
  ),
  responses: {
    200: jsonResponse(
      'Rollout resumed (or reset to disabled if no active cohort).',
      z.object({
        ok: z.literal(true),
        rollout: z.object({
          status: z.enum(['active', 'disabled']),
          stateVersion: z.number().int(),
          activeCohortId: cohortId.nullable(),
          minAppBuild: appBuild.nullable(),
          stickyIncidentTotal: z.number().int(),
        }),
      })
    ),
    ...adminErrors,
  },
})

export const continuityReopenPreExistingDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Reopen a repaired pre_existing_issue assignment for genuine v2 verification',
  description:
    'Audited post-repair transition moving an assignment from `pre_existing_issue` to `failed` so it can run a genuine v2 verification attempt. Never forces `verified`, never removes the account from the frozen denominator, and never echoes `accountId`.',
  security: [{ adminToken: [] }],
  requestBody: jsonBody(
    z.object({
      accountId: z.string(),
      repairCode: z.string(),
      confirm: z.literal(CONTINUITY_CONFIRMATIONS.reopenPreExisting),
    })
  ),
  responses: {
    200: jsonResponse(
      'Assignment reopened for genuine verification retry.',
      z.object({
        ok: z.literal(true),
        cohortId,
        outcome: z.literal('failed'),
        repairedAt: z.number().int(),
      })
    ),
    ...adminErrors,
  },
})

export const continuitySweepTimeoutsDocs = describeRoute({
  tags: ['Admin'],
  summary: 'Sweep timed-out continuity verification attempts',
  description:
    'Transitions overdue in-flight verification attempts to `timed_out` and marks their in-progress assignments as `stalled`.',
  security: [{ adminToken: [] }],
  responses: {
    200: jsonResponse(
      'Aggregate counts of timed-out attempts and stalled assignments.',
      z.object({
        ok: z.literal(true),
        timedOutAttempts: z.number().int(),
        stalledAssignments: z.number().int(),
      })
    ),
    ...adminErrors,
  },
})
