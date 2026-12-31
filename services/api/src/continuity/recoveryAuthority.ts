import {
  encodeContinuityRecoveryHandoffResponse,
  isContinuityRecoveryAccountId,
  isContinuityRecoveryDeadlineAt,
  isContinuityRecoveryKeyEpoch,
  isContinuityRecoveryKeyGeneration,
  isContinuityRecoverySessionId,
  matchesContinuityRecoveryCrosscheck,
  parseContinuityRecoveryHandoffRequest,
  type ContinuityRecoveryHandoffAuthorizedWireResponse,
  type ContinuityRecoveryHandoffWireRequest,
  type ContinuityRecoveryHandoffWireResponse,
} from '@shared/continuity/recoveryHandoff'
import { and, desc, eq, sql } from 'drizzle-orm'
import type { AccountAuth } from '../accounts/auth'
import {
  accountProofs,
  accounts,
  accountSessions,
  SESSION_PLATFORMS,
  type SessionPlatform,
} from '../accounts/schema'
import { timingSafeEqual } from '../crypto'
import { captureFailure } from '../sentry'
import {
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_PAUSE_REASONS,
  CONTINUITY_ROLLOUT_STATE_ID,
  isAttemptId,
  isChallengeToken,
  isCohortId,
  isContinuityPlatform,
  isDeviceMode,
  isIncidentClass,
  isMigrationVersionV2,
  isProbeObjectToken,
  isValidAccountId,
  parseAppBuild,
  type ContinuityAttemptStatus,
  type ContinuityDeviceMode,
  type ContinuityEnv,
  type ContinuityPauseReason,
} from './contracts'
import { continuityDb, type ContinuityDb } from './guard'
import {
  buildRecoveryGapBatchStatements,
  validateRecoveryGapBatchResult,
  type RecoveryGapBatchResultTuple,
  type RecoveryGapIneligibleReason,
} from './recoveryGap'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityIncidents,
  continuityObservations,
  continuityProbes,
  continuityRecoveryEvidence,
  continuityRemediations,
  continuityRolloutState,
} from './schema'

/**
 * Dormant read-only server D1 authorization functions binding a terminal
 * predecessor attempt (`source`) to a live, unexpired, current
 * `returning_device` recovery attempt (`destination`) for post-quantum
 * migration continuity baseline handoff (migration version 2):
 * - `authorizeRecoveryBaselineHandoff`: legacy strict adjacent-only read-only
 *   API preserved unchanged without new fields or relaxed behavior for
 *   existing callers.
 * - `authorizeRecoveryHandoffWire`: canonical wire authorization API
 *   (`@shared/continuity/recoveryHandoff`) sharing the same single underlying
 *   authorization core and single atomic `db.batch([...])` snapshot. Permits
 *   non-adjacent handoffs ONLY on successful `validateRecoveryGapBatchResult`
 *   over `buildRecoveryGapBatchStatements` from that same snapshot (returning
 *   exact ordered `skippedAttemptIds`, or `[]` when adjacent), and requires
 *   strict valid existing migration 0016 `continuity_recovery_evidence` on
 *   `destination` for both adjacent and non-adjacent cases (never backfilling).
 *
 * Security & privacy invariants:
 * - Strictly read-only: performs zero D1 writes and never grants or implies a
 *   verified continuity outcome. Never exposed over HTTP here.
 * - Executes all authoritative reads inside a single atomic `db.batch([...])`
 *   transaction using O(1) scoped/aggregate queries (plus bounded gap window
 *   queries in wire mode, never loading full incident/remediation history into
 *   JS) so concurrent revocations, epoch/generation changes, attempt
 *   supersessions, expiries, pauses, incidents, remediations, evidence changes,
 *   or build-floor bumps can never yield a torn snapshot.
 * - Derives caller identity exclusively from the trusted `AccountAuth` bearer
 *   snapshot (strict plain-object check, immutable across `await`, guarded
 *   against throwing getters/Proxies) and cross-checks every request field
 *   against it; rejects unexpected properties and never treats caller-supplied
 *   fields as authoritative evidence.
 * - Requires a live, non-revoked, unexpired, committed v2 session matching the
 *   account, platform, current key epoch, and committed `account_proofs`
 *   generation (preserving existing HTTP 426 `upgrade_required` semantics at
 *   the bearer auth layer and failing closed with `session_invalid` here).
 * - Enforces exact distinct `source` and `destination` attempt IDs, challenges,
 *   and probe object tokens (verified unconditionally with `timingSafeEqual`),
 *   same frozen prior-data assignment (`in_progress` or affected-recheck
 *   `verified`), enrolled frozen cohort (`frozenMemberCount > 0`),
 *   `returning_device` only (no clean-device or `pre_existing_issue` shortcut),
 *   terminal `source`, active unexpired current recovery `destination`, active
 *   or paused rollout with coherent pause metadata, minimum build floor
 *   (including remediation `fixed_app_build` floors), and durable monotonic
 *   incident/remediation ordering per #1657 and `guard.ts` while preserving
 *   account-scoped sticky incident history after remediation.
 * - Never echoes privileged fleet state, raw D1 autoincrement IDs, cohort IDs,
 *   or incident/build internals, and never logs sensitive values.
 */

export interface ContinuityAttemptBinding {
  attemptId: string
  challenge: string
  probeObjectToken: string
}

export interface ContinuityRecoveryHandoffAuthorityRequest {
  accountId: string
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  sessionId: string
  source: ContinuityAttemptBinding
  destination: ContinuityAttemptBinding
  deviceMode: ContinuityDeviceMode
  targetKeyEpoch: number
  targetKeyGeneration: number
}

export type ContinuityRecoveryHandoffDenialCode =
  | 'not_authorized'
  | 'not_recovery_attempt'
  | 'stale_attempt'
  | 'attempt_terminal'
  | 'attempt_expired'
  | 'binding_mismatch'
  | 'sticky_incident_blocked'
  | 'clean_device_disallowed'
  | 'build_below_minimum'
  | 'pre_existing_issue'
  | 'session_invalid'
  | 'authority_error'

export type ContinuityRecoveryHandoffAuthorization =
  | {
      authorized: true
      accountId: string
      migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
      sessionId: string
      source: ContinuityAttemptBinding
      destination: ContinuityAttemptBinding
      deviceMode: 'returning_device'
      targetKeyEpoch: number
      targetKeyGeneration: number
      isRecovery: true
      isCurrentAttempt: true
      attemptStatus: 'started' | 'verifying'
      deadlineAt: number
      rolloutStatus: 'active' | 'paused'
      verificationAndRecoveryOpen: true
      stickyIncidentPresent: boolean
      stickyIncidentCount: number
      unremediatedIncidentBlocking: false
    }
  | {
      authorized: false
      code: ContinuityRecoveryHandoffDenialCode
    }

export interface AuthorizeRecoveryBaselineHandoffOptions {
  /** Authoritative server wall-clock time in epoch ms (defaults to `Date.now()`). */
  now?: number
}

const REQUEST_KEYS = new Set([
  'accountId',
  'migrationVersion',
  'sessionId',
  'source',
  'destination',
  'deviceMode',
  'targetKeyEpoch',
  'targetKeyGeneration',
])

const BINDING_KEYS = new Set(['attemptId', 'challenge', 'probeObjectToken'])

const OPTIONS_KEYS = new Set(['now'])

const TERMINAL_PREDECESSOR_STATUSES = new Set<ContinuityAttemptStatus>([
  'failed',
  'timed_out',
  'superseded',
  'verified',
])

type RecoveryAuthorityMode = 'legacy_adjacent' | 'wire'

interface NormalizedAuthSnapshot {
  readonly accountId: string
  readonly sessionId: string
  readonly platform: SessionPlatform
  readonly keyEpoch: number
}

interface NormalizedRequestSnapshot {
  readonly accountId: string
  readonly migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  readonly sessionId: string
  readonly source: Readonly<ContinuityAttemptBinding>
  readonly destination: Readonly<ContinuityAttemptBinding>
  readonly deviceMode: ContinuityDeviceMode
  readonly targetKeyEpoch: number
  readonly targetKeyGeneration: number
}

interface RecoveryAuthorityQueryParams {
  readonly accountId: string
  readonly sessionId: string
  readonly sourceAttemptId: string
  readonly destAttemptId: string
}

interface DestinationEvidenceRow {
  attemptId: unknown
  probeCreated: unknown
  verificationStarted: unknown
  evidenceSqliteTypesValid: unknown
  hasProbe: unknown
}

interface ValidatedDestinationRecoveryEvidence {
  readonly attemptId: string
  readonly probeCreated: 0 | 1
  readonly verificationStarted: 0 | 1
}

interface ValidatedRecoveryAuthorityProjection {
  readonly accountId: string
  readonly migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  readonly sessionId: string
  readonly platform: SessionPlatform
  readonly assignmentId: number
  readonly cohortId: string
  readonly priorData: boolean
  readonly assignmentOutcome: 'in_progress' | 'verified'
  readonly source: Readonly<ContinuityAttemptBinding> & {
    readonly attemptNumber: number
  }
  readonly destination: Readonly<ContinuityAttemptBinding> & {
    readonly attemptNumber: number
    readonly attemptStatus: 'started' | 'verifying'
    readonly deadlineAt: number
    readonly remediationWatermark: number
  }
  readonly deviceMode: 'returning_device'
  readonly targetKeyEpoch: number
  readonly targetKeyGeneration: number
  readonly rolloutStatus: 'active' | 'paused'
  readonly stickyIncidentPresent: boolean
  readonly stickyIncidentCount: number
  readonly skippedAttemptIds: readonly string[]
  readonly destinationEvidence: ValidatedDestinationRecoveryEvidence | null
}

type RecoveryAuthorityCoreResult =
  | {
      readonly authorized: true
      readonly now: number
      readonly request: NormalizedRequestSnapshot
      readonly projection: ValidatedRecoveryAuthorityProjection
    }
  | {
      readonly authorized: false
      readonly code: ContinuityRecoveryHandoffDenialCode
    }

const deny = (
  code: ContinuityRecoveryHandoffDenialCode
): { authorized: false; code: ContinuityRecoveryHandoffDenialCode } => ({
  authorized: false,
  code,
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

const isSessionPlatform = (value: unknown): value is SessionPlatform =>
  typeof value === 'string' &&
  (SESSION_PLATFORMS as readonly string[]).includes(value)

const isPauseReason = (value: unknown): value is ContinuityPauseReason =>
  typeof value === 'string' &&
  (CONTINUITY_PAUSE_REASONS as readonly string[]).includes(value)

const isSafeNonNegativeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isPositiveSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1

const isValidTimestampMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const isStrictSqliteBoolInt = (value: unknown): value is 0 | 1 =>
  typeof value === 'number' && (value === 0 || value === 1)

const snapshotAccountsDb = (env: unknown): D1Database | null => {
  try {
    if (env === null || typeof env !== 'object') return null
    const candidate = (env as ContinuityEnv).ACCOUNTS_DB
    if (
      candidate === null ||
      candidate === undefined ||
      typeof candidate !== 'object'
    ) {
      return null
    }
    return candidate
  } catch {
    return null
  }
}

const snapshotTrustedAuth = (
  auth: unknown,
  mode: RecoveryAuthorityMode
): NormalizedAuthSnapshot | null => {
  try {
    if (!isStrictPlainObject(auth)) return null
    const accountId = auth.accountId
    const sessionId = auth.sessionId
    const platform = auth.platform
    const keyEpoch = auth.keyEpoch
    const proofVersion = auth.proofVersion
    const proofGuard = auth.proofGuard

    const validIdentity =
      mode === 'wire'
        ? isContinuityRecoveryAccountId(accountId) &&
          isContinuityRecoverySessionId(sessionId) &&
          isContinuityRecoveryKeyEpoch(keyEpoch)
        : isValidAccountId(accountId) &&
          isValidAccountId(sessionId) &&
          isSafeNonNegativeInt(keyEpoch)

    if (!validIdentity || !isSessionPlatform(platform) || proofVersion !== 2) {
      return null
    }
    if (proofGuard !== undefined && proofGuard !== true) {
      return null
    }

    return Object.freeze({
      accountId: accountId as string,
      sessionId: sessionId as string,
      platform,
      keyEpoch: keyEpoch as number,
    })
  } catch {
    return null
  }
}

const snapshotBinding = (
  value: unknown
): Readonly<ContinuityAttemptBinding> | null => {
  if (!isStrictPlainObject(value) || !hasExactKeys(value, BINDING_KEYS)) {
    return null
  }
  const attemptId = value.attemptId
  const challenge = value.challenge
  const probeObjectToken = value.probeObjectToken
  if (
    !isAttemptId(attemptId) ||
    !isChallengeToken(challenge) ||
    !isProbeObjectToken(probeObjectToken)
  ) {
    return null
  }
  return Object.freeze({
    attemptId,
    challenge,
    probeObjectToken,
  })
}

const snapshotLegacyRequest = (
  request: unknown
): NormalizedRequestSnapshot | null => {
  try {
    if (!isStrictPlainObject(request) || !hasExactKeys(request, REQUEST_KEYS)) {
      return null
    }
    const accountId = request.accountId
    const migrationVersion = request.migrationVersion
    const sessionId = request.sessionId
    const rawSource = request.source
    const rawDestination = request.destination
    const deviceMode = request.deviceMode
    const targetKeyEpoch = request.targetKeyEpoch
    const targetKeyGeneration = request.targetKeyGeneration

    if (
      !isValidAccountId(accountId) ||
      !isMigrationVersionV2(migrationVersion) ||
      !isValidAccountId(sessionId) ||
      !isDeviceMode(deviceMode) ||
      !isSafeNonNegativeInt(targetKeyEpoch) ||
      !isPositiveSafeInt(targetKeyGeneration)
    ) {
      return null
    }

    const source = snapshotBinding(rawSource)
    const destination = snapshotBinding(rawDestination)
    if (!source || !destination) return null

    if (
      source.attemptId === destination.attemptId ||
      source.challenge === destination.challenge ||
      source.probeObjectToken === destination.probeObjectToken
    ) {
      return null
    }

    return Object.freeze({
      accountId,
      migrationVersion,
      sessionId,
      source,
      destination,
      deviceMode,
      targetKeyEpoch,
      targetKeyGeneration,
    })
  } catch {
    return null
  }
}

type WireRequestSnapshotResult =
  | {
      readonly ok: true
      readonly request: Readonly<ContinuityRecoveryHandoffWireRequest>
    }
  | {
      readonly ok: false
      readonly code: 'binding_mismatch' | 'clean_device_disallowed'
    }

const copyPlainBindingOnce = (raw: unknown): unknown => {
  if (!isStrictPlainObject(raw) || !hasExactKeys(raw, BINDING_KEYS)) {
    return raw
  }
  return Object.assign(Object.create(null) as Record<string, unknown>, {
    attemptId: raw.attemptId,
    challenge: raw.challenge,
    probeObjectToken: raw.probeObjectToken,
  })
}

const snapshotWireRequest = (
  request: unknown,
  authSnap: NormalizedAuthSnapshot
): WireRequestSnapshotResult => {
  try {
    if (!isStrictPlainObject(request) || !hasExactKeys(request, REQUEST_KEYS)) {
      return { ok: false, code: 'binding_mismatch' }
    }
    // Snapshot every caller property at most once before running canonical
    // shared wire validation so getters/Proxies cannot mutate across checks.
    const copied = Object.assign(
      Object.create(null) as Record<string, unknown>,
      {
        accountId: request.accountId,
        migrationVersion: request.migrationVersion,
        sessionId: request.sessionId,
        source: copyPlainBindingOnce(request.source),
        destination: copyPlainBindingOnce(request.destination),
        deviceMode: request.deviceMode,
        targetKeyEpoch: request.targetKeyEpoch,
        targetKeyGeneration: request.targetKeyGeneration,
      }
    )

    const parsed = parseContinuityRecoveryHandoffRequest(copied)
    if (!parsed.ok) {
      if (
        parsed.reason === 'clean_device_disallowed' &&
        isContinuityRecoveryKeyEpoch(copied.targetKeyEpoch) &&
        isContinuityRecoveryKeyGeneration(copied.targetKeyGeneration) &&
        copied.accountId === authSnap.accountId &&
        copied.sessionId === authSnap.sessionId
      ) {
        return { ok: false, code: 'clean_device_disallowed' }
      }
      return { ok: false, code: 'binding_mismatch' }
    }

    if (!matchesContinuityRecoveryCrosscheck(parsed.request, authSnap)) {
      return { ok: false, code: 'binding_mismatch' }
    }

    return {
      ok: true,
      request: Object.freeze({
        ...parsed.request,
        source: Object.freeze({ ...parsed.request.source }),
        destination: Object.freeze({ ...parsed.request.destination }),
      }),
    }
  } catch {
    return { ok: false, code: 'binding_mismatch' }
  }
}

const snapshotOptionsNow = (
  options: unknown,
  mode: RecoveryAuthorityMode
): number | null => {
  const isValidNow = (value: unknown): value is number =>
    mode === 'wire'
      ? isContinuityRecoveryDeadlineAt(value)
      : isValidTimestampMs(value)

  try {
    if (options === undefined) {
      const now = Date.now()
      return isValidNow(now) ? now : null
    }
    if (!isStrictPlainObject(options)) return null
    for (const key of Object.keys(options)) {
      if (!OPTIONS_KEYS.has(key)) return null
    }
    const rawNow = options.now
    if (rawNow === undefined) {
      const now = Date.now()
      return isValidNow(now) ? now : null
    }
    return isValidNow(rawNow) ? rawNow : null
  } catch {
    return null
  }
}

const mapGapIneligibleReasonToDenialCode = (
  reason: RecoveryGapIneligibleReason
): ContinuityRecoveryHandoffDenialCode => {
  switch (reason) {
    case 'skipped_attempt_has_incident':
      return 'sticky_incident_blocked'
    case 'endpoint_mismatch':
      return 'binding_mismatch'
    case 'invalid_input':
    case 'malformed_result':
      return 'authority_error'
    case 'endpoints_missing':
    case 'no_gap':
    case 'gap_too_large':
    case 'row_overflow':
    case 'invalid_endpoint':
    case 'duplicate_or_extra_attempt':
    case 'non_consecutive_attempts':
    case 'attempt_after_destination':
    case 'malformed_attempt_row':
    case 'invalid_timestamp_order':
    case 'skipped_attempt_not_expired':
    case 'skipped_attempt_not_eligible':
    case 'skipped_attempt_touched':
    case 'skipped_attempt_has_probe':
    case 'skipped_attempt_has_observation':
    case 'missing_recovery_evidence':
    case 'recovery_evidence_marked':
    case 'malformed_recovery_evidence':
      return 'stale_attempt'
  }
}

const hasCleanAdjacentWindow = (
  [summaryRows, windowRows]: RecoveryGapBatchResultTuple,
  sourceAttemptId: string,
  destAttemptId: string
): boolean => {
  if (
    summaryRows.length !== 1 ||
    windowRows.length !== 2 ||
    windowRows[0]?.id !== sourceAttemptId ||
    windowRows[1]?.id !== destAttemptId ||
    !windowRows.every(
      (row) =>
        row.rawSqliteTypesValid === 1 &&
        row.hasValidGuardTokens === 1 &&
        row.hasTokenCollision === 0
    )
  ) {
    return false
  }
  const raw = summaryRows[0]
  if (!isStrictPlainObject(raw)) return false
  return (
    isSafeNonNegativeInt(raw.totalScopedRows) &&
    raw.totalScopedRows >= 2 &&
    raw.sourcePresent === 1 &&
    raw.destPresent === 1 &&
    raw.malformedScopedRowCount === 0 &&
    raw.otherAtSourceNumberCount === 0 &&
    raw.otherAtDestNumberCount === 0 &&
    raw.afterDestCount === 0 &&
    raw.inGapCount === 0 &&
    raw.windowRowCount === 2
  )
}

const buildDestinationRecoveryEvidenceStatement = (
  db: ContinuityDb,
  destAttemptId: string
) =>
  db
    .select({
      attemptId: sql<unknown>`${continuityRecoveryEvidence.attemptId}`,
      probeCreated: sql<unknown>`${continuityRecoveryEvidence.probeCreated}`,
      verificationStarted: sql<unknown>`${continuityRecoveryEvidence.verificationStarted}`,
      evidenceSqliteTypesValid: sql<unknown>`CASE
        WHEN typeof(${continuityRecoveryEvidence.attemptId}) = 'text'
          AND typeof(${continuityRecoveryEvidence.probeCreated}) = 'integer'
          AND typeof(${continuityRecoveryEvidence.verificationStarted}) = 'integer'
        THEN 1
        ELSE 0
      END`,
      hasProbe: sql<unknown>`CASE
        WHEN EXISTS (
          SELECT 1 FROM ${continuityProbes} AS p
          WHERE p.attempt_id = ${continuityRecoveryEvidence.attemptId}
        )
        THEN 1
        ELSE 0
      END`,
    })
    .from(continuityRecoveryEvidence)
    .where(eq(continuityRecoveryEvidence.attemptId, destAttemptId))

const parseDestinationRecoveryEvidence = (
  destAttemptId: string,
  rows: readonly DestinationEvidenceRow[]
): ValidatedDestinationRecoveryEvidence | null => {
  if (rows.length !== 1) return null
  const raw = rows[0]
  if (!isStrictPlainObject(raw)) return null
  const {
    attemptId,
    probeCreated,
    verificationStarted,
    evidenceSqliteTypesValid,
    hasProbe,
  } = raw
  if (
    attemptId !== destAttemptId ||
    !isStrictSqliteBoolInt(evidenceSqliteTypesValid) ||
    evidenceSqliteTypesValid !== 1 ||
    !isStrictSqliteBoolInt(probeCreated) ||
    !isStrictSqliteBoolInt(verificationStarted) ||
    !isStrictSqliteBoolInt(hasProbe)
  ) {
    return null
  }
  if (hasProbe === 1 && probeCreated !== 1) {
    return null
  }
  return Object.freeze({
    attemptId,
    probeCreated,
    verificationStarted,
  })
}

/**
 * Builds the 12 O(1) read-only authoritative D1 statements shared by
 * `authorizeRecoveryBaselineHandoff`, `authorizeRecoveryHandoffWire`, and
 * future separate atomic claim projections.
 */
const buildRecoveryAuthorityCoreStatements = (
  db: ContinuityDb,
  params: RecoveryAuthorityQueryParams
) => {
  const { accountId, sessionId, sourceAttemptId, destAttemptId } = params

  // Scoped scalar subqueries for incident/remediation aggregation inside the
  // single atomic batch so we never load full incident/remediation tables
  // into Worker memory.
  const accountAssignmentIdSql = sql`(
      SELECT id FROM continuity_assignments
      WHERE account_id = ${accountId}
        AND migration_version = ${CONTINUITY_MIGRATION_VERSION}
    )`
  const accountCohortIdSql = sql`(
      SELECT cohort_id FROM continuity_assignments
      WHERE account_id = ${accountId}
        AND migration_version = ${CONTINUITY_MIGRATION_VERSION}
    )`
  const accountPlatformSql = sql`(
      SELECT platform FROM continuity_assignments
      WHERE account_id = ${accountId}
        AND migration_version = ${CONTINUITY_MIGRATION_VERSION}
    )`
  const destPlatformSql = sql`(
      SELECT platform FROM continuity_attempts
      WHERE id = ${destAttemptId}
        AND account_id = ${accountId}
        AND migration_version = ${CONTINUITY_MIGRATION_VERSION}
    )`
  const rolloutStatusSql = sql`(
      SELECT status FROM continuity_rollout_state
      WHERE id = ${CONTINUITY_ROLLOUT_STATE_ID}
    )`
  const rolloutPauseReasonSql = sql`(
      SELECT pause_reason FROM continuity_rollout_state
      WHERE id = ${CONTINUITY_ROLLOUT_STATE_ID}
    )`
  const rolloutPauseIncidentIdSql = sql`(
      SELECT pause_incident_id FROM continuity_rollout_state
      WHERE id = ${CONTINUITY_ROLLOUT_STATE_ID}
    )`
  const rolloutPauseFirstIdSql = sql`(
      SELECT COALESCE(pause_first_incident_id, 1) FROM continuity_rollout_state
      WHERE id = ${CONTINUITY_ROLLOUT_STATE_ID}
    )`
  const isIncidentPauseSql = sql`(
      ${rolloutStatusSql} = 'paused'
      AND ${rolloutPauseReasonSql} IS NOT NULL
      AND ${rolloutPauseReasonSql} != 'manual'
      AND ${rolloutPauseIncidentIdSql} IS NOT NULL
    )`
  const validIncidentShapeSql = sql`(
      typeof(${continuityIncidents.cohortId}) = 'text'
      AND (
        ${continuityIncidents.cohortId} = 'unscoped'
        OR (
          length(${continuityIncidents.cohortId}) BETWEEN 2 AND 48
          AND substr(${continuityIncidents.cohortId}, 1, 1) GLOB '[a-z0-9]'
          AND ${continuityIncidents.cohortId} NOT GLOB '*[^a-z0-9_-]*'
        )
      )
      AND typeof(${continuityIncidents.platform}) = 'text'
      AND ${continuityIncidents.platform} IN ('ios', 'android', 'web', 'dev')
      AND (
        ${continuityIncidents.assignmentId} IS NULL
        OR (
          typeof(${continuityIncidents.assignmentId}) = 'integer'
          AND ${continuityIncidents.assignmentId} >= 1
        )
      )
    )`
  const incidentAffectsAccountSql = sql`(
      NOT ${validIncidentShapeSql}
      OR ${continuityIncidents.assignmentId} = ${accountAssignmentIdSql}
      OR ${continuityIncidents.cohortId} = 'unscoped'
      OR (
        ${continuityIncidents.cohortId} = ${accountCohortIdSql}
        AND (
          ${continuityIncidents.platform} = ${accountPlatformSql}
          OR ${continuityIncidents.platform} = ${destPlatformSql}
          OR (
            ${continuityIncidents.assignmentId} IS NULL
            AND ${continuityIncidents.platform} = 'dev'
          )
        )
      )
    )`
  const incidentUnremediatedSql = sql`(
      ${continuityRemediations.id} IS NULL
      OR typeof(${continuityRemediations.id}) != 'integer'
      OR ${continuityRemediations.id} < 1
    )`
  const remediationBuildCanonicalMatchSql = sql`(
      typeof(${continuityRemediations.fixedAppBuild}) = 'text'
      AND typeof(${continuityRemediations.fixedAppBuildSortKey}) = 'text'
      AND length(${continuityRemediations.fixedAppBuildSortKey}) = 30
      AND ${continuityRemediations.fixedAppBuildSortKey} GLOB '[0-9][0-9][0-9][0-9][0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]+[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
      AND (
        (
          instr(${continuityRemediations.fixedAppBuild}, '+') > 0
          AND ${continuityRemediations.fixedAppBuild} = (
            CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 1, 6) AS INTEGER) || '.' ||
            CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 8, 6) AS INTEGER) || '.' ||
            CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 15, 6) AS INTEGER) || '+' ||
            CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 22, 9) AS INTEGER)
          )
        )
        OR (
          instr(${continuityRemediations.fixedAppBuild}, '+') = 0
          AND CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 22, 9) AS INTEGER) = 0
          AND ${continuityRemediations.fixedAppBuild} = (
            CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 1, 6) AS INTEGER) || '.' ||
            CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 8, 6) AS INTEGER) || '.' ||
            CAST(substr(${continuityRemediations.fixedAppBuildSortKey}, 15, 6) AS INTEGER)
          )
        )
      )
    )`

  return [
    db
      .select({
        id: accounts.id,
        keyEpoch: accounts.keyEpoch,
      })
      .from(accounts)
      .where(eq(accounts.id, accountId)),
    db
      .select({
        minimumVersion: accountProofs.minimumVersion,
        generation: accountProofs.generation,
        keyEpoch: accountProofs.keyEpoch,
      })
      .from(accountProofs)
      .where(eq(accountProofs.accountId, accountId)),
    db
      .select({
        id: accountSessions.id,
        platform: accountSessions.platform,
        proofVersion: accountSessions.proofVersion,
        keyEpoch: accountSessions.keyEpoch,
        createdAt: accountSessions.createdAt,
        expiresAt: accountSessions.expiresAt,
        revokedAt: accountSessions.revokedAt,
        endedReason: accountSessions.endedReason,
      })
      .from(accountSessions)
      .where(
        and(
          eq(accountSessions.id, sessionId),
          eq(accountSessions.accountId, accountId)
        )
      ),
    db
      .select({
        migrationVersion: continuityRolloutState.migrationVersion,
        status: continuityRolloutState.status,
        activeCohortId: continuityRolloutState.activeCohortId,
        populationFrozenAt: continuityRolloutState.populationFrozenAt,
        eligibleWithDataPopulation:
          continuityRolloutState.eligibleWithDataPopulation,
        minAppBuild: continuityRolloutState.minAppBuild,
        minAppBuildSortKey: continuityRolloutState.minAppBuildSortKey,
        pauseReason: continuityRolloutState.pauseReason,
        pausedAt: continuityRolloutState.pausedAt,
        stickyIncidentTotal: continuityRolloutState.stickyIncidentTotal,
        pauseFirstIncidentId: continuityRolloutState.pauseFirstIncidentId,
        pauseIncidentId: continuityRolloutState.pauseIncidentId,
      })
      .from(continuityRolloutState)
      .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID)),
    db
      .select({
        id: continuityAssignments.id,
        cohortId: continuityAssignments.cohortId,
        priorData: continuityAssignments.priorData,
        platform: continuityAssignments.platform,
        outcome: continuityAssignments.outcome,
        currentAttemptId: continuityAssignments.currentAttemptId,
        hadIncident: continuityAssignments.hadIncident,
        lastIncidentClass: continuityAssignments.lastIncidentClass,
        firstStartedAt: continuityAssignments.firstStartedAt,
      })
      .from(continuityAssignments)
      .where(
        and(
          eq(continuityAssignments.accountId, accountId),
          eq(
            continuityAssignments.migrationVersion,
            CONTINUITY_MIGRATION_VERSION
          )
        )
      ),
    db
      .select({
        cohortId: continuityCohorts.cohortId,
        status: continuityCohorts.status,
        frozenAt: continuityCohorts.frozenAt,
        frozenMemberCount: continuityCohorts.frozenMemberCount,
      })
      .from(continuityCohorts)
      .where(
        and(
          eq(continuityCohorts.migrationVersion, CONTINUITY_MIGRATION_VERSION),
          sql`${continuityCohorts.cohortId} = ${accountCohortIdSql}`
        )
      ),
    db
      .select({
        id: continuityAttempts.id,
        assignmentId: continuityAttempts.assignmentId,
        cohortId: continuityAttempts.cohortId,
        attemptNumber: continuityAttempts.attemptNumber,
        isRetry: continuityAttempts.isRetry,
        isRecovery: continuityAttempts.isRecovery,
        deviceMode: continuityAttempts.deviceMode,
        targetKeyEpoch: continuityAttempts.targetKeyEpoch,
        hadPriorData: continuityAttempts.hadPriorData,
        platform: continuityAttempts.platform,
        appBuild: continuityAttempts.appBuild,
        appBuildSortKey: continuityAttempts.appBuildSortKey,
        challenge: continuityAttempts.challenge,
        probeObjectToken: continuityAttempts.probeObjectToken,
        status: continuityAttempts.status,
        failureCode: continuityAttempts.failureCode,
        startedAt: continuityAttempts.startedAt,
        deadlineAt: continuityAttempts.deadlineAt,
        completedAt: continuityAttempts.completedAt,
        remediationWatermark: continuityAttempts.remediationWatermark,
      })
      .from(continuityAttempts)
      .where(
        and(
          eq(continuityAttempts.id, sourceAttemptId),
          eq(continuityAttempts.accountId, accountId),
          eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION)
        )
      ),
    db
      .select({
        id: continuityAttempts.id,
        assignmentId: continuityAttempts.assignmentId,
        cohortId: continuityAttempts.cohortId,
        attemptNumber: continuityAttempts.attemptNumber,
        isRetry: continuityAttempts.isRetry,
        isRecovery: continuityAttempts.isRecovery,
        deviceMode: continuityAttempts.deviceMode,
        targetKeyEpoch: continuityAttempts.targetKeyEpoch,
        hadPriorData: continuityAttempts.hadPriorData,
        platform: continuityAttempts.platform,
        appBuild: continuityAttempts.appBuild,
        appBuildSortKey: continuityAttempts.appBuildSortKey,
        challenge: continuityAttempts.challenge,
        probeObjectToken: continuityAttempts.probeObjectToken,
        status: continuityAttempts.status,
        failureCode: continuityAttempts.failureCode,
        startedAt: continuityAttempts.startedAt,
        deadlineAt: continuityAttempts.deadlineAt,
        completedAt: continuityAttempts.completedAt,
        remediationWatermark: continuityAttempts.remediationWatermark,
      })
      .from(continuityAttempts)
      .where(
        and(
          eq(continuityAttempts.id, destAttemptId),
          eq(continuityAttempts.accountId, accountId),
          eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION)
        )
      ),
    db
      .select({
        maxAttemptNumber: sql<number | null>`MAX(${continuityAttempts.attemptNumber})`,
        interveningCount: sql<number>`COALESCE(SUM(CASE
            WHEN ${continuityAttempts.id} NOT IN (${sourceAttemptId}, ${destAttemptId})
              AND ${continuityAttempts.attemptNumber} >= COALESCE((
                SELECT s_att.attempt_number
                FROM continuity_attempts AS s_att
                WHERE s_att.id = ${sourceAttemptId}
                  AND s_att.account_id = ${accountId}
                  AND s_att.migration_version = ${CONTINUITY_MIGRATION_VERSION}
              ), 0)
            THEN 1
            ELSE 0
          END), 0)`,
      })
      .from(continuityAttempts)
      .where(
        and(
          eq(continuityAttempts.accountId, accountId),
          eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION)
        )
      ),
    db
      .select({
        preExistingCount: sql<number>`COUNT(*)`,
      })
      .from(continuityObservations)
      .where(
        and(
          eq(continuityObservations.scopeKey, `attempt:${sourceAttemptId}`),
          eq(continuityObservations.outcome, 'pre_existing')
        )
      ),
    db
      .select({
        totalIncidentCount: sql<number>`COUNT(*)`,
        maxIncidentId: sql<number>`COALESCE(MAX(${continuityIncidents.id}), 0)`,
        malformedIncidentCount: sql<number>`COALESCE(SUM(CASE
            WHEN NOT ${validIncidentShapeSql}
            THEN 1
            ELSE 0
          END), 0)`,
        unremediatedIncidentCount: sql<number>`COALESCE(SUM(CASE
            WHEN ${incidentUnremediatedSql}
            THEN 1
            ELSE 0
          END), 0)`,
        unremediatedAffectingIncidentCount: sql<number>`COALESCE(SUM(CASE
            WHEN ${incidentUnremediatedSql}
              AND ${incidentAffectsAccountSql}
            THEN 1
            ELSE 0
          END), 0)`,
        unremediatedOutsidePauseCount: sql<number>`COALESCE(SUM(CASE
            WHEN ${incidentUnremediatedSql}
              AND (
                NOT ${isIncidentPauseSql}
                OR ${continuityIncidents.id} < ${rolloutPauseFirstIdSql}
              )
            THEN 1
            ELSE 0
          END), 0)`,
        accountIncidentCount: sql<number>`COALESCE(SUM(CASE
            WHEN ${continuityIncidents.assignmentId} = ${accountAssignmentIdSql}
            THEN 1
            ELSE 0
          END), 0)`,
        pauseTriggerPresent: sql<number>`COALESCE(MAX(CASE
            WHEN ${continuityIncidents.id} = ${rolloutPauseIncidentIdSql}
              AND ${continuityIncidents.id} >= ${rolloutPauseFirstIdSql}
            THEN 1
            ELSE 0
          END), 0)`,
        latestPauseRemediationId: sql<number>`COALESCE(MAX(CASE
            WHEN ${isIncidentPauseSql}
              AND ${continuityIncidents.id} >= ${rolloutPauseFirstIdSql}
            THEN COALESCE(${continuityRemediations.id}, 0)
            ELSE 0
          END), 0)`,
        latestAffectingRemediationId: sql<number>`COALESCE(MAX(CASE
            WHEN ${incidentAffectsAccountSql}
            THEN COALESCE(${continuityRemediations.id}, 0)
            ELSE 0
          END), 0)`,
        affectedByPauseIncident: sql<number>`COALESCE(MAX(CASE
            WHEN ${isIncidentPauseSql}
              AND ${continuityIncidents.id} >= ${rolloutPauseFirstIdSql}
              AND (
                ${continuityIncidents.assignmentId} = ${accountAssignmentIdSql}
                OR (
                  ${continuityIncidents.cohortId} = ${accountCohortIdSql}
                  AND ${continuityIncidents.platform} = ${accountPlatformSql}
                )
              )
            THEN 1
            ELSE 0
          END), 0)`,
        malformedRemediationBuildCount: sql<number>`COALESCE(SUM(CASE
            WHEN ${continuityRemediations.id} IS NOT NULL
              AND NOT ${remediationBuildCanonicalMatchSql}
            THEN 1
            ELSE 0
          END), 0)`,
      })
      .from(continuityIncidents)
      .leftJoin(
        continuityRemediations,
        eq(continuityRemediations.incidentId, continuityIncidents.id)
      )
      .where(
        eq(continuityIncidents.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      ),
    db
      .select({
        fixedAppBuild: continuityRemediations.fixedAppBuild,
        fixedAppBuildSortKey: continuityRemediations.fixedAppBuildSortKey,
      })
      .from(continuityRemediations)
      .innerJoin(
        continuityIncidents,
        eq(continuityIncidents.id, continuityRemediations.incidentId)
      )
      .where(
        eq(continuityIncidents.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
      .orderBy(
        desc(continuityRemediations.fixedAppBuildSortKey),
        desc(continuityRemediations.id)
      )
      .limit(1),
  ] as const
}

type RecoveryAuthorityCoreStatements = ReturnType<
  typeof buildRecoveryAuthorityCoreStatements
>

type BatchTupleResults<T extends readonly unknown[]> = {
  readonly [K in keyof T]: T[K] extends PromiseLike<infer R> ? R : never
}

type RecoveryAuthorityCoreResults =
  BatchTupleResults<RecoveryAuthorityCoreStatements>

interface EvaluateSnapshotInput {
  readonly mode: RecoveryAuthorityMode
  readonly now: number
  readonly authSnap: NormalizedAuthSnapshot
  readonly reqSnap: NormalizedRequestSnapshot
  readonly coreResults: RecoveryAuthorityCoreResults
  readonly destEvidenceRows?: readonly DestinationEvidenceRow[]
  readonly gapBatchResult?: RecoveryGapBatchResultTuple
}

const evaluateRecoveryAuthoritySnapshot = (
  input: EvaluateSnapshotInput
): RecoveryAuthorityCoreResult => {
  const {
    mode,
    now,
    authSnap,
    reqSnap,
    coreResults,
    destEvidenceRows,
    gapBatchResult,
  } = input
  const { accountId, sessionId, platform, keyEpoch } = authSnap
  const sourceAttemptId = reqSnap.source.attemptId
  const destAttemptId = reqSnap.destination.attemptId

  const [
    accountRows,
    proofRows,
    sessionRows,
    rolloutRows,
    assignmentRows,
    cohortRows,
    sourceRows,
    destRows,
    attemptOrderRows,
    sourcePreExistingObsRows,
    incidentSummaryRows,
    topRemediationBuildRows,
  ] = coreResults

  // 1. Live non-revoked unexpired committed v2 session & account proof authority.
  const accountRow = accountRows[0]
  const proofRow = proofRows[0]
  const sessionRow = sessionRows[0]

  if (!accountRow || !proofRow || !sessionRow) {
    return deny('session_invalid')
  }

  const sessionCreatedAt = sessionRow.createdAt.getTime()
  const sessionExpiresAt = sessionRow.expiresAt.getTime()
  if (
    sessionRow.platform !== platform ||
    sessionRow.revokedAt !== null ||
    sessionRow.endedReason !== null ||
    !isValidTimestampMs(sessionCreatedAt) ||
    !isValidTimestampMs(sessionExpiresAt) ||
    (mode === 'wire' && sessionCreatedAt > now) ||
    sessionCreatedAt >= sessionExpiresAt ||
    sessionExpiresAt <= now ||
    sessionRow.proofVersion !== 2 ||
    proofRow.minimumVersion !== 2 ||
    !isPositiveSafeInt(proofRow.generation) ||
    !isSafeNonNegativeInt(accountRow.keyEpoch) ||
    !isSafeNonNegativeInt(proofRow.keyEpoch) ||
    !isSafeNonNegativeInt(sessionRow.keyEpoch) ||
    accountRow.keyEpoch !== keyEpoch ||
    proofRow.keyEpoch !== accountRow.keyEpoch ||
    sessionRow.keyEpoch !== accountRow.keyEpoch
  ) {
    return deny('session_invalid')
  }

  // 2. Request epoch & committed generation crosscheck.
  if (
    reqSnap.targetKeyEpoch !== accountRow.keyEpoch ||
    reqSnap.targetKeyGeneration !== proofRow.generation
  ) {
    return deny('binding_mismatch')
  }

  // 3. Returning-device only (never allow clean-device shortcut).
  if (reqSnap.deviceMode === 'clean_device_restore') {
    return deny('clean_device_disallowed')
  }

  // 4. Rollout control, assignment, and enrolled frozen cohort checks.
  const rolloutRow = rolloutRows[0]
  const assignmentRow = assignmentRows[0]
  const cohortRow = cohortRows[0]

  if (!rolloutRow || !assignmentRow || !cohortRow) {
    return deny('not_authorized')
  }

  if (assignmentRow.outcome === 'pre_existing_issue') {
    return deny('pre_existing_issue')
  }

  const populationFrozenAt = rolloutRow.populationFrozenAt?.getTime() ?? null
  const cohortFrozenAt = cohortRow.frozenAt?.getTime() ?? null
  const firstStartedAt = assignmentRow.firstStartedAt?.getTime() ?? null

  if (
    rolloutRow.migrationVersion !== CONTINUITY_MIGRATION_VERSION ||
    (rolloutRow.status !== 'active' && rolloutRow.status !== 'paused') ||
    (rolloutRow.status === 'active' &&
      (rolloutRow.activeCohortId === null ||
        !isCohortId(rolloutRow.activeCohortId))) ||
    (rolloutRow.activeCohortId !== null &&
      !isCohortId(rolloutRow.activeCohortId)) ||
    !isValidTimestampMs(populationFrozenAt) ||
    !isPositiveSafeInt(rolloutRow.eligibleWithDataPopulation) ||
    !isContinuityPlatform(assignmentRow.platform) ||
    cohortRow.cohortId !== assignmentRow.cohortId ||
    (cohortRow.status !== 'active' && cohortRow.status !== 'completed') ||
    !isValidTimestampMs(cohortFrozenAt) ||
    !isPositiveSafeInt(cohortRow.frozenMemberCount) ||
    !isValidTimestampMs(firstStartedAt)
  ) {
    return deny('not_authorized')
  }

  // 5. Source & destination attempt existence and constant-time secret bindings.
  const sourceRow = sourceRows[0]
  const destRow = destRows[0]
  if (!sourceRow || !destRow) {
    return deny('binding_mismatch')
  }

  // Evaluate all constant-time comparisons unconditionally to avoid timing oracles.
  const sourceChallengeOk = timingSafeEqual(
    reqSnap.source.challenge,
    sourceRow.challenge
  )
  const sourceTokenOk = timingSafeEqual(
    reqSnap.source.probeObjectToken,
    sourceRow.probeObjectToken
  )
  const destChallengeOk = timingSafeEqual(
    reqSnap.destination.challenge,
    destRow.challenge
  )
  const destTokenOk = timingSafeEqual(
    reqSnap.destination.probeObjectToken,
    destRow.probeObjectToken
  )
  const challengesDistinct = !timingSafeEqual(
    sourceRow.challenge,
    destRow.challenge
  )
  const tokensDistinct = !timingSafeEqual(
    sourceRow.probeObjectToken,
    destRow.probeObjectToken
  )

  if (
    !sourceChallengeOk ||
    !sourceTokenOk ||
    !destChallengeOk ||
    !destTokenOk ||
    sourceRow.id === destRow.id ||
    !challengesDistinct ||
    !tokensDistinct
  ) {
    return deny('binding_mismatch')
  }

  // 6. Same frozen prior-data assignment, platform, epoch, and returning_device mode.
  if (
    sourceRow.assignmentId !== assignmentRow.id ||
    destRow.assignmentId !== assignmentRow.id ||
    sourceRow.cohortId !== assignmentRow.cohortId ||
    destRow.cohortId !== assignmentRow.cohortId ||
    sourceRow.hadPriorData !== assignmentRow.priorData ||
    destRow.hadPriorData !== assignmentRow.priorData ||
    sourceRow.platform !== platform ||
    destRow.platform !== platform ||
    sourceRow.targetKeyEpoch !== accountRow.keyEpoch ||
    destRow.targetKeyEpoch !== accountRow.keyEpoch
  ) {
    return deny('binding_mismatch')
  }

  if (
    sourceRow.deviceMode === 'clean_device_restore' ||
    destRow.deviceMode === 'clean_device_restore'
  ) {
    return deny('clean_device_disallowed')
  }
  if (
    sourceRow.deviceMode !== 'returning_device' ||
    destRow.deviceMode !== 'returning_device'
  ) {
    return deny('binding_mismatch')
  }

  const sourcePreExistingCount =
    sourcePreExistingObsRows[0]?.preExistingCount ?? 0
  if (
    sourceRow.failureCode === 'pre_existing_issue' ||
    sourcePreExistingCount > 0
  ) {
    return deny('pre_existing_issue')
  }

  // 7. Destination must be current, active, unexpired recovery; source must be
  //    terminal and either immediately preceding or (wire mode only) separated
  //    by a valid bounded unused recovery gap from the same atomic snapshot.
  if (!destRow.isRecovery) {
    return deny('not_recovery_attempt')
  }

  const maxAttemptNumber = attemptOrderRows[0]?.maxAttemptNumber ?? null
  const interveningCount = attemptOrderRows[0]?.interveningCount ?? 1

  if (
    assignmentRow.currentAttemptId !== destRow.id ||
    maxAttemptNumber !== destRow.attemptNumber
  ) {
    return deny('stale_attempt')
  }

  if (destRow.status === 'timed_out') {
    return deny('attempt_expired')
  }
  if (destRow.status !== 'started' && destRow.status !== 'verifying') {
    return deny('attempt_terminal')
  }

  const destStartedAt = destRow.startedAt.getTime()
  const destDeadlineAt = destRow.deadlineAt.getTime()
  if (
    !isValidTimestampMs(destStartedAt) ||
    !isValidTimestampMs(destDeadlineAt) ||
    destStartedAt > destDeadlineAt ||
    now >= destDeadlineAt
  ) {
    return deny('attempt_expired')
  }

  if (mode === 'wire') {
    if (
      !isContinuityRecoveryDeadlineAt(destDeadlineAt) ||
      destStartedAt >= destDeadlineAt
    ) {
      return deny('attempt_expired')
    }
    if (destRow.completedAt !== null) {
      return deny('attempt_terminal')
    }
    if (!destRow.isRetry) {
      return deny('not_recovery_attempt')
    }
  }

  if (!TERMINAL_PREDECESSOR_STATUSES.has(sourceRow.status)) {
    return deny('not_authorized')
  }

  if (mode === 'wire') {
    const sourceStartedAt = sourceRow.startedAt.getTime()
    const sourceDeadlineAt = sourceRow.deadlineAt.getTime()
    const sourceCompletedAt = sourceRow.completedAt?.getTime() ?? null
    if (
      (sourceRow.isRecovery && !sourceRow.isRetry) ||
      !isValidTimestampMs(sourceStartedAt) ||
      !isValidTimestampMs(sourceDeadlineAt) ||
      sourceStartedAt >= sourceDeadlineAt ||
      sourceStartedAt > now ||
      destStartedAt > now ||
      !isSafeNonNegativeInt(sourceRow.remediationWatermark) ||
      !isSafeNonNegativeInt(destRow.remediationWatermark) ||
      destRow.remediationWatermark < sourceRow.remediationWatermark
    ) {
      return deny('stale_attempt')
    }
    if (sourceRow.status === 'timed_out') {
      if (
        sourceCompletedAt === null ||
        !isValidTimestampMs(sourceCompletedAt) ||
        sourceCompletedAt < sourceDeadlineAt ||
        sourceCompletedAt > now
      ) {
        return deny('stale_attempt')
      }
    } else if (sourceRow.status === 'failed' || sourceRow.status === 'verified') {
      if (
        sourceCompletedAt === null ||
        !isValidTimestampMs(sourceCompletedAt) ||
        sourceCompletedAt < sourceStartedAt ||
        sourceCompletedAt > now
      ) {
        return deny('stale_attempt')
      }
    } else if (
      sourceCompletedAt !== null &&
      (!isValidTimestampMs(sourceCompletedAt) ||
        sourceCompletedAt < sourceStartedAt ||
        sourceCompletedAt > now)
    ) {
      return deny('stale_attempt')
    }
    if (destStartedAt < (sourceCompletedAt ?? sourceStartedAt)) {
      return deny('stale_attempt')
    }
  }

  const isAdjacent =
    isPositiveSafeInt(sourceRow.attemptNumber) &&
    isPositiveSafeInt(destRow.attemptNumber) &&
    destRow.attemptNumber === sourceRow.attemptNumber + 1 &&
    interveningCount === 0

  let skippedAttemptIds: readonly string[] = []
  if (isAdjacent) {
    if (
      mode === 'wire' &&
      (!gapBatchResult ||
        !hasCleanAdjacentWindow(gapBatchResult, sourceAttemptId, destAttemptId))
    ) {
      return deny('stale_attempt')
    }
  } else {
    if (mode !== 'wire') {
      return deny('stale_attempt')
    }
    if (!gapBatchResult) {
      return deny('authority_error')
    }
    const gapResult = validateRecoveryGapBatchResult(
      {
        accountId,
        sourceAttemptId,
        destAttemptId,
        now,
      },
      gapBatchResult
    )
    if (!gapResult.eligible) {
      return deny(mapGapIneligibleReasonToDenialCode(gapResult.reason))
    }
    skippedAttemptIds = gapResult.skippedAttemptIds
  }

  // With a live, unexpired, current destination attempt confirmed above,
  // `guard.ts` always keeps `assignment.outcome` in `'in_progress'` (or
  // `'verified'` during a post-remediation affected recheck). Reject any
  // desynced assignment outcome fail-closed.
  if (
    assignmentRow.outcome !== 'in_progress' &&
    assignmentRow.outcome !== 'verified'
  ) {
    return deny('not_authorized')
  }

  // 8. Durable monotonic incident & remediation ordering per #1657 and guard.ts.
  const incidentSummary = incidentSummaryRows[0]
  if (!incidentSummary) {
    return deny('sticky_incident_blocked')
  }

  const totalIncidentCount = incidentSummary.totalIncidentCount
  const maxIncidentId = incidentSummary.maxIncidentId
  const malformedIncidentCount = incidentSummary.malformedIncidentCount
  const unremediatedIncidentCount = incidentSummary.unremediatedIncidentCount
  const unremediatedAffectingIncidentCount =
    incidentSummary.unremediatedAffectingIncidentCount
  const unremediatedOutsidePauseCount =
    incidentSummary.unremediatedOutsidePauseCount
  const accountIncidentCount = incidentSummary.accountIncidentCount
  const pauseTriggerPresent = incidentSummary.pauseTriggerPresent === 1
  const latestPauseRemediationId = incidentSummary.latestPauseRemediationId
  const latestAffectingRemediationId =
    incidentSummary.latestAffectingRemediationId
  const affectedByPauseIncident =
    incidentSummary.affectedByPauseIncident === 1
  const malformedRemediationBuildCount =
    incidentSummary.malformedRemediationBuildCount

  // Missing/truncated/corrupted incident rows or sticky counters fail closed.
  if (
    !isSafeNonNegativeInt(rolloutRow.stickyIncidentTotal) ||
    !isSafeNonNegativeInt(totalIncidentCount) ||
    !isSafeNonNegativeInt(accountIncidentCount) ||
    totalIncidentCount !== rolloutRow.stickyIncidentTotal ||
    malformedIncidentCount > 0
  ) {
    return deny('sticky_incident_blocked')
  }

  // Assignment-level incident evidence consistency.
  if (assignmentRow.hadIncident && accountIncidentCount === 0) {
    return deny('sticky_incident_blocked')
  }
  if (
    assignmentRow.lastIncidentClass !== null &&
    (!isIncidentClass(assignmentRow.lastIncidentClass) ||
      !assignmentRow.hadIncident ||
      accountIncidentCount === 0)
  ) {
    return deny('sticky_incident_blocked')
  }

  // Corrupted pause metadata fails closed.
  const pausedAt = rolloutRow.pausedAt?.getTime() ?? null
  if (rolloutRow.status === 'active') {
    if (
      rolloutRow.pauseReason !== null ||
      pausedAt !== null ||
      rolloutRow.pauseIncidentId !== null ||
      rolloutRow.pauseFirstIncidentId !== null
    ) {
      return deny('sticky_incident_blocked')
    }
  } else {
    // rolloutRow.status === 'paused'
    if (
      !isPauseReason(rolloutRow.pauseReason) ||
      !isValidTimestampMs(pausedAt)
    ) {
      return deny('sticky_incident_blocked')
    }
    if (rolloutRow.pauseReason === 'manual') {
      if (
        rolloutRow.pauseIncidentId !== null ||
        rolloutRow.pauseFirstIncidentId !== null
      ) {
        return deny('sticky_incident_blocked')
      }
    } else if (rolloutRow.pauseIncidentId === null) {
      // Incident pause reason without latched pause_incident_id fails closed.
      return deny('sticky_incident_blocked')
    }
  }

  const isIncidentPause =
    rolloutRow.status === 'paused' && rolloutRow.pauseReason !== 'manual'

  if (isIncidentPause) {
    const pauseFirstIncidentId = rolloutRow.pauseFirstIncidentId ?? 1
    if (
      !isPositiveSafeInt(pauseFirstIncidentId) ||
      !isPositiveSafeInt(rolloutRow.pauseIncidentId) ||
      !isPositiveSafeInt(maxIncidentId) ||
      rolloutRow.pauseIncidentId < pauseFirstIncidentId ||
      rolloutRow.pauseIncidentId !== maxIncidentId ||
      !pauseTriggerPresent
    ) {
      return deny('sticky_incident_blocked')
    }
  }

  // Unremediated incidents outside an active incident pause window always
  // fail closed (corrupted/inconsistent rollout state).
  if (unremediatedOutsidePauseCount > 0) {
    return deny('sticky_incident_blocked')
  }

  // Block any unremediated incident affecting this assignment, matching
  // (cohort, platform) including destination platform, unscoped, or ambiguous.
  if (unremediatedAffectingIncidentCount > 0) {
    return deny('sticky_incident_blocked')
  }

  // Verified assignments enforce strict pause-wide rules (mirroring guard.ts
  // `isPostRemediationAffectedRecheck`): require active incident pause with
  // zero unremediated incidents across the entire pause window, positive
  // remediation, affected by pause incident, and watermark >= latest pause
  // and affecting remediations.
  if (assignmentRow.outcome === 'verified') {
    if (unremediatedIncidentCount > 0) {
      return deny('sticky_incident_blocked')
    }
    if (
      !isIncidentPause ||
      !affectedByPauseIncident ||
      !isPositiveSafeInt(latestPauseRemediationId)
    ) {
      return deny('not_authorized')
    }
    const verifiedRequiredRemediationId = Math.max(
      latestPauseRemediationId,
      latestAffectingRemediationId
    )
    if (
      !isPositiveSafeInt(destRow.remediationWatermark) ||
      destRow.remediationWatermark < verifiedRequiredRemediationId
    ) {
      return deny('sticky_incident_blocked')
    }
  } else {
    // In-flight unverified (`in_progress`) returning-device recovery stays
    // open during an incident pause when all unremediated pause incidents
    // are demonstrably scoped elsewhere (matching guard.ts:939 and
    // observations.ts:2674), while still enforcing the applicable monotonic
    // remediation watermark for any affecting incident.
    if (
      latestAffectingRemediationId > 0 &&
      (!isPositiveSafeInt(destRow.remediationWatermark) ||
        destRow.remediationWatermark < latestAffectingRemediationId)
    ) {
      return deny('sticky_incident_blocked')
    }
  }

  // 9. Minimum appBuild floor including remediation fixedAppBuild floors.
  if (malformedRemediationBuildCount > 0) {
    return deny('build_below_minimum')
  }

  const parsedDestBuild = parseAppBuild(destRow.appBuild)
  if (!parsedDestBuild || parsedDestBuild.sortKey !== destRow.appBuildSortKey) {
    return deny('build_below_minimum')
  }

  let requiredBuildSortKey: string | null = null
  if (
    rolloutRow.minAppBuild !== null ||
    rolloutRow.minAppBuildSortKey !== null
  ) {
    const parsedMinBuild = parseAppBuild(rolloutRow.minAppBuild)
    if (
      !parsedMinBuild ||
      parsedMinBuild.sortKey !== rolloutRow.minAppBuildSortKey
    ) {
      return deny('build_below_minimum')
    }
    requiredBuildSortKey = parsedMinBuild.sortKey
  }

  const topRemediationBuild = topRemediationBuildRows[0]
  if (topRemediationBuild) {
    const parsedFixedBuild = parseAppBuild(topRemediationBuild.fixedAppBuild)
    if (
      !parsedFixedBuild ||
      parsedFixedBuild.sortKey !== topRemediationBuild.fixedAppBuildSortKey
    ) {
      return deny('build_below_minimum')
    }
    if (
      requiredBuildSortKey === null ||
      parsedFixedBuild.sortKey > requiredBuildSortKey
    ) {
      requiredBuildSortKey = parsedFixedBuild.sortKey
    }
  }

  if (
    requiredBuildSortKey !== null &&
    parsedDestBuild.sortKey < requiredBuildSortKey
  ) {
    return deny('build_below_minimum')
  }

  // 10. Wire mode requires strict valid existing 0016 recovery evidence on
  //     destination for both adjacent and non-adjacent cases (never backfill).
  let destinationEvidence: ValidatedDestinationRecoveryEvidence | null = null
  if (mode === 'wire') {
    destinationEvidence = parseDestinationRecoveryEvidence(
      destRow.id,
      destEvidenceRows ?? []
    )
    if (!destinationEvidence) {
      return deny('not_authorized')
    }
  }

  // 11. Approved read-only handoff projection with account-scoped sticky history.
  const stickyIncidentCount = accountIncidentCount
  const stickyIncidentPresent = stickyIncidentCount > 0

  return {
    authorized: true,
    now,
    request: reqSnap,
    projection: Object.freeze({
      accountId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      sessionId,
      platform,
      assignmentId: assignmentRow.id,
      cohortId: assignmentRow.cohortId,
      priorData: assignmentRow.priorData,
      assignmentOutcome: assignmentRow.outcome,
      source: Object.freeze({
        attemptId: sourceRow.id,
        challenge: sourceRow.challenge,
        probeObjectToken: sourceRow.probeObjectToken,
        attemptNumber: sourceRow.attemptNumber,
      }),
      destination: Object.freeze({
        attemptId: destRow.id,
        challenge: destRow.challenge,
        probeObjectToken: destRow.probeObjectToken,
        attemptNumber: destRow.attemptNumber,
        attemptStatus: destRow.status,
        deadlineAt: destDeadlineAt,
        remediationWatermark: destRow.remediationWatermark,
      }),
      deviceMode: 'returning_device',
      targetKeyEpoch: accountRow.keyEpoch,
      targetKeyGeneration: proofRow.generation,
      rolloutStatus: rolloutRow.status,
      stickyIncidentPresent,
      stickyIncidentCount,
      skippedAttemptIds: Object.freeze([...skippedAttemptIds]),
      destinationEvidence,
    }),
  }
}

const authorizeRecoveryCore = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  request: unknown,
  options: AuthorizeRecoveryBaselineHandoffOptions | undefined,
  mode: RecoveryAuthorityMode
): Promise<RecoveryAuthorityCoreResult> => {
  const accountsDb = snapshotAccountsDb(env)
  if (!accountsDb) {
    return deny('authority_error')
  }

  const now = snapshotOptionsNow(options, mode)
  if (now === null) {
    return deny('authority_error')
  }

  const authSnap = snapshotTrustedAuth(auth, mode)
  if (!authSnap) {
    return deny('session_invalid')
  }

  let reqSnap: NormalizedRequestSnapshot
  if (mode === 'wire') {
    const wireReq = snapshotWireRequest(request, authSnap)
    if (!wireReq.ok) {
      return deny(wireReq.code)
    }
    reqSnap = wireReq.request
  } else {
    const legacyReq = snapshotLegacyRequest(request)
    if (!legacyReq) {
      return deny('binding_mismatch')
    }
    // Cross-check caller-supplied identity against the trusted bearer snapshot.
    if (
      legacyReq.accountId !== authSnap.accountId ||
      legacyReq.sessionId !== authSnap.sessionId
    ) {
      return deny('binding_mismatch')
    }
    reqSnap = legacyReq
  }

  const queryParams: RecoveryAuthorityQueryParams = {
    accountId: authSnap.accountId,
    sessionId: authSnap.sessionId,
    sourceAttemptId: reqSnap.source.attemptId,
    destAttemptId: reqSnap.destination.attemptId,
  }

  try {
    const db = continuityDb(accountsDb)
    const coreStatements = buildRecoveryAuthorityCoreStatements(db, queryParams)

    if (mode === 'legacy_adjacent') {
      // Single atomic read-only D1 transaction across all authoritative tables
      // (strictly <= 1 row per statement, preserving legacy behavior unchanged).
      const coreResults = await db.batch(coreStatements)
      return evaluateRecoveryAuthoritySnapshot({
        mode,
        now,
        authSnap,
        reqSnap,
        coreResults,
      })
    }

    const builtGap = buildRecoveryGapBatchStatements(db, {
      accountId: queryParams.accountId,
      sourceAttemptId: queryParams.sourceAttemptId,
      destAttemptId: queryParams.destAttemptId,
    })
    if (!builtGap.ok) {
      return deny('authority_error')
    }

    const destEvidenceStmt = buildDestinationRecoveryEvidenceStatement(
      db,
      queryParams.destAttemptId
    )

    // Single atomic read-only D1 transaction combining all authoritative core
    // reads, destination 0016 recovery evidence, and bounded gap validation.
    const [
      accountRows,
      proofRows,
      sessionRows,
      rolloutRows,
      assignmentRows,
      cohortRows,
      sourceRows,
      destRows,
      attemptOrderRows,
      sourcePreExistingObsRows,
      incidentSummaryRows,
      topRemediationBuildRows,
      destEvidenceRows,
      gapSummaryRows,
      gapWindowRows,
    ] = await db.batch([
      ...coreStatements,
      destEvidenceStmt,
      ...builtGap.statements,
    ])

    const coreResults: RecoveryAuthorityCoreResults = [
      accountRows,
      proofRows,
      sessionRows,
      rolloutRows,
      assignmentRows,
      cohortRows,
      sourceRows,
      destRows,
      attemptOrderRows,
      sourcePreExistingObsRows,
      incidentSummaryRows,
      topRemediationBuildRows,
    ]
    const gapBatchResult: RecoveryGapBatchResultTuple = [
      gapSummaryRows,
      gapWindowRows,
    ]

    return evaluateRecoveryAuthoritySnapshot({
      mode,
      now,
      authSnap,
      reqSnap,
      coreResults,
      destEvidenceRows,
      gapBatchResult,
    })
  } catch (error) {
    captureFailure(
      error,
      mode === 'wire'
        ? 'continuity/authorizeRecoveryHandoffWire'
        : 'continuity/authorizeRecoveryBaselineHandoff'
    )
    return deny('authority_error')
  }
}

const toBaselineAuthorization = (
  projection: ValidatedRecoveryAuthorityProjection
): Extract<ContinuityRecoveryHandoffAuthorization, { authorized: true }> => ({
  authorized: true,
  accountId: projection.accountId,
  migrationVersion: projection.migrationVersion,
  sessionId: projection.sessionId,
  source: {
    attemptId: projection.source.attemptId,
    challenge: projection.source.challenge,
    probeObjectToken: projection.source.probeObjectToken,
  },
  destination: {
    attemptId: projection.destination.attemptId,
    challenge: projection.destination.challenge,
    probeObjectToken: projection.destination.probeObjectToken,
  },
  deviceMode: projection.deviceMode,
  targetKeyEpoch: projection.targetKeyEpoch,
  targetKeyGeneration: projection.targetKeyGeneration,
  isRecovery: true,
  isCurrentAttempt: true,
  attemptStatus: projection.destination.attemptStatus,
  deadlineAt: projection.destination.deadlineAt,
  rolloutStatus: projection.rolloutStatus,
  verificationAndRecoveryOpen: true,
  stickyIncidentPresent: projection.stickyIncidentPresent,
  stickyIncidentCount: projection.stickyIncidentCount,
  unremediatedIncidentBlocking: false,
})

/**
 * Authorizes a read-only recovery baseline handoff between a terminal
 * immediately-preceding attempt (`request.source`) and a live unexpired
 * current `returning_device` recovery attempt (`request.destination`) in one
 * coherent atomic D1 snapshot.
 */
export const authorizeRecoveryBaselineHandoff = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  request: ContinuityRecoveryHandoffAuthorityRequest,
  options?: AuthorizeRecoveryBaselineHandoffOptions
): Promise<ContinuityRecoveryHandoffAuthorization> => {
  const result = await authorizeRecoveryCore(
    env,
    auth,
    request,
    options,
    'legacy_adjacent'
  )
  return result.authorized
    ? toBaselineAuthorization(result.projection)
    : deny(result.code)
}

/**
 * Authorizes a read-only recovery handoff using the canonical shared wire
 * contract (`@shared/continuity/recoveryHandoff`) in one atomic D1 snapshot.
 *
 * Permits adjacent handoffs (`skippedAttemptIds: []`) and bounded non-adjacent
 * handoffs (1..8 unused expired guard-created returning-device recovery retry
 * attempts validated via `validateRecoveryGapBatchResult` over the same
 * atomic `db.batch` snapshot), requiring strict valid existing 0016 recovery
 * evidence on `destination` in both cases and reflecting the actual
 * `verification_started` boolean integer without writing or backfilling.
 */
export const authorizeRecoveryHandoffWire = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  request: ContinuityRecoveryHandoffWireRequest,
  options?: AuthorizeRecoveryBaselineHandoffOptions
): Promise<ContinuityRecoveryHandoffWireResponse> => {
  const result = await authorizeRecoveryCore(env, auth, request, options, 'wire')
  if (!result.authorized) {
    return deny(result.code)
  }

  const { projection, now } = result
  if (!projection.destinationEvidence) {
    return deny('not_authorized')
  }

  const candidate: ContinuityRecoveryHandoffAuthorizedWireResponse = {
    ...toBaselineAuthorization(projection),
    skippedAttemptIds: [...projection.skippedAttemptIds],
    verificationStarted:
      projection.destinationEvidence.verificationStarted === 1,
  }

  const encoded = encodeContinuityRecoveryHandoffResponse(
    candidate,
    result.request as ContinuityRecoveryHandoffWireRequest,
    { now }
  )
  return encoded.ok ? encoded.response : deny('authority_error')
}
