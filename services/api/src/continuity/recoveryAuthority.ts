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
import { continuityDb } from './guard'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityIncidents,
  continuityObservations,
  continuityRemediations,
  continuityRolloutState,
} from './schema'

/**
 * Dormant read-only server D1 authorization function binding a terminal
 * immediately-preceding attempt (`source`) to a live, unexpired, current
 * `returning_device` recovery attempt (`destination`) for post-quantum
 * migration continuity baseline handoff (migration version 2).
 *
 * Security & privacy invariants:
 * - Strictly read-only: performs zero D1 writes and never grants or implies a
 *   verified continuity outcome. Never exposed over HTTP here.
 * - Executes all authoritative reads inside a single atomic `db.batch([...])`
 *   transaction using O(1) scoped and aggregate SQL queries (never loading the
 *   full incident/remediation history into JS) so concurrent revocations,
 *   epoch/generation changes, attempt supersessions, expiries, pauses,
 *   incidents, remediations, or build-floor bumps can never yield a torn
 *   snapshot.
 * - Derives caller identity exclusively from the trusted `AccountAuth` bearer
 *   snapshot (strict plain-object check, immutable across `await`, guarded
 *   against throwing getters/Proxies) and cross-checks every request field
 *   against it; rejects unexpected properties and never treats caller-supplied
 *   fields as authoritative evidence.
 * - Requires a live, non-revoked, unexpired, committed v2 session matching the
 *   account, platform, current key epoch, and committed `account_proofs`
 *   generation.
 * - Enforces exact distinct `source` and `destination` attempt IDs, challenges,
 *   and probe object tokens (verified unconditionally with `timingSafeEqual`),
 *   same frozen prior-data assignment (`in_progress` or affected-recheck
 *   `verified`), enrolled frozen cohort (`frozenMemberCount > 0`),
 *   `returning_device` only (no clean-device or `pre_existing_issue` shortcut),
 *   terminal immediately-preceding `source`, active unexpired current recovery
 *   `destination`, active or paused rollout with coherent pause metadata,
 *   minimum build floor (including remediation `fixed_app_build` floors), and
 *   durable monotonic incident/remediation ordering per #1657 and `guard.ts`
 *   while preserving account-scoped sticky incident history after remediation.
 * - Never echoes privileged fleet state, raw D1 autoincrement IDs, cohort IDs,
 *   or incident/build internals, and never logs sensitive values.
 *
 * Known unresolved lifecycle limitation (read-only schema scope):
 * - Because this function strictly enforces immediately-preceding attempts
 *   (`destination.attemptNumber === source.attemptNumber + 1` with zero
 *   intervening attempts) without schema writes, if `A -> B` handoff is
 *   interrupted before `B` persists any local baseline and `B` subsequently
 *   expires before recovery attempt `C` opens, `B` has no local baseline to
 *   hand off to `C` and `A -> C` is fail-closed denied as `stale_attempt`.
 *   Resolving that window safely requires either clean-device recovery or a
 *   future durable handoff-lineage schema extension.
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

const deny = (
  code: ContinuityRecoveryHandoffDenialCode
): ContinuityRecoveryHandoffAuthorization => ({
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

const snapshotTrustedAuth = (auth: unknown): NormalizedAuthSnapshot | null => {
  try {
    if (!isStrictPlainObject(auth)) return null
    const accountId = auth.accountId
    const sessionId = auth.sessionId
    const platform = auth.platform
    const keyEpoch = auth.keyEpoch
    const proofVersion = auth.proofVersion
    const proofGuard = auth.proofGuard

    if (
      !isValidAccountId(accountId) ||
      !isValidAccountId(sessionId) ||
      !isSessionPlatform(platform) ||
      !isSafeNonNegativeInt(keyEpoch) ||
      proofVersion !== 2
    ) {
      return null
    }
    if (proofGuard !== undefined && proofGuard !== true) {
      return null
    }

    return Object.freeze({
      accountId,
      sessionId,
      platform,
      keyEpoch,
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

const snapshotRequest = (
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

const snapshotOptionsNow = (options: unknown): number | null => {
  try {
    if (options === undefined) {
      const now = Date.now()
      return isValidTimestampMs(now) ? now : null
    }
    if (!isStrictPlainObject(options)) return null
    for (const key of Object.keys(options)) {
      if (!OPTIONS_KEYS.has(key)) return null
    }
    const rawNow = options.now
    if (rawNow === undefined) {
      const now = Date.now()
      return isValidTimestampMs(now) ? now : null
    }
    return isValidTimestampMs(rawNow) ? rawNow : null
  } catch {
    return null
  }
}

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
  const accountsDb = snapshotAccountsDb(env)
  if (!accountsDb) {
    return deny('authority_error')
  }

  const now = snapshotOptionsNow(options)
  if (now === null) {
    return deny('authority_error')
  }

  const authSnap = snapshotTrustedAuth(auth)
  if (!authSnap) {
    return deny('session_invalid')
  }

  const reqSnap = snapshotRequest(request)
  if (!reqSnap) {
    return deny('binding_mismatch')
  }

  // Cross-check caller-supplied identity against the trusted bearer snapshot.
  if (
    reqSnap.accountId !== authSnap.accountId ||
    reqSnap.sessionId !== authSnap.sessionId
  ) {
    return deny('binding_mismatch')
  }

  const { accountId, sessionId, platform, keyEpoch } = authSnap
  const sourceAttemptId = reqSnap.source.attemptId
  const destAttemptId = reqSnap.destination.attemptId

  try {
    const db = continuityDb(accountsDb)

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

    // Single atomic read-only D1 transaction across all authoritative tables.
    // Every query returns O(1) rows (at most 1 row) with unique column aliases
    // so D1's batch format cannot collide across joined tables.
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
    ] = await db.batch([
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
            eq(
              continuityCohorts.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            ),
            sql`${continuityCohorts.cohortId} = ${accountCohortIdSql}`
          )
        ),
      db
        .select({
          id: continuityAttempts.id,
          assignmentId: continuityAttempts.assignmentId,
          cohortId: continuityAttempts.cohortId,
          attemptNumber: continuityAttempts.attemptNumber,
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
          remediationWatermark: continuityAttempts.remediationWatermark,
        })
        .from(continuityAttempts)
        .where(
          and(
            eq(continuityAttempts.id, sourceAttemptId),
            eq(continuityAttempts.accountId, accountId),
            eq(
              continuityAttempts.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            )
          )
        ),
      db
        .select({
          id: continuityAttempts.id,
          assignmentId: continuityAttempts.assignmentId,
          cohortId: continuityAttempts.cohortId,
          attemptNumber: continuityAttempts.attemptNumber,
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
          remediationWatermark: continuityAttempts.remediationWatermark,
        })
        .from(continuityAttempts)
        .where(
          and(
            eq(continuityAttempts.id, destAttemptId),
            eq(continuityAttempts.accountId, accountId),
            eq(
              continuityAttempts.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            )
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
            eq(
              continuityAttempts.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            )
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
          eq(
            continuityIncidents.migrationVersion,
            CONTINUITY_MIGRATION_VERSION
          )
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
          eq(
            continuityIncidents.migrationVersion,
            CONTINUITY_MIGRATION_VERSION
          )
        )
        .orderBy(
          desc(continuityRemediations.fixedAppBuildSortKey),
          desc(continuityRemediations.id)
        )
        .limit(1),
    ])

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
    //    terminal and immediately preceding.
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

    if (!TERMINAL_PREDECESSOR_STATUSES.has(sourceRow.status)) {
      return deny('not_authorized')
    }

    if (
      !isPositiveSafeInt(sourceRow.attemptNumber) ||
      !isPositiveSafeInt(destRow.attemptNumber) ||
      destRow.attemptNumber !== sourceRow.attemptNumber + 1 ||
      interveningCount !== 0
    ) {
      return deny('stale_attempt')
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
    if (
      !parsedDestBuild ||
      parsedDestBuild.sortKey !== destRow.appBuildSortKey
    ) {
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

    // 10. Approved read-only handoff binding with account-scoped sticky history.
    const stickyIncidentCount = accountIncidentCount
    const stickyIncidentPresent = stickyIncidentCount > 0

    return {
      authorized: true,
      accountId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      sessionId,
      source: {
        attemptId: sourceRow.id,
        challenge: sourceRow.challenge,
        probeObjectToken: sourceRow.probeObjectToken,
      },
      destination: {
        attemptId: destRow.id,
        challenge: destRow.challenge,
        probeObjectToken: destRow.probeObjectToken,
      },
      deviceMode: 'returning_device',
      targetKeyEpoch: accountRow.keyEpoch,
      targetKeyGeneration: proofRow.generation,
      isRecovery: true,
      isCurrentAttempt: true,
      attemptStatus: destRow.status,
      deadlineAt: destDeadlineAt,
      rolloutStatus: rolloutRow.status,
      verificationAndRecoveryOpen: true,
      stickyIncidentPresent,
      stickyIncidentCount,
      unremediatedIncidentBlocking: false,
    }
  } catch (error) {
    captureFailure(error, 'continuity/authorizeRecoveryBaselineHandoff')
    return deny('authority_error')
  }
}
