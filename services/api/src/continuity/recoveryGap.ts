import { isContinuityProbeCanonicalId16 } from '@shared/continuity/probe'
import { and, asc, eq, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import {
  CONTINUITY_MIGRATION_VERSION,
  isCohortId,
  isContinuityPlatform,
  isValidAccountId,
  parseAppBuild,
  type ContinuityAttemptStatus,
  type ContinuityPlatform,
} from './contracts'
import type { ContinuityDb } from './guard'
import {
  continuityAttempts,
  continuityIncidents,
  continuityObservations,
  continuityProbes,
  continuityRecoveryEvidence,
  continuityRemediations,
} from './schema'

/**
 * Bounded, read-only Drizzle D1 batch statement builder and pure result
 * validator for post-quantum continuity recovery gap eligibility (migration
 * version 2).
 *
 * Purpose & boundaries:
 * - Supports the next extension to `recoveryAuthority.ts`: determining whether
 *   a terminal baseline attempt (`source`, e.g. attempt A) and a live,
 *   unexpired current `returning_device` recovery attempt (`dest`, e.g.
 *   attempt C) are separated exclusively by 1..8 consecutive guard-created
 *   `returning_device` recovery retry attempts that expired completely unused
 *   (e.g. attempt B's start response was lost before any verification or probe
 *   activity began).
 * - Strictly read-only: emits `SELECT` statements only, never inserts or
 *   backfills `continuity_recovery_evidence`, and performs zero state
 *   mutations.
 * - Composes inside the caller's single atomic `db.batch([...])` transaction
 *   using only trusted `accountId`, `sourceAttemptId`, and `destAttemptId`, so
 *   all gap reads share the exact same SQLite snapshot as `recoveryAuthority`.
 * - Makes NO standalone authorization decision: returns only ordered internal
 *   `skippedAttemptIds` as eligibility data when eligible, or a static
 *   non-secret reason code when ineligible. Full session, proof, rollout,
 *   cohort, binding, incident, remediation, build-floor, server-claim, and
 *   client protections remain composed by `recoveryAuthority.ts` and future
 *   PRs.
 * - Fails closed on any missing/pre-0016 evidence row, ambiguity, overflow,
 *   duplicate/aliased rows, non-consecutive numbering, timestamp disorder,
 *   touched observation fields/counters/nulls, linked probes/observations/
 *   incidents, or malformed raw SQLite values (including boolean and timestamp
 *   coercion).
 * - Never surfaces secrets (`challenge`, `probeObjectToken`, `idempotencyKey`),
 *   account IDs, or raw database values in return values or errors, and never
 *   logs.
 */

export const CONTINUITY_RECOVERY_GAP_MIN_SKIPPED = 1 as const
export const CONTINUITY_RECOVERY_GAP_MAX_SKIPPED = 8 as const
/** Source + up to 8 skipped attempts + destination = 10 window rows. */
export const CONTINUITY_RECOVERY_GAP_MAX_WINDOW_ROWS = 10 as const
/** Fetch one extra row (`11`) to detect overflow while strictly bounding reads. */
export const CONTINUITY_RECOVERY_GAP_QUERY_LIMIT = 11 as const
/** Conservative upper bound per statement (far below D1's 100-parameter cap). */
export const CONTINUITY_RECOVERY_GAP_MAX_D1_PARAMS = 32 as const

export interface RecoveryGapQueryInput {
  accountId: string
  sourceAttemptId: string
  destAttemptId: string
}

export interface RecoveryGapValidationInput extends RecoveryGapQueryInput {
  /** Authoritative server wall-clock time in epoch ms. */
  now: number
}

export type RecoveryGapIneligibleReason =
  | 'invalid_input'
  | 'malformed_result'
  | 'endpoints_missing'
  | 'no_gap'
  | 'gap_too_large'
  | 'row_overflow'
  | 'invalid_endpoint'
  | 'endpoint_mismatch'
  | 'duplicate_or_extra_attempt'
  | 'non_consecutive_attempts'
  | 'attempt_after_destination'
  | 'malformed_attempt_row'
  | 'invalid_timestamp_order'
  | 'skipped_attempt_not_expired'
  | 'skipped_attempt_not_eligible'
  | 'skipped_attempt_touched'
  | 'skipped_attempt_has_probe'
  | 'skipped_attempt_has_observation'
  | 'skipped_attempt_has_incident'
  | 'missing_recovery_evidence'
  | 'recovery_evidence_marked'
  | 'malformed_recovery_evidence'

export type RecoveryGapEligibilityResult =
  | {
      readonly eligible: true
      /** Ordered (ascending `attemptNumber`) internal IDs of the 1..8 skipped attempts ONLY. */
      readonly skippedAttemptIds: readonly string[]
    }
  | {
      readonly eligible: false
      readonly reason: RecoveryGapIneligibleReason
    }

export interface RecoveryGapSummaryRow {
  totalScopedRows: unknown
  sourcePresent: unknown
  destPresent: unknown
  malformedScopedRowCount: unknown
  otherAtSourceNumberCount: unknown
  otherAtDestNumberCount: unknown
  afterDestCount: unknown
  inGapCount: unknown
  windowRowCount: unknown
}

export interface RecoveryGapWindowRow {
  id: unknown
  assignmentId: unknown
  accountId: unknown
  cohortId: unknown
  migrationVersion: unknown
  attemptNumber: unknown
  isRetry: unknown
  isRecovery: unknown
  deviceMode: unknown
  targetKeyEpoch: unknown
  hadPriorData: unknown
  platform: unknown
  appBuild: unknown
  appBuildSortKey: unknown
  status: unknown
  failureCode: unknown
  startedAt: unknown
  deadlineAt: unknown
  lastObservedAt: unknown
  completedAt: unknown
  remediationWatermark: unknown
  probeGeneration: unknown
  freshV2LoginStatus: unknown
  freshV2LoginAt: unknown
  failedLoginCount: unknown
  cleanRecoveryProofStatus: unknown
  cleanRecoveryMethod: unknown
  cleanRecoveryVerifiedAt: unknown
  readRevisionsStatus: unknown
  readRevisionsAt: unknown
  expectedRevisionCount: unknown
  observedRevisionCount: unknown
  probeWriteStatus: unknown
  probeReadStatus: unknown
  probeDeleteStatus: unknown
  probeCompletedAt: unknown
  membershipStatus: unknown
  membershipCheckedAt: unknown
  expectedMembershipCount: unknown
  observedMembershipCount: unknown
  clientResultStatus: unknown
  clientResultAt: unknown
  hasValidGuardTokens: unknown
  hasTokenCollision: unknown
  rawSqliteTypesValid: unknown
  skippedObservationTypesValid: unknown
  evidenceAttemptId: unknown
  evidenceProbeCreated: unknown
  evidenceVerificationStarted: unknown
  evidenceSqliteTypesValid: unknown
  hasProbe: unknown
  hasObservation: unknown
  hasLinkedIncident: unknown
}

const QUERY_INPUT_KEYS = new Set([
  'accountId',
  'sourceAttemptId',
  'destAttemptId',
])

const VALIDATION_INPUT_KEYS = new Set([
  'accountId',
  'sourceAttemptId',
  'destAttemptId',
  'now',
])

const TERMINAL_SOURCE_STATUSES = new Set<ContinuityAttemptStatus>([
  'failed',
  'timed_out',
  'superseded',
  'verified',
])

const LIVE_DEST_STATUSES = new Set<ContinuityAttemptStatus>([
  'started',
  'verifying',
])

const EXPECTED_SKIPPED_FAILURE_CODE = 'attempt_timed_out' as const
const EXPECTED_DEVICE_MODE = 'returning_device' as const

const ineligible = (
  reason: RecoveryGapIneligibleReason
): RecoveryGapEligibilityResult =>
  Object.freeze({
    eligible: false,
    reason,
  })

const isStrictPlainObject = (
  value: unknown
): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const hasExactKeys = (
  obj: Record<string, unknown>,
  expected: ReadonlySet<string>
): boolean => {
  const keys = Object.keys(obj)
  if (keys.length !== expected.size) return false
  for (const key of keys) {
    if (!expected.has(key)) return false
  }
  return true
}

const isSafeNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isPositiveSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1

const isValidTimestampMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/**
 * Strict raw SQLite boolean-integer validator (`0` or `1` as JS `number`).
 * Intentionally rejects JS booleans (`true`/`false`), strings (`'0'`/`'1'`),
 * floats (`1.5`), out-of-range integers (`2`, `-1`), `null`, and `undefined`.
 */
const isStrictSqliteBoolInt = (value: unknown): value is 0 | 1 =>
  typeof value === 'number' && (value === 0 || value === 1)

interface NormalizedQueryInput {
  readonly accountId: string
  readonly sourceAttemptId: string
  readonly destAttemptId: string
}

interface NormalizedValidationInput extends NormalizedQueryInput {
  readonly now: number
}

const snapshotQueryInput = (input: unknown): NormalizedQueryInput | null => {
  try {
    if (!isStrictPlainObject(input) || !hasExactKeys(input, QUERY_INPUT_KEYS)) {
      return null
    }
    const accountId = input.accountId
    const sourceAttemptId = input.sourceAttemptId
    const destAttemptId = input.destAttemptId
    if (
      !isValidAccountId(accountId) ||
      !isContinuityProbeCanonicalId16(sourceAttemptId) ||
      !isContinuityProbeCanonicalId16(destAttemptId) ||
      sourceAttemptId === destAttemptId
    ) {
      return null
    }
    return Object.freeze({ accountId, sourceAttemptId, destAttemptId })
  } catch {
    return null
  }
}

const snapshotValidationInput = (
  input: unknown
): NormalizedValidationInput | null => {
  try {
    if (
      !isStrictPlainObject(input) ||
      !hasExactKeys(input, VALIDATION_INPUT_KEYS)
    ) {
      return null
    }
    const accountId = input.accountId
    const sourceAttemptId = input.sourceAttemptId
    const destAttemptId = input.destAttemptId
    const now = input.now
    if (
      !isValidAccountId(accountId) ||
      !isContinuityProbeCanonicalId16(sourceAttemptId) ||
      !isContinuityProbeCanonicalId16(destAttemptId) ||
      sourceAttemptId === destAttemptId ||
      !isValidTimestampMs(now)
    ) {
      return null
    }
    return Object.freeze({ accountId, sourceAttemptId, destAttemptId, now })
  } catch {
    return null
  }
}

const isUsableContinuityDb = (db: unknown): db is ContinuityDb => {
  try {
    return (
      db !== null &&
      typeof db === 'object' &&
      typeof (db as ContinuityDb).select === 'function'
    )
  } catch {
    return false
  }
}

const buildGapSummaryStatement = (
  db: ContinuityDb,
  input: NormalizedQueryInput
) => {
  const { accountId, sourceAttemptId, destAttemptId } = input
  const gapSrc = alias(continuityAttempts, 'gap_src')
  const gapDst = alias(continuityAttempts, 'gap_dst')

  const srcJoinCond = and(
    sql`typeof(${gapSrc.id}) = 'text'`,
    eq(gapSrc.id, sourceAttemptId),
    sql`typeof(${gapSrc.accountId}) = 'text'`,
    eq(gapSrc.accountId, accountId),
    sql`typeof(${gapSrc.migrationVersion}) = 'integer'`,
    eq(gapSrc.migrationVersion, CONTINUITY_MIGRATION_VERSION)
  )

  const dstJoinCond = and(
    sql`typeof(${gapDst.id}) = 'text'`,
    eq(gapDst.id, destAttemptId),
    sql`typeof(${gapDst.accountId}) = 'text'`,
    eq(gapDst.accountId, accountId),
    sql`typeof(${gapDst.migrationVersion}) = 'integer'`,
    eq(gapDst.migrationVersion, CONTINUITY_MIGRATION_VERSION)
  )

  return db
    .select({
      totalScopedRows: sql<unknown>`COUNT(*)`,
      sourcePresent: sql<unknown>`COALESCE(MAX(CASE
        WHEN ${gapSrc.id} IS NOT NULL THEN 1 ELSE 0
      END), 0)`,
      destPresent: sql<unknown>`COALESCE(MAX(CASE
        WHEN ${gapDst.id} IS NOT NULL THEN 1 ELSE 0
      END), 0)`,
      malformedScopedRowCount: sql<unknown>`COALESCE(SUM(CASE
        WHEN typeof(${continuityAttempts.id}) != 'text'
          OR typeof(${continuityAttempts.accountId}) != 'text'
          OR ${continuityAttempts.accountId} != ${accountId}
          OR typeof(${continuityAttempts.migrationVersion}) != 'integer'
          OR ${continuityAttempts.migrationVersion} != ${CONTINUITY_MIGRATION_VERSION}
          OR typeof(${continuityAttempts.assignmentId}) != 'integer'
          OR ${continuityAttempts.assignmentId} < 1
          OR (${gapSrc.assignmentId} IS NOT NULL AND (typeof(${gapSrc.assignmentId}) != 'integer' OR ${continuityAttempts.assignmentId} != ${gapSrc.assignmentId}))
          OR (${gapDst.assignmentId} IS NOT NULL AND (typeof(${gapDst.assignmentId}) != 'integer' OR ${continuityAttempts.assignmentId} != ${gapDst.assignmentId}))
          OR typeof(${continuityAttempts.attemptNumber}) != 'integer'
          OR ${continuityAttempts.attemptNumber} < 1
        THEN 1
        ELSE 0
      END), 0)`,
      otherAtSourceNumberCount: sql<unknown>`COALESCE(SUM(CASE
        WHEN ${gapSrc.id} IS NOT NULL
          AND typeof(${gapSrc.attemptNumber}) = 'integer'
          AND typeof(${continuityAttempts.attemptNumber}) = 'integer'
          AND ${continuityAttempts.attemptNumber} = ${gapSrc.attemptNumber}
          AND ${continuityAttempts.id} != ${gapSrc.id}
        THEN 1
        ELSE 0
      END), 0)`,
      otherAtDestNumberCount: sql<unknown>`COALESCE(SUM(CASE
        WHEN ${gapDst.id} IS NOT NULL
          AND typeof(${gapDst.attemptNumber}) = 'integer'
          AND typeof(${continuityAttempts.attemptNumber}) = 'integer'
          AND ${continuityAttempts.attemptNumber} = ${gapDst.attemptNumber}
          AND ${continuityAttempts.id} != ${gapDst.id}
        THEN 1
        ELSE 0
      END), 0)`,
      afterDestCount: sql<unknown>`COALESCE(SUM(CASE
        WHEN ${gapDst.id} IS NOT NULL
          AND typeof(${gapDst.attemptNumber}) = 'integer'
          AND typeof(${continuityAttempts.attemptNumber}) = 'integer'
          AND ${continuityAttempts.attemptNumber} > ${gapDst.attemptNumber}
        THEN 1
        ELSE 0
      END), 0)`,
      inGapCount: sql<unknown>`COALESCE(SUM(CASE
        WHEN ${gapSrc.id} IS NOT NULL
          AND ${gapDst.id} IS NOT NULL
          AND typeof(${gapSrc.attemptNumber}) = 'integer'
          AND typeof(${gapDst.attemptNumber}) = 'integer'
          AND typeof(${continuityAttempts.attemptNumber}) = 'integer'
          AND ${continuityAttempts.attemptNumber} > ${gapSrc.attemptNumber}
          AND ${continuityAttempts.attemptNumber} < ${gapDst.attemptNumber}
        THEN 1
        ELSE 0
      END), 0)`,
      windowRowCount: sql<unknown>`COALESCE(SUM(CASE
        WHEN ${gapSrc.id} IS NOT NULL
          AND ${gapDst.id} IS NOT NULL
          AND typeof(${gapSrc.attemptNumber}) = 'integer'
          AND typeof(${gapDst.attemptNumber}) = 'integer'
          AND typeof(${continuityAttempts.attemptNumber}) = 'integer'
          AND ${continuityAttempts.attemptNumber} >= ${gapSrc.attemptNumber}
          AND ${continuityAttempts.attemptNumber} <= ${gapDst.attemptNumber}
        THEN 1
        ELSE 0
      END), 0)`,
    })
    .from(continuityAttempts)
    .leftJoin(gapSrc, srcJoinCond)
    .leftJoin(gapDst, dstJoinCond)
    .where(
      sql`(
        (
          ${continuityAttempts.accountId} = ${accountId}
          AND (
            typeof(${continuityAttempts.migrationVersion}) != 'integer'
            OR ${continuityAttempts.migrationVersion} = ${CONTINUITY_MIGRATION_VERSION}
          )
        )
        OR ${continuityAttempts.assignmentId} IN (
          SELECT endpoint.assignment_id
          FROM ${continuityAttempts} AS endpoint
          WHERE endpoint.id IN (${sourceAttemptId}, ${destAttemptId})
            AND endpoint.account_id = ${accountId}
            AND endpoint.migration_version = ${CONTINUITY_MIGRATION_VERSION}
            AND typeof(endpoint.assignment_id) = 'integer'
        )
      )`
    )
}

const buildGapWindowStatement = (
  db: ContinuityDb,
  input: NormalizedQueryInput
) => {
  const { accountId, sourceAttemptId, destAttemptId } = input
  const gapSrc = alias(continuityAttempts, 'gap_src')
  const gapDst = alias(continuityAttempts, 'gap_dst')
  const gapEv = alias(continuityRecoveryEvidence, 'gap_ev')

  const srcJoinCond = and(
    sql`typeof(${gapSrc.id}) = 'text'`,
    eq(gapSrc.id, sourceAttemptId),
    sql`typeof(${gapSrc.accountId}) = 'text'`,
    eq(gapSrc.accountId, accountId),
    sql`typeof(${gapSrc.migrationVersion}) = 'integer'`,
    eq(gapSrc.migrationVersion, CONTINUITY_MIGRATION_VERSION)
  )

  const dstJoinCond = and(
    sql`typeof(${gapDst.id}) = 'text'`,
    eq(gapDst.id, destAttemptId),
    sql`typeof(${gapDst.accountId}) = 'text'`,
    eq(gapDst.accountId, accountId),
    sql`typeof(${gapDst.migrationVersion}) = 'integer'`,
    eq(gapDst.migrationVersion, CONTINUITY_MIGRATION_VERSION)
  )

  return db
    .select({
      // Raw projections bypass Drizzle boolean/timestamp_ms driver coercion so
      // malformed SQLite storage values cannot be silently coerced.
      id: sql<unknown>`${continuityAttempts.id}`,
      assignmentId: sql<unknown>`${continuityAttempts.assignmentId}`,
      accountId: sql<unknown>`${continuityAttempts.accountId}`,
      cohortId: sql<unknown>`${continuityAttempts.cohortId}`,
      migrationVersion: sql<unknown>`${continuityAttempts.migrationVersion}`,
      attemptNumber: sql<unknown>`${continuityAttempts.attemptNumber}`,
      isRetry: sql<unknown>`${continuityAttempts.isRetry}`,
      isRecovery: sql<unknown>`${continuityAttempts.isRecovery}`,
      deviceMode: sql<unknown>`${continuityAttempts.deviceMode}`,
      targetKeyEpoch: sql<unknown>`${continuityAttempts.targetKeyEpoch}`,
      hadPriorData: sql<unknown>`${continuityAttempts.hadPriorData}`,
      platform: sql<unknown>`${continuityAttempts.platform}`,
      appBuild: sql<unknown>`${continuityAttempts.appBuild}`,
      appBuildSortKey: sql<unknown>`${continuityAttempts.appBuildSortKey}`,
      status: sql<unknown>`${continuityAttempts.status}`,
      failureCode: sql<unknown>`${continuityAttempts.failureCode}`,
      startedAt: sql<unknown>`${continuityAttempts.startedAt}`,
      deadlineAt: sql<unknown>`${continuityAttempts.deadlineAt}`,
      lastObservedAt: sql<unknown>`${continuityAttempts.lastObservedAt}`,
      completedAt: sql<unknown>`${continuityAttempts.completedAt}`,
      remediationWatermark: sql<unknown>`${continuityAttempts.remediationWatermark}`,
      probeGeneration: sql<unknown>`${continuityAttempts.probeGeneration}`,
      freshV2LoginStatus: sql<unknown>`${continuityAttempts.freshV2LoginStatus}`,
      freshV2LoginAt: sql<unknown>`${continuityAttempts.freshV2LoginAt}`,
      failedLoginCount: sql<unknown>`${continuityAttempts.failedLoginCount}`,
      cleanRecoveryProofStatus: sql<unknown>`${continuityAttempts.cleanRecoveryProofStatus}`,
      cleanRecoveryMethod: sql<unknown>`${continuityAttempts.cleanRecoveryMethod}`,
      cleanRecoveryVerifiedAt: sql<unknown>`${continuityAttempts.cleanRecoveryVerifiedAt}`,
      readRevisionsStatus: sql<unknown>`${continuityAttempts.readRevisionsStatus}`,
      readRevisionsAt: sql<unknown>`${continuityAttempts.readRevisionsAt}`,
      expectedRevisionCount: sql<unknown>`${continuityAttempts.expectedRevisionCount}`,
      observedRevisionCount: sql<unknown>`${continuityAttempts.observedRevisionCount}`,
      probeWriteStatus: sql<unknown>`${continuityAttempts.probeWriteStatus}`,
      probeReadStatus: sql<unknown>`${continuityAttempts.probeReadStatus}`,
      probeDeleteStatus: sql<unknown>`${continuityAttempts.probeDeleteStatus}`,
      probeCompletedAt: sql<unknown>`${continuityAttempts.probeCompletedAt}`,
      membershipStatus: sql<unknown>`${continuityAttempts.membershipStatus}`,
      membershipCheckedAt: sql<unknown>`${continuityAttempts.membershipCheckedAt}`,
      expectedMembershipCount: sql<unknown>`${continuityAttempts.expectedMembershipCount}`,
      observedMembershipCount: sql<unknown>`${continuityAttempts.observedMembershipCount}`,
      clientResultStatus: sql<unknown>`${continuityAttempts.clientResultStatus}`,
      clientResultAt: sql<unknown>`${continuityAttempts.clientResultAt}`,
      // Validate secret guard tokens inside SQLite so raw challenge,
      // probeObjectToken, and idempotencyKey never leave D1 into gap rows.
      hasValidGuardTokens: sql<unknown>`CASE
        WHEN typeof(${continuityAttempts.idempotencyKey}) = 'text'
          AND length(${continuityAttempts.idempotencyKey}) BETWEEN 4 AND 128
          AND instr(${continuityAttempts.idempotencyKey}, char(0)) = 0
          AND ${continuityAttempts.idempotencyKey} NOT GLOB '*[^A-Za-z0-9:._-]*'
          AND typeof(${continuityAttempts.challenge}) = 'text'
          AND length(${continuityAttempts.challenge}) = 32
          AND length(CAST(${continuityAttempts.challenge} AS BLOB)) = 32
          AND ${continuityAttempts.challenge} NOT GLOB '*[^A-Za-z0-9_-]*'
          AND typeof(${continuityAttempts.probeObjectToken}) = 'text'
          AND length(${continuityAttempts.probeObjectToken}) = 22
          AND length(CAST(${continuityAttempts.probeObjectToken} AS BLOB)) = 22
          AND substr(${continuityAttempts.probeObjectToken}, -1) IN ('A', 'Q', 'g', 'w')
          AND ${continuityAttempts.probeObjectToken} NOT GLOB '*[^A-Za-z0-9_-]*'
        THEN 1
        ELSE 0
      END`,
      hasTokenCollision: sql<unknown>`CASE
        WHEN ${continuityAttempts.challenge} = ${continuityAttempts.probeObjectToken}
          OR ${continuityAttempts.id} = ${continuityAttempts.challenge}
          OR ${continuityAttempts.id} = ${continuityAttempts.probeObjectToken}
          OR EXISTS (
            SELECT 1 FROM ${continuityAttempts} AS other_att
            WHERE other_att.id != ${continuityAttempts.id}
              AND (
                other_att.assignment_id = ${continuityAttempts.assignmentId}
                OR (
                  other_att.account_id = ${continuityAttempts.accountId}
                  AND (
                    typeof(other_att.migration_version) != 'integer'
                    OR other_att.migration_version = ${CONTINUITY_MIGRATION_VERSION}
                  )
                )
              )
              AND (
                other_att.challenge = ${continuityAttempts.challenge}
                OR other_att.probe_object_token = ${continuityAttempts.probeObjectToken}
                OR other_att.idempotency_key = ${continuityAttempts.idempotencyKey}
              )
          )
        THEN 1
        ELSE 0
      END`,
      // Verify exact SQLite storage classes (catches REAL 1.0 vs INTEGER 1,
      // TEXT numbers/booleans, and BLOBs before JS receives the values).
      rawSqliteTypesValid: sql<unknown>`CASE
        WHEN typeof(${continuityAttempts.id}) = 'text'
          AND typeof(${continuityAttempts.assignmentId}) = 'integer'
          AND typeof(${continuityAttempts.accountId}) = 'text'
          AND typeof(${continuityAttempts.cohortId}) = 'text'
          AND typeof(${continuityAttempts.migrationVersion}) = 'integer'
          AND typeof(${continuityAttempts.attemptNumber}) = 'integer'
          AND typeof(${continuityAttempts.isRetry}) = 'integer'
          AND typeof(${continuityAttempts.isRecovery}) = 'integer'
          AND typeof(${continuityAttempts.deviceMode}) = 'text'
          AND typeof(${continuityAttempts.targetKeyEpoch}) = 'integer'
          AND typeof(${continuityAttempts.hadPriorData}) = 'integer'
          AND typeof(${continuityAttempts.platform}) = 'text'
          AND typeof(${continuityAttempts.appBuild}) = 'text'
          AND typeof(${continuityAttempts.appBuildSortKey}) = 'text'
          AND typeof(${continuityAttempts.status}) = 'text'
          AND (${continuityAttempts.failureCode} IS NULL OR typeof(${continuityAttempts.failureCode}) = 'text')
          AND typeof(${continuityAttempts.startedAt}) = 'integer'
          AND typeof(${continuityAttempts.deadlineAt}) = 'integer'
          AND (${continuityAttempts.completedAt} IS NULL OR typeof(${continuityAttempts.completedAt}) = 'integer')
          AND typeof(${continuityAttempts.remediationWatermark}) = 'integer'
        THEN 1
        ELSE 0
      END`,
      skippedObservationTypesValid: sql<unknown>`CASE
        WHEN ${continuityAttempts.probeGeneration} IS NULL
          AND typeof(${continuityAttempts.freshV2LoginStatus}) = 'text'
          AND ${continuityAttempts.freshV2LoginAt} IS NULL
          AND typeof(${continuityAttempts.failedLoginCount}) = 'integer'
          AND typeof(${continuityAttempts.cleanRecoveryProofStatus}) = 'text'
          AND ${continuityAttempts.cleanRecoveryMethod} IS NULL
          AND ${continuityAttempts.cleanRecoveryVerifiedAt} IS NULL
          AND typeof(${continuityAttempts.readRevisionsStatus}) = 'text'
          AND ${continuityAttempts.readRevisionsAt} IS NULL
          AND ${continuityAttempts.expectedRevisionCount} IS NULL
          AND ${continuityAttempts.observedRevisionCount} IS NULL
          AND typeof(${continuityAttempts.probeWriteStatus}) = 'text'
          AND typeof(${continuityAttempts.probeReadStatus}) = 'text'
          AND typeof(${continuityAttempts.probeDeleteStatus}) = 'text'
          AND ${continuityAttempts.probeCompletedAt} IS NULL
          AND typeof(${continuityAttempts.membershipStatus}) = 'text'
          AND ${continuityAttempts.membershipCheckedAt} IS NULL
          AND ${continuityAttempts.expectedMembershipCount} IS NULL
          AND ${continuityAttempts.observedMembershipCount} IS NULL
          AND typeof(${continuityAttempts.clientResultStatus}) = 'text'
          AND ${continuityAttempts.clientResultAt} IS NULL
          AND typeof(${continuityAttempts.failureCode}) = 'text'
          AND ${continuityAttempts.lastObservedAt} IS NULL
        THEN 1
        ELSE 0
      END`,
      evidenceAttemptId: sql<unknown>`${gapEv.attemptId}`,
      evidenceProbeCreated: sql<unknown>`${gapEv.probeCreated}`,
      evidenceVerificationStarted: sql<unknown>`${gapEv.verificationStarted}`,
      evidenceSqliteTypesValid: sql<unknown>`CASE
        WHEN ${gapEv.attemptId} IS NULL THEN NULL
        WHEN typeof(${gapEv.attemptId}) = 'text'
          AND typeof(${gapEv.probeCreated}) = 'integer'
          AND typeof(${gapEv.verificationStarted}) = 'integer'
        THEN 1
        ELSE 0
      END`,
      hasProbe: sql<unknown>`CASE
        WHEN EXISTS (
          SELECT 1 FROM ${continuityProbes} AS p
          WHERE p.attempt_id = ${continuityAttempts.id}
        )
        THEN 1
        ELSE 0
      END`,
      hasObservation: sql<unknown>`CASE
        WHEN EXISTS (
          SELECT 1 FROM ${continuityObservations} AS o
          WHERE o.scope_key = ('attempt:' || ${continuityAttempts.id})
            OR o.scope_key = ${continuityAttempts.id}
        )
        THEN 1
        ELSE 0
      END`,
      // Incident deduplication keys can be opaque. Only a remediation already
      // recorded when this attempt opened can exclude an earlier incident.
      hasLinkedIncident: sql<unknown>`CASE
        WHEN EXISTS (
          SELECT 1 FROM ${continuityIncidents} AS i
          LEFT JOIN ${continuityRemediations} AS r ON r.incident_id = i.id
          WHERE (
            typeof(i.dedup_key) = 'text'
            AND typeof(${continuityAttempts.id}) = 'text'
            AND length(${continuityAttempts.id}) >= 16
            AND instr(i.dedup_key, ${continuityAttempts.id}) > 0
          )
          OR (
            (
              i.assignment_id = ${continuityAttempts.assignmentId}
              OR i.assignment_id IS NULL
            )
            AND typeof(i.dedup_key) != 'text'
          )
          OR (
            (
              i.assignment_id = ${continuityAttempts.assignmentId}
              OR (
                i.assignment_id IS NULL
                AND i.cohort_id IN ('unscoped', ${continuityAttempts.cohortId})
              )
            )
            AND (
              typeof(i.created_at) != 'integer'
              OR i.created_at >= ${continuityAttempts.startedAt}
              OR r.id IS NULL
              OR r.id > ${continuityAttempts.remediationWatermark}
            )
          )
        )
        THEN 1
        ELSE 0
      END`,
    })
    .from(continuityAttempts)
    .leftJoin(gapSrc, srcJoinCond)
    .leftJoin(gapDst, dstJoinCond)
    .leftJoin(gapEv, eq(gapEv.attemptId, continuityAttempts.id))
    .where(
      sql`(
        ${continuityAttempts.accountId} = ${accountId}
        AND typeof(${continuityAttempts.migrationVersion}) = 'integer'
        AND ${continuityAttempts.migrationVersion} = ${CONTINUITY_MIGRATION_VERSION}
        AND (
          ${continuityAttempts.id} = ${sourceAttemptId}
          OR ${continuityAttempts.id} = ${destAttemptId}
          OR (
            ${gapSrc.id} IS NOT NULL
            AND ${gapDst.id} IS NOT NULL
            AND typeof(${gapSrc.attemptNumber}) = 'integer'
            AND typeof(${gapDst.attemptNumber}) = 'integer'
            AND typeof(${continuityAttempts.attemptNumber}) = 'integer'
            AND ${continuityAttempts.attemptNumber} >= ${gapSrc.attemptNumber}
            AND ${continuityAttempts.attemptNumber} <= ${gapSrc.attemptNumber} + ${CONTINUITY_RECOVERY_GAP_MAX_SKIPPED + 1}
            AND ${continuityAttempts.attemptNumber} <= ${gapDst.attemptNumber}
          )
        )
      )`
    )
    .orderBy(asc(continuityAttempts.attemptNumber), asc(continuityAttempts.id))
    .limit(CONTINUITY_RECOVERY_GAP_QUERY_LIMIT)
}

export type RecoveryGapSummaryStatement = ReturnType<
  typeof buildGapSummaryStatement
>
export type RecoveryGapWindowStatement = ReturnType<
  typeof buildGapWindowStatement
>
export type RecoveryGapBatchStatements = readonly [
  RecoveryGapSummaryStatement,
  RecoveryGapWindowStatement,
]
export type RecoveryGapBatchResultTuple = readonly [
  readonly RecoveryGapSummaryRow[],
  readonly RecoveryGapWindowRow[],
]

export type BuildRecoveryGapBatchStatementsResult =
  | {
      readonly ok: true
      readonly statements: RecoveryGapBatchStatements
    }
  | {
      readonly ok: false
      readonly reason: 'invalid_input'
    }

/**
 * Builds the bounded, strictly read-only Drizzle D1 batch statements for
 * recovery gap eligibility evaluation. Intended to be spread into the same
 * atomic `db.batch([...])` transaction as `recoveryAuthority.ts`.
 */
export const buildRecoveryGapBatchStatements = (
  db: ContinuityDb,
  input: RecoveryGapQueryInput
): BuildRecoveryGapBatchStatementsResult => {
  if (!isUsableContinuityDb(db)) {
    return Object.freeze({ ok: false, reason: 'invalid_input' })
  }
  const snap = snapshotQueryInput(input)
  if (!snap) {
    return Object.freeze({ ok: false, reason: 'invalid_input' })
  }
  try {
    const summaryStatement = buildGapSummaryStatement(db, snap)
    const windowStatement = buildGapWindowStatement(db, snap)
    return Object.freeze({
      ok: true,
      statements: Object.freeze([
        summaryStatement,
        windowStatement,
      ] as const),
    })
  } catch {
    return Object.freeze({ ok: false, reason: 'invalid_input' })
  }
}

interface ParsedSummary {
  readonly totalScopedRows: number
  readonly sourcePresent: 0 | 1
  readonly destPresent: 0 | 1
  readonly malformedScopedRowCount: number
  readonly otherAtSourceNumberCount: number
  readonly otherAtDestNumberCount: number
  readonly afterDestCount: number
  readonly inGapCount: number
  readonly windowRowCount: number
}

const parseSummaryRow = (raw: unknown): ParsedSummary | null => {
  if (!isStrictPlainObject(raw)) return null
  const totalScopedRows = raw.totalScopedRows
  const sourcePresent = raw.sourcePresent
  const destPresent = raw.destPresent
  const malformedScopedRowCount = raw.malformedScopedRowCount
  const otherAtSourceNumberCount = raw.otherAtSourceNumberCount
  const otherAtDestNumberCount = raw.otherAtDestNumberCount
  const afterDestCount = raw.afterDestCount
  const inGapCount = raw.inGapCount
  const windowRowCount = raw.windowRowCount

  if (
    !isSafeNonNegativeInt(totalScopedRows) ||
    !isStrictSqliteBoolInt(sourcePresent) ||
    !isStrictSqliteBoolInt(destPresent) ||
    !isSafeNonNegativeInt(malformedScopedRowCount) ||
    !isSafeNonNegativeInt(otherAtSourceNumberCount) ||
    !isSafeNonNegativeInt(otherAtDestNumberCount) ||
    !isSafeNonNegativeInt(afterDestCount) ||
    !isSafeNonNegativeInt(inGapCount) ||
    !isSafeNonNegativeInt(windowRowCount)
  ) {
    return null
  }

  return {
    totalScopedRows,
    sourcePresent,
    destPresent,
    malformedScopedRowCount,
    otherAtSourceNumberCount,
    otherAtDestNumberCount,
    afterDestCount,
    inGapCount,
    windowRowCount,
  }
}

interface ParsedCommonAttemptRow {
  readonly id: string
  readonly assignmentId: number
  readonly accountId: string
  readonly cohortId: string
  readonly migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  readonly attemptNumber: number
  readonly isRetry: 0 | 1
  readonly isRecovery: 0 | 1
  readonly deviceMode: string
  readonly targetKeyEpoch: number
  readonly hadPriorData: 0 | 1
  readonly platform: ContinuityPlatform
  readonly appBuild: string
  readonly appBuildSortKey: string
  readonly status: string
  readonly failureCode: string | null
  readonly startedAt: number
  readonly deadlineAt: number
  readonly completedAt: number | null
  readonly remediationWatermark: number
  readonly hasValidGuardTokens: 0 | 1
  readonly hasTokenCollision: 0 | 1
  readonly rawSqliteTypesValid: 0 | 1
}

const parseCommonAttemptRow = (
  raw: Record<string, unknown>
): ParsedCommonAttemptRow | null => {
  const id = raw.id
  const assignmentId = raw.assignmentId
  const accountId = raw.accountId
  const cohortId = raw.cohortId
  const migrationVersion = raw.migrationVersion
  const attemptNumber = raw.attemptNumber
  const isRetry = raw.isRetry
  const isRecovery = raw.isRecovery
  const deviceMode = raw.deviceMode
  const targetKeyEpoch = raw.targetKeyEpoch
  const hadPriorData = raw.hadPriorData
  const platform = raw.platform
  const appBuild = raw.appBuild
  const appBuildSortKey = raw.appBuildSortKey
  const status = raw.status
  const failureCode = raw.failureCode
  const startedAt = raw.startedAt
  const deadlineAt = raw.deadlineAt
  const completedAt = raw.completedAt
  const remediationWatermark = raw.remediationWatermark
  const hasValidGuardTokens = raw.hasValidGuardTokens
  const hasTokenCollision = raw.hasTokenCollision
  const rawSqliteTypesValid = raw.rawSqliteTypesValid

  if (
    !isStrictSqliteBoolInt(rawSqliteTypesValid) ||
    rawSqliteTypesValid !== 1 ||
    !isStrictSqliteBoolInt(hasValidGuardTokens) ||
    hasValidGuardTokens !== 1 ||
    !isStrictSqliteBoolInt(hasTokenCollision) ||
    hasTokenCollision !== 0 ||
    !isContinuityProbeCanonicalId16(id) ||
    !isPositiveSafeInt(assignmentId) ||
    !isValidAccountId(accountId) ||
    !isCohortId(cohortId) ||
    migrationVersion !== CONTINUITY_MIGRATION_VERSION ||
    !isPositiveSafeInt(attemptNumber) ||
    !isStrictSqliteBoolInt(isRetry) ||
    !isStrictSqliteBoolInt(isRecovery) ||
    typeof deviceMode !== 'string' ||
    !isSafeNonNegativeInt(targetKeyEpoch) ||
    !isStrictSqliteBoolInt(hadPriorData) ||
    !isContinuityPlatform(platform) ||
    typeof appBuild !== 'string' ||
    typeof appBuildSortKey !== 'string' ||
    typeof status !== 'string' ||
    (failureCode !== null && typeof failureCode !== 'string') ||
    !isValidTimestampMs(startedAt) ||
    !isValidTimestampMs(deadlineAt) ||
    startedAt >= deadlineAt ||
    (completedAt !== null && !isValidTimestampMs(completedAt)) ||
    !isSafeNonNegativeInt(remediationWatermark)
  ) {
    return null
  }

  const parsedBuild = parseAppBuild(appBuild)
  if (!parsedBuild || parsedBuild.sortKey !== appBuildSortKey) {
    return null
  }

  return {
    id,
    assignmentId,
    accountId,
    cohortId,
    migrationVersion,
    attemptNumber,
    isRetry,
    isRecovery,
    deviceMode,
    targetKeyEpoch,
    hadPriorData,
    platform,
    appBuild,
    appBuildSortKey,
    status,
    failureCode,
    startedAt,
    deadlineAt,
    completedAt,
    remediationWatermark,
    hasValidGuardTokens,
    hasTokenCollision,
    rawSqliteTypesValid,
  }
}

const isSkippedObservationStateUntouched = (
  raw: Record<string, unknown>
): boolean => {
  if (
    !isStrictSqliteBoolInt(raw.skippedObservationTypesValid) ||
    raw.skippedObservationTypesValid !== 1
  ) {
    return false
  }
  return (
    raw.probeGeneration === null &&
    raw.freshV2LoginStatus === 'pending' &&
    raw.freshV2LoginAt === null &&
    raw.failedLoginCount === 0 &&
    raw.cleanRecoveryProofStatus === 'not_required' &&
    raw.cleanRecoveryMethod === null &&
    raw.cleanRecoveryVerifiedAt === null &&
    raw.readRevisionsStatus === 'pending' &&
    raw.readRevisionsAt === null &&
    raw.expectedRevisionCount === null &&
    raw.observedRevisionCount === null &&
    raw.probeWriteStatus === 'pending' &&
    raw.probeReadStatus === 'pending' &&
    raw.probeDeleteStatus === 'pending' &&
    raw.probeCompletedAt === null &&
    raw.membershipStatus === 'pending' &&
    raw.membershipCheckedAt === null &&
    raw.expectedMembershipCount === null &&
    raw.observedMembershipCount === null &&
    raw.clientResultStatus === 'pending' &&
    raw.clientResultAt === null &&
    raw.lastObservedAt === null
  )
}

const validateSkippedEvidence = (
  attemptId: string,
  raw: Record<string, unknown>
): RecoveryGapIneligibleReason | null => {
  const evidenceAttemptId = raw.evidenceAttemptId
  const evidenceProbeCreated = raw.evidenceProbeCreated
  const evidenceVerificationStarted = raw.evidenceVerificationStarted
  const evidenceSqliteTypesValid = raw.evidenceSqliteTypesValid

  // Missing 0016 evidence row (e.g. pre-0016 attempt) is ALWAYS unknown.
  if (
    evidenceAttemptId === null &&
    evidenceProbeCreated === null &&
    evidenceVerificationStarted === null &&
    evidenceSqliteTypesValid === null
  ) {
    return 'missing_recovery_evidence'
  }

  if (
    evidenceAttemptId !== attemptId ||
    !isStrictSqliteBoolInt(evidenceSqliteTypesValid) ||
    evidenceSqliteTypesValid !== 1 ||
    !isStrictSqliteBoolInt(evidenceProbeCreated) ||
    !isStrictSqliteBoolInt(evidenceVerificationStarted)
  ) {
    return 'malformed_recovery_evidence'
  }

  if (evidenceProbeCreated !== 0 || evidenceVerificationStarted !== 0) {
    return 'recovery_evidence_marked'
  }

  return null
}

/**
 * Pure, fail-closed validator for the result tuple returned by
 * `buildRecoveryGapBatchStatements(...)` inside the caller's atomic
 * `db.batch([...])` snapshot.
 *
 * Returns ONLY ordered internal `skippedAttemptIds` (length 1..8) on
 * eligibility, or a static non-secret rejection reason otherwise. Performs no
 * I/O, no mutations, no logging, and makes no standalone authorization
 * decision.
 */
export const validateRecoveryGapBatchResult = (
  input: RecoveryGapValidationInput,
  batchResult: RecoveryGapBatchResultTuple
): RecoveryGapEligibilityResult => {
  const snap = snapshotValidationInput(input)
  if (!snap) {
    return ineligible('invalid_input')
  }

  try {
    if (!Array.isArray(batchResult) || batchResult.length !== 2) {
      return ineligible('malformed_result')
    }
    const [summaryRows, windowRows] = batchResult
    if (!Array.isArray(summaryRows) || !Array.isArray(windowRows)) {
      return ineligible('malformed_result')
    }
    if (summaryRows.length !== 1) {
      return ineligible('malformed_result')
    }

    const summary = parseSummaryRow(summaryRows[0])
    if (!summary) {
      return ineligible('malformed_result')
    }

    // Reject missing endpoints before inspecting window contents.
    if (summary.sourcePresent !== 1 || summary.destPresent !== 1) {
      return ineligible('endpoints_missing')
    }

    // Any malformed row anywhere in the account/assignment scope fails closed.
    if (summary.malformedScopedRowCount > 0) {
      return ineligible('malformed_attempt_row')
    }

    // Reject duplicate/extra rows at source or destination attempt numbers.
    if (
      summary.otherAtSourceNumberCount > 0 ||
      summary.otherAtDestNumberCount > 0
    ) {
      return ineligible('duplicate_or_extra_attempt')
    }

    // Destination must be the latest attempt number for this account/assignment.
    if (summary.afterDestCount > 0) {
      return ineligible('attempt_after_destination')
    }

    // Bounded window overflow check: LIMIT 11 returns 11 rows on overflow.
    if (windowRows.length > CONTINUITY_RECOVERY_GAP_MAX_WINDOW_ROWS) {
      return ineligible(
        summary.inGapCount > CONTINUITY_RECOVERY_GAP_MAX_SKIPPED
          ? 'gap_too_large'
          : 'row_overflow'
      )
    }

    if (summary.inGapCount > CONTINUITY_RECOVERY_GAP_MAX_SKIPPED) {
      return ineligible('gap_too_large')
    }

    if (summary.inGapCount < CONTINUITY_RECOVERY_GAP_MIN_SKIPPED) {
      return ineligible('no_gap')
    }

    if (
      summary.totalScopedRows < summary.windowRowCount ||
      summary.windowRowCount !== windowRows.length ||
      summary.windowRowCount !== summary.inGapCount + 2
    ) {
      return ineligible('duplicate_or_extra_attempt')
    }

    if (windowRows.length < CONTINUITY_RECOVERY_GAP_MIN_SKIPPED + 2) {
      return ineligible('no_gap')
    }

    // Snapshot & parse every row strictly as a plain object before evaluating.
    const rawWindowRows: Record<string, unknown>[] = []
    const parsedRows: ParsedCommonAttemptRow[] = []
    const seenIds = new Set<string>()
    for (let i = 0; i < windowRows.length; i++) {
      const rawRow = windowRows[i]
      if (!isStrictPlainObject(rawRow)) {
        return ineligible('malformed_attempt_row')
      }
      const parsed = parseCommonAttemptRow(rawRow)
      if (!parsed) {
        return ineligible('malformed_attempt_row')
      }
      if (seenIds.has(parsed.id)) {
        return ineligible('duplicate_or_extra_attempt')
      }
      seenIds.add(parsed.id)
      rawWindowRows.push(rawRow)
      parsedRows.push(parsed)
    }

    const source = parsedRows[0]!
    const dest = parsedRows[parsedRows.length - 1]!

    // Endpoints must sit cleanly at the exact boundaries with no aliases.
    if (
      source.id !== snap.sourceAttemptId ||
      dest.id !== snap.destAttemptId ||
      source.id === dest.id
    ) {
      return ineligible('invalid_endpoint')
    }

    // Strict account, version, assignment, cohort, priorData, returning_device,
    // platform, and targetKeyEpoch match across source and dest.
    if (
      source.accountId !== snap.accountId ||
      dest.accountId !== snap.accountId ||
      source.assignmentId !== dest.assignmentId ||
      source.cohortId !== dest.cohortId ||
      source.hadPriorData !== dest.hadPriorData ||
      source.platform !== dest.platform ||
      source.targetKeyEpoch !== dest.targetKeyEpoch ||
      source.deviceMode !== EXPECTED_DEVICE_MODE ||
      dest.deviceMode !== EXPECTED_DEVICE_MODE
    ) {
      return ineligible('endpoint_mismatch')
    }

    // Source must be a terminal predecessor; dest must be a live unexpired
    // returning-device recovery retry.
    if (
      !TERMINAL_SOURCE_STATUSES.has(source.status as ContinuityAttemptStatus) ||
      (source.isRecovery === 1 && source.isRetry !== 1) ||
      !LIVE_DEST_STATUSES.has(dest.status as ContinuityAttemptStatus) ||
      dest.isRecovery !== 1 ||
      dest.isRetry !== 1 ||
      dest.completedAt !== null
    ) {
      return ineligible('invalid_endpoint')
    }

    // Source terminal timestamp sanity & dest unexpired check.
    if (
      dest.startedAt > snap.now ||
      snap.now >= dest.deadlineAt ||
      source.startedAt > snap.now
    ) {
      return ineligible('invalid_timestamp_order')
    }
    if (source.status === 'timed_out') {
      if (
        source.completedAt === null ||
        source.completedAt < source.deadlineAt ||
        source.completedAt > snap.now
      ) {
        return ineligible('invalid_timestamp_order')
      }
    } else if (source.status === 'failed' || source.status === 'verified') {
      if (
        source.completedAt === null ||
        source.completedAt < source.startedAt ||
        source.completedAt > snap.now
      ) {
        return ineligible('invalid_timestamp_order')
      }
    } else if (
      source.completedAt !== null &&
      (source.completedAt < source.startedAt || source.completedAt > snap.now)
    ) {
      return ineligible('invalid_timestamp_order')
    }

    // Consecutive numbering & exact gap bounds (1..8).
    const expectedGapCount = dest.attemptNumber - source.attemptNumber - 1
    if (expectedGapCount < CONTINUITY_RECOVERY_GAP_MIN_SKIPPED) {
      return ineligible('no_gap')
    }
    if (expectedGapCount > CONTINUITY_RECOVERY_GAP_MAX_SKIPPED) {
      return ineligible('gap_too_large')
    }

    const skippedCount = parsedRows.length - 2
    if (
      skippedCount !== expectedGapCount ||
      skippedCount !== summary.inGapCount
    ) {
      return ineligible('non_consecutive_attempts')
    }

    const skippedAttemptIds: string[] = []
    let prevBoundaryTime = source.completedAt ?? source.startedAt
    let prevWatermark = source.remediationWatermark

    for (let i = 1; i < parsedRows.length - 1; i++) {
      const skipped = parsedRows[i]!
      const rawSkipped = rawWindowRows[i]!
      const expectedAttemptNumber = source.attemptNumber + i

      // No endpoint aliasing and strictly consecutive attempt numbers.
      if (
        skipped.id === snap.sourceAttemptId ||
        skipped.id === snap.destAttemptId
      ) {
        return ineligible('duplicate_or_extra_attempt')
      }
      if (skipped.attemptNumber !== expectedAttemptNumber) {
        return ineligible('non_consecutive_attempts')
      }

      // Strict match to source & dest metadata.
      if (
        skipped.accountId !== snap.accountId ||
        skipped.assignmentId !== source.assignmentId ||
        skipped.cohortId !== source.cohortId ||
        skipped.migrationVersion !== CONTINUITY_MIGRATION_VERSION ||
        skipped.hadPriorData !== source.hadPriorData ||
        skipped.platform !== source.platform ||
        skipped.targetKeyEpoch !== source.targetKeyEpoch ||
        skipped.deviceMode !== EXPECTED_DEVICE_MODE
      ) {
        return ineligible('endpoint_mismatch')
      }

      // Must be a real guard-created timed_out recovery retry with
      // failure_code = 'attempt_timed_out'.
      if (
        skipped.isRecovery !== 1 ||
        skipped.isRetry !== 1 ||
        skipped.status !== 'timed_out' ||
        skipped.failureCode !== EXPECTED_SKIPPED_FAILURE_CODE
      ) {
        return ineligible('skipped_attempt_not_eligible')
      }

      // Must be expired as of `now` and strictly ordered in time.
      if (
        skipped.completedAt === null ||
        skipped.deadlineAt > snap.now ||
        skipped.completedAt > snap.now ||
        skipped.completedAt < skipped.deadlineAt
      ) {
        return ineligible('skipped_attempt_not_expired')
      }
      if (skipped.startedAt < prevBoundaryTime) {
        return ineligible('invalid_timestamp_order')
      }
      if (skipped.remediationWatermark < prevWatermark) {
        return ineligible('malformed_attempt_row')
      }

      // Entirely untouched observation fields, counters, and nullable columns.
      if (!isSkippedObservationStateUntouched(rawSkipped)) {
        return ineligible('skipped_attempt_touched')
      }

      // Zero probes, zero observations, zero linked incidents.
      const hasProbe = rawSkipped.hasProbe
      const hasObservation = rawSkipped.hasObservation
      const hasLinkedIncident = rawSkipped.hasLinkedIncident
      if (
        !isStrictSqliteBoolInt(hasProbe) ||
        !isStrictSqliteBoolInt(hasObservation) ||
        !isStrictSqliteBoolInt(hasLinkedIncident)
      ) {
        return ineligible('malformed_attempt_row')
      }
      if (hasProbe !== 0) {
        return ineligible('skipped_attempt_has_probe')
      }
      if (hasObservation !== 0) {
        return ineligible('skipped_attempt_has_observation')
      }
      if (hasLinkedIncident !== 0) {
        return ineligible('skipped_attempt_has_incident')
      }

      // Actual 0016 continuity_recovery_evidence record with BOTH flags === 0.
      const evidenceFailure = validateSkippedEvidence(skipped.id, rawSkipped)
      if (evidenceFailure !== null) {
        return ineligible(evidenceFailure)
      }

      prevBoundaryTime = skipped.completedAt
      prevWatermark = skipped.remediationWatermark
      skippedAttemptIds.push(skipped.id)
    }

    // Final ordering boundary into destination.
    if (dest.startedAt < prevBoundaryTime) {
      return ineligible('invalid_timestamp_order')
    }
    if (dest.remediationWatermark < prevWatermark) {
      return ineligible('malformed_attempt_row')
    }

    if (
      skippedAttemptIds.length < CONTINUITY_RECOVERY_GAP_MIN_SKIPPED ||
      skippedAttemptIds.length > CONTINUITY_RECOVERY_GAP_MAX_SKIPPED
    ) {
      return ineligible('malformed_result')
    }

    return Object.freeze({
      eligible: true,
      skippedAttemptIds: Object.freeze(skippedAttemptIds),
    })
  } catch {
    return ineligible('malformed_result')
  }
}
