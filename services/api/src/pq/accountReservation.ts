import { and, eq, gt, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import { sessionMayAct } from '../accounts/activity'
import type { AccountAuth } from '../accounts/auth'
import { ACCOUNT_LIMITS, isAccountId } from '../accounts/contracts'
import { liveSessionProofRefusal } from '../accounts/proofPolicy'
import {
  SESSION_PLATFORMS,
  accountProofGuards,
  accountSessions,
  accounts,
  type SessionPlatform,
} from '../accounts/schema'
import { liveSessionPolicy } from '../accounts/sessionStore'
import { STEP_UP_EXEMPT } from '../accounts/stepUp'
import { accountsDb, changes } from '../accounts/store'
import { ACCESS_TOKEN_SECONDS, IAT_SKEW_SECONDS } from '../accounts/tokens'
import { isPlainObject } from '../buddies/contracts'
import {
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  isAttemptId,
  isChallengeToken,
  isDedupKey,
  isDeviceMode,
  isKeyEpoch,
  isValidAccountId,
  parseAppBuild,
  type ContinuityDeviceMode,
  type ParsedAppBuild,
  type StageMigrationStartResult,
} from '../continuity/contracts'
import {
  activeRolloutGuardSql,
  continuityDb,
  stageMigrationStart,
} from '../continuity/guard'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityRolloutState,
} from '../continuity/schema'
import { timingSafeEqual } from '../crypto'
import { captureFailure } from '../sentry'
import type { Environment } from '../types'

/**
 * Dormant internal D1 enrollment staging and account proof-guard reservation
 * boundary for post-quantum (v2) enrollment.
 *
 * Unresolved prerequisites owned by the future verified enrollment coordinator
 * and protocol layers (NOT implemented here):
 * 1. Dual ownership proofs: Neither staging nor reservation verifies
 *    cryptographic ownership proofs. Before committing `account_proofs`, the
 *    future coordinator must verify dual ownership proofs binding both the
 *    existing v1 Ed25519 account key and the candidate v2 ML-DSA-65 proof key
 *    to the same account, key epoch, attempt id, and server-issued challenge.
 * 2. Recovery enrollment semantics: Recovery-only continuity attempts
 *    (`att.is_recovery = 1`) are strictly rejected on both enrollment staging
 *    and proof-guard reservation (including retries, even when rollout is
 *    active). Post-incident or recovery-path enrollment/re-enrollment behavior
 *    remains unresolved and intentionally outside this boundary; ordinary
 *    `beginRecoveryVerificationAttempt` recovery/verification is preserved.
 * 3. Attested phone freshness: Per `src/accounts/stepUp.ts` (`STEP_UP_EXEMPT`),
 *    attested phone sessions (`ios`, `android`) and `dev` bypass are exempt
 *    from the 5-minute web `step_up_at` check because phones attest at session
 *    open and perform on-device biometrics. Server-verified recent phone
 *    biometric or re-attestation freshness beyond live session validity and
 *    `sessionMayAct` is NOT enforced here and remains an unresolved
 *    prerequisite for final enrollment authorization.
 * 4. Final commit reauthorization: Readiness polling on an existing guard row
 *    after the 1021-second drain deliberately does not require fresh web
 *    step-up on every poll (since 1021s exceeds the 300s web step-up window).
 *    The guard belongs to the account. An abandoned attempt can leave it
 *    ready before a later attempt even starts. Readiness only establishes
 *    that the token drain elapsed. It says nothing about who staged the
 *    current attempt or when the caller last authenticated.
 *    The future final commit step MUST independently reauthorize the live v1
 *    caller (including fresh web step-up / required caller freshness, active
 *    account and matching epoch, `sessionMayAct`, active rollout and attempt
 *    state, verified dual ownership proofs, and DB-clock drain readiness
 *    `reserved_at + 1020 < unixepoch()`).
 *
 * Security invariants enforced here:
 * - Fail closed by default (disabled/missing rollout, unassigned account,
 *   unfrozen/inactive cohort, paused rollout, build below floor, ended/revoked/
 *   rekeyed/suspended session, committed proof, missing/future/stale web
 *   step-up, recovery-only attempt, or stale/expired/wrong/drifted attempt
 *   write nothing).
 * - Enrollment staging derives `accountId`, `platform`, and `targetKeyEpoch`
 *   exclusively from a trusted live v1 `AccountAuth`, binds the fixed 1921s
 *   enrollment attempt window, and rechecks all session, account, step-up,
 *   rollout, cohort, build, platform, and current-attempt predicates
 *   atomically inside the D1 batch transaction on both first staging and
 *   deduplicated retry before returning challenges.
 * - Proof-guard reservation enforces all predicates atomically inside a single
 *   D1 batch transaction for both first insertion (`INSERT ... SELECT ... ON
 *   CONFLICT DO NOTHING`, requiring fresh web step-up) and duplicate readiness
 *   polls (guarded `SELECT` in the same transaction, without requiring fresh
 *   web step-up on polls after the guard row exists), while rejecting
 *   `att.is_recovery = 1` on both first insert and retries.
 * - Reuses migration 0012's immutable `account_proof_guards` table and DB clock
 *   (`unixepoch()`); never restarts `reserved_at` on retry (`NO INSERT OR
 *   REPLACE`), and reports readiness strictly at
 *   `reserved_at + 1020 < unixepoch()` (draining with `retryAfterSeconds: 1`
 *   at 1020s, ready at 1021s).
 * - Staging and reservation never write `account_proofs`, never raise
 *   `minimum_version`, and never commit or authorize a v2 credential.
 *
 * Privacy: never logs account ids, session ids, attempt ids, or challenges.
 */

/**
 * 900s access token lifetime plus two 60s `iat` clock-skew allowances, matching
 * migration `0012_account-proof-guard.sql` (`reserved_at + 1020 < unixepoch()`).
 */
export const ACCOUNT_PROOF_DRAIN_SECONDS =
  ACCESS_TOKEN_SECONDS + 2 * IAT_SKEW_SECONDS

/**
 * Fixed 1921-second enrollment attempt window: 1021s strict token drain plus
 * the ordinary 900s verification budget. Never extends an existing attempt,
 * bearer token, or web step-up window.
 */
export const ACCOUNT_ENROLLMENT_ATTEMPT_TIMEOUT_MS =
  (ACCOUNT_PROOF_DRAIN_SECONDS + 1) * 1_000 +
  CONTINUITY_DEFAULTS.attemptTimeoutMs

export type AccountReservationEnv = Pick<Environment, 'ACCOUNTS_DB'>

export interface StageAccountEnrollmentAttemptInput {
  /**
   * Verified v1 caller identity from `AccountAuth`. Must carry a live v1
   * session id, platform, and `keyEpoch` (live tickets without `keyEpoch` and
   * v2 sessions are refused). `accountId`, `platform`, and `targetKeyEpoch`
   * are derived exclusively from this trusted `AccountAuth`.
   */
  auth: AccountAuth
  /** Caller-provided idempotency key so retried stage calls deduplicate cleanly. */
  idempotencyKey: string
  /** Authenticated device mode for this enrollment attempt. */
  deviceMode: ContinuityDeviceMode
  /** Authenticated, server-trusted app build (`major.minor.patch[+build]`). */
  appBuild: string
  /**
   * Optional epoch-ms clock for session expiry, web step-up freshness, and
   * attempt deadline checks (defaults to `Date.now()`).
   */
  now?: number
}

export type StageAccountEnrollmentDenyCode =
  | 'db_unavailable'
  | 'invalid_input'
  | 'unauthorized'
  | 'account_suspended'
  | 'key_changed'
  | 'already_committed'
  | 'step_up_required'
  | 'rollout_disabled'
  | 'rollout_paused'
  | 'population_not_frozen'
  | 'rollout_inactive'
  | 'not_assigned'
  | 'cohort_not_active'
  | 'already_verified'
  | 'pre_existing_issue'
  | 'build_below_minimum'
  | 'attempt_in_progress'
  | 'recovery_attempt_not_allowed'
  | 'stale_attempt'
  | 'attempt_timed_out'
  | 'attempt_terminal'
  | 'platform_mismatch'
  | 'build_mismatch'
  | 'epoch_mismatch'
  | 'enrollment_ineligible'
  | 'guard_error'

export type StageAccountEnrollmentAttemptResult =
  | Extract<StageMigrationStartResult, { ok: true }>
  | {
      ok: false
      code: StageAccountEnrollmentDenyCode
    }

export interface ReserveAccountProofGuardInput {
  /**
   * Verified v1 caller identity from `AccountAuth`. Must carry a live v1
   * session id, platform, and `keyEpoch` (live tickets without `keyEpoch` and
   * v2 sessions are refused).
   */
  auth: AccountAuth
  /** Authenticated, server-trusted app build (`major.minor.patch[+build]`). */
  appBuild: string
  /** Current running migration v2 enrollment continuity attempt id. */
  attemptId: string
  /** Server-issued challenge nonce bound to `attemptId`. */
  challenge: string
  /**
   * Optional epoch-ms clock for session expiry, web step-up freshness, and
   * attempt deadline checks (defaults to `Date.now()`). Reservation timestamps
   * and drain readiness always come from D1's `unixepoch()` clock.
   */
  now?: number
}

export type AccountReservationDenyCode =
  | 'db_unavailable'
  | 'invalid_input'
  | 'unauthorized'
  | 'account_suspended'
  | 'key_changed'
  | 'already_committed'
  | 'step_up_required'
  | 'rollout_disabled'
  | 'rollout_paused'
  | 'population_not_frozen'
  | 'rollout_inactive'
  | 'not_assigned'
  | 'cohort_not_active'
  | 'already_verified'
  | 'pre_existing_issue'
  | 'build_below_minimum'
  | 'attempt_not_found'
  | 'recovery_attempt_not_allowed'
  | 'stale_attempt'
  | 'attempt_timed_out'
  | 'attempt_terminal'
  | 'platform_mismatch'
  | 'epoch_mismatch'
  | 'invalid_challenge'
  | 'reservation_ineligible'
  | 'guard_error'

export type AccountReservationStatus = 'draining' | 'ready'

export type ReserveAccountProofGuardResult =
  | {
      ok: true
      /**
       * `'draining'` while `reservedAt + 1020 >= dbNowSeconds` (including the
       * 1020s equality boundary); `'ready'` once `reservedAt + 1020 < dbNowSeconds`
       * (from 1021s onward).
       */
      status: AccountReservationStatus
      /** True only when this call inserted the immutable guard row. */
      created: boolean
      /** Immutable DB-clock reservation timestamp (Unix seconds). */
      reservedAt: number
      /** First DB-clock second when commit window opens (`reservedAt + 1021`). */
      readyAt: number
      /** Remaining whole seconds until `readyAt` from DB clock (`0` when ready). */
      retryAfterSeconds: number
      /** Authoritative DB clock reading (`unixepoch()`, Unix seconds). */
      dbNowSeconds: number
      /** Migration 0012 drain duration (`1020` seconds). */
      drainSeconds: typeof ACCOUNT_PROOF_DRAIN_SECONDS
    }
  | {
      ok: false
      code: AccountReservationDenyCode
    }

const isSessionPlatform = (value: unknown): value is SessionPlatform =>
  typeof value === 'string' &&
  (SESSION_PLATFORMS as readonly string[]).includes(value)

type ValidatedAuth = AccountAuth & { keyEpoch: number }

interface ValidatedStageInput {
  auth: ValidatedAuth
  idempotencyKey: string
  deviceMode: ContinuityDeviceMode
  parsedBuild: ParsedAppBuild
  now: number
}

export interface ValidatedReserveInput {
  auth: ValidatedAuth
  parsedBuild: ParsedAppBuild
  attemptId: string
  challenge: string
  now: number
}

const validateAuth = (value: unknown): ValidatedAuth | null => {
  if (!isPlainObject(value)) return null
  const raw = value as Record<string, unknown>
  const accountId = raw.accountId
  const sessionId = raw.sessionId
  const platform = raw.platform
  const keyEpoch = raw.keyEpoch
  const proofVersion = raw.proofVersion
  const proofGuard = raw.proofGuard
  const capabilities = raw.capabilities
  if (
    !isValidAccountId(accountId) ||
    !isAccountId(sessionId) ||
    !isSessionPlatform(platform) ||
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    !isKeyEpoch(keyEpoch)
  ) {
    return null
  }
  if (proofVersion !== undefined && proofVersion !== 2) return null
  if (proofGuard !== undefined && proofGuard !== true) return null
  return {
    accountId,
    sessionId,
    platform,
    keyEpoch,
    ...(proofVersion === 2 ? { proofVersion: 2 as const } : {}),
    ...(proofGuard === true ? { proofGuard: true as const } : {}),
    ...(Array.isArray(capabilities)
      ? { capabilities: capabilities as readonly string[] }
      : {}),
  }
}

const validateNow = (value: unknown): number | null => {
  if (value === undefined) return Date.now()
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return null
  }
  return value
}

const validateStageInput = (
  input: StageAccountEnrollmentAttemptInput
): ValidatedStageInput | null => {
  if (!isPlainObject(input)) return null
  const raw = input as unknown as Record<string, unknown>
  const auth = validateAuth(raw.auth)
  if (!auth) return null
  const idempotencyKey = raw.idempotencyKey
  const deviceMode = raw.deviceMode
  if (!isDedupKey(idempotencyKey) || !isDeviceMode(deviceMode)) {
    return null
  }
  const parsedBuild = parseAppBuild(raw.appBuild)
  if (!parsedBuild) return null
  const now = validateNow(raw.now)
  if (now === null) return null
  return {
    auth,
    idempotencyKey,
    deviceMode,
    parsedBuild,
    now,
  }
}

export const validateReserveInput = (
  input: ReserveAccountProofGuardInput
): ValidatedReserveInput | null => {
  if (!isPlainObject(input)) return null
  const raw = input as unknown as Record<string, unknown>
  const auth = validateAuth(raw.auth)
  if (!auth) return null
  const attemptId = raw.attemptId
  const challenge = raw.challenge
  if (!isAttemptId(attemptId) || !isChallengeToken(challenge)) {
    return null
  }
  const parsedBuild = parseAppBuild(raw.appBuild)
  if (!parsedBuild) return null
  const now = validateNow(raw.now)
  if (now === null) return null
  return {
    auth,
    parsedBuild,
    attemptId,
    challenge,
    now,
  }
}

/**
 * Web step-up 5-minute freshness policy matching `src/accounts/stepUp.ts`,
 * additionally rejecting null or future `step_up_at` timestamps. Attested
 * phone platforms (`ios`, `android`) and `dev` are exempt via `STEP_UP_EXEMPT`.
 */
const hasFreshWebStepUp = (
  platform: SessionPlatform,
  stepUpAtMs: number | null | undefined,
  now: number
): boolean => {
  if (STEP_UP_EXEMPT.includes(platform)) return true
  return (
    stepUpAtMs != null &&
    Number.isSafeInteger(stepUpAtMs) &&
    stepUpAtMs <= now &&
    now - stepUpAtMs <= ACCOUNT_LIMITS.stepUpMs
  )
}

const stepUpGuardSql = (
  platform: SessionPlatform,
  now: number,
  requireFreshStepUp: boolean
) =>
  !requireFreshStepUp || STEP_UP_EXEMPT.includes(platform)
    ? sql`1`
    : sql`(
        sess.step_up_at IS NOT NULL
        AND sess.step_up_at <= ${now}
        AND sess.step_up_at >= ${now - ACCOUNT_LIMITS.stepUpMs}
      )`

/**
 * Authoritative SQLite caller-authority predicate passed into
 * `stageMigrationStart` so enrollment staging atomically requires a trusted
 * live v1 session, matching active account/platform/epoch, `sessionMayAct`,
 * no committed proof, non-verified/non-pre-existing assignment outcome, and
 * fresh web step-up (exempting `STEP_UP_EXEMPT`).
 */
const enrollmentStageEligibilitySql = (
  auth: ValidatedAuth,
  now: number
) => sql`EXISTS (
  SELECT 1
  FROM accounts AS acct
  INNER JOIN account_sessions AS sess
    ON sess.account_id = acct.id
  INNER JOIN continuity_assignments AS enr_assign
    ON enr_assign.account_id = acct.id
  WHERE acct.id = ${auth.accountId}
    AND acct.status = 'active'
    AND acct.key_epoch = ${auth.keyEpoch}
    AND sess.id = ${auth.sessionId}
    AND sess.platform = ${auth.platform}
    AND sess.revoked_at IS NULL
    AND sess.expires_at > ${now}
    AND sess.proof_version = 1
    AND sess.key_epoch = ${auth.keyEpoch}
    AND ${sessionMayAct(auth.accountId, auth.sessionId, now)}
    AND ${stepUpGuardSql(auth.platform, now, true)}
    AND NOT EXISTS (
      SELECT 1 FROM account_proofs AS proof
      WHERE proof.account_id = acct.id
    )
    AND enr_assign.migration_version = ${CONTINUITY_MIGRATION_VERSION}
    AND enr_assign.outcome NOT IN ('verified', 'pre_existing_issue')
)`

/**
 * Authoritative SQLite eligibility predicate evaluated inside the atomic D1
 * batch transaction for both the guarded `INSERT ... ON CONFLICT DO NOTHING`
 * (`requireFreshStepUp: true`) and the guarded readiness `SELECT`
 * (`requireFreshStepUp: false`), and reused as a building block by
 * `finalEnrollmentEligibleSql` (`extraWhere`). Rejects recovery-only attempts
 * (`att.is_recovery = 0`) on both first insert and retries.
 */
export const reservationEligibleSql = (
  validated: ValidatedReserveInput,
  cohortId: string,
  options: {
    requireFreshStepUp: boolean
    extraWhere?: SQL
  }
): SQL => {
  const { auth, parsedBuild, attemptId, challenge, now } = validated
  return sql`EXISTS (
    SELECT 1
    FROM accounts AS acct
    INNER JOIN account_sessions AS sess
      ON sess.account_id = acct.id
    INNER JOIN continuity_assignments AS assign
      ON assign.account_id = acct.id
    INNER JOIN continuity_attempts AS att
      ON att.assignment_id = assign.id
    WHERE acct.id = ${auth.accountId}
      AND acct.status = 'active'
      AND acct.key_epoch = ${auth.keyEpoch}
      AND sess.id = ${auth.sessionId}
      AND sess.platform = ${auth.platform}
      AND sess.revoked_at IS NULL
      AND sess.expires_at > ${now}
      AND sess.proof_version = 1
      AND sess.key_epoch = acct.key_epoch
      AND ${sessionMayAct(auth.accountId, auth.sessionId, now)}
      AND ${stepUpGuardSql(auth.platform, now, options.requireFreshStepUp)}
      AND NOT EXISTS (
        SELECT 1 FROM account_proofs AS proof
        WHERE proof.account_id = acct.id
      )
      AND assign.migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND assign.cohort_id = ${cohortId}
      AND assign.current_attempt_id = ${attemptId}
      AND assign.outcome = 'in_progress'
      AND att.id = assign.current_attempt_id
      AND att.account_id = acct.id
      AND att.cohort_id = assign.cohort_id
      AND att.migration_version = assign.migration_version
      AND att.is_recovery = 0
      AND att.status IN ('started', 'verifying')
      AND att.deadline_at > ${now}
      AND att.target_key_epoch = acct.key_epoch
      AND att.platform = sess.platform
      AND att.challenge = ${challenge}
      AND ${activeRolloutGuardSql(cohortId, parsedBuild.sortKey)}
      AND EXISTS (
        SELECT 1 FROM continuity_rollout_state AS rollout
        WHERE rollout.id = ${CONTINUITY_ROLLOUT_STATE_ID}
          AND (
            rollout.min_app_build_sort_key IS NULL
            OR att.app_build_sort_key >= rollout.min_app_build_sort_key
          )
      )
      ${options.extraWhere ? sql`AND (${options.extraWhere})` : sql``}
  )`
}

type SharedCallerRolloutDenyCode =
  | 'unauthorized'
  | 'account_suspended'
  | 'key_changed'
  | 'already_committed'
  | 'step_up_required'
  | 'rollout_disabled'
  | 'rollout_paused'
  | 'population_not_frozen'
  | 'rollout_inactive'
  | 'not_assigned'
  | 'cohort_not_active'
  | 'already_verified'
  | 'pre_existing_issue'
  | 'build_below_minimum'

interface DiagnosedRolloutContext {
  rollout: {
    minAppBuildSortKey: string | null
  }
  assignment: {
    id: number
    cohortId: string
    outcome: string
    currentAttemptId: string | null
  }
}

/**
 * Shared read-only refusal classifier ordering account/session/proof/epoch/
 * status/step-up checks ahead of rollout and assignment details so ended,
 * revoked, or unstepped callers cannot probe rollout or cohort state.
 */
const diagnoseCallerAndRollout = async (
  d1: D1Database,
  params: {
    auth: ValidatedAuth
    parsedBuild: ParsedAppBuild
    now: number
    requireFreshStepUpWhenGuardAbsent: boolean
    alwaysRequireFreshStepUp: boolean
  }
): Promise<
  | { code: SharedCallerRolloutDenyCode }
  | { code: null; context: DiagnosedRolloutContext }
> => {
  const { auth, parsedBuild, now } = params
  const acctDb = accountsDb(d1)
  const contDb = continuityDb(d1)

  const [account, liveSession, sessionRow, guardRow, rollout, assignment] =
    await Promise.all([
      acctDb
        .select({
          status: accounts.status,
          keyEpoch: accounts.keyEpoch,
        })
        .from(accounts)
        .where(eq(accounts.id, auth.accountId))
        .get(),
      liveSessionPolicy(acctDb, auth.accountId, auth.sessionId, now),
      acctDb
        .select({
          platform: accountSessions.platform,
          stepUpAt: accountSessions.stepUpAt,
        })
        .from(accountSessions)
        .where(
          and(
            eq(accountSessions.id, auth.sessionId),
            eq(accountSessions.accountId, auth.accountId),
            isNull(accountSessions.revokedAt),
            gt(accountSessions.expiresAt, new Date(now))
          )
        )
        .get(),
      params.requireFreshStepUpWhenGuardAbsent
        ? acctDb
            .select({ accountId: accountProofGuards.accountId })
            .from(accountProofGuards)
            .where(eq(accountProofGuards.accountId, auth.accountId))
            .get()
        : Promise.resolve(undefined),
      contDb
        .select({
          status: continuityRolloutState.status,
          activeCohortId: continuityRolloutState.activeCohortId,
          populationFrozenAt: continuityRolloutState.populationFrozenAt,
          eligibleWithDataPopulation:
            continuityRolloutState.eligibleWithDataPopulation,
          minAppBuildSortKey: continuityRolloutState.minAppBuildSortKey,
        })
        .from(continuityRolloutState)
        .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
        .get(),
      contDb
        .select({
          id: continuityAssignments.id,
          cohortId: continuityAssignments.cohortId,
          cohortStatus: continuityCohorts.status,
          cohortFrozenAt: continuityCohorts.frozenAt,
          outcome: continuityAssignments.outcome,
          currentAttemptId: continuityAssignments.currentAttemptId,
        })
        .from(continuityAssignments)
        .innerJoin(
          continuityCohorts,
          eq(continuityCohorts.cohortId, continuityAssignments.cohortId)
        )
        .where(
          and(
            eq(continuityAssignments.accountId, auth.accountId),
            eq(
              continuityAssignments.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            )
          )
        )
        .get(),
    ])

  if (!account) return { code: 'unauthorized' }
  if (!liveSession || !sessionRow || sessionRow.platform !== auth.platform) {
    return { code: 'unauthorized' }
  }

  const tokenProofVersion: 1 | 2 = auth.proofVersion === 2 ? 2 : 1
  const proofRefusal = liveSessionProofRefusal(liveSession, tokenProofVersion)
  if (proofRefusal === 'unauthorized') return { code: 'unauthorized' }
  if (proofRefusal === 'upgrade_required' || liveSession.minimumVersion != null) {
    return { code: 'already_committed' }
  }
  if (tokenProofVersion !== 1 || liveSession.proofVersion !== 1) {
    return { code: 'unauthorized' }
  }
  if (
    auth.keyEpoch !== liveSession.keyEpoch ||
    auth.keyEpoch !== account.keyEpoch
  ) {
    return { code: 'key_changed' }
  }

  if (account.status !== 'active') return { code: 'account_suspended' }

  const needsStepUp =
    params.alwaysRequireFreshStepUp ||
    (params.requireFreshStepUpWhenGuardAbsent && !guardRow)
  if (
    needsStepUp &&
    !hasFreshWebStepUp(
      auth.platform,
      sessionRow.stepUpAt?.getTime() ?? null,
      now
    )
  ) {
    return { code: 'step_up_required' }
  }

  if (!rollout || rollout.status === 'disabled') {
    return { code: 'rollout_disabled' }
  }
  if (rollout.status === 'paused') return { code: 'rollout_paused' }
  if (
    rollout.populationFrozenAt == null ||
    (rollout.eligibleWithDataPopulation ?? 0) <= 0
  ) {
    return { code: 'population_not_frozen' }
  }
  if (rollout.status !== 'active' || !rollout.activeCohortId) {
    return { code: 'rollout_inactive' }
  }
  if (!assignment) return { code: 'not_assigned' }
  if (
    assignment.cohortStatus !== 'active' ||
    assignment.cohortFrozenAt == null ||
    assignment.cohortId !== rollout.activeCohortId
  ) {
    return { code: 'cohort_not_active' }
  }
  if (assignment.outcome === 'verified') return { code: 'already_verified' }
  if (assignment.outcome === 'pre_existing_issue') {
    return { code: 'pre_existing_issue' }
  }
  if (
    rollout.minAppBuildSortKey &&
    parsedBuild.sortKey < rollout.minAppBuildSortKey
  ) {
    return { code: 'build_below_minimum' }
  }

  return {
    code: null,
    context: {
      rollout: { minAppBuildSortKey: rollout.minAppBuildSortKey },
      assignment: {
        id: assignment.id,
        cohortId: assignment.cohortId,
        outcome: assignment.outcome,
        currentAttemptId: assignment.currentAttemptId,
      },
    },
  }
}

const diagnoseStageRefusal = async (
  d1: D1Database,
  validated: ValidatedStageInput
): Promise<StageAccountEnrollmentDenyCode> => {
  const { auth, idempotencyKey, deviceMode, parsedBuild, now } = validated
  const prefix = await diagnoseCallerAndRollout(d1, {
    auth,
    parsedBuild,
    now,
    requireFreshStepUpWhenGuardAbsent: false,
    alwaysRequireFreshStepUp: true,
  })
  if (prefix.code !== null) return prefix.code

  const { rollout, assignment } = prefix.context
  const contDb = continuityDb(d1)
  const [attempt, liveAttempt] = await Promise.all([
    contDb
      .select({
        id: continuityAttempts.id,
        cohortId: continuityAttempts.cohortId,
        isRecovery: continuityAttempts.isRecovery,
        deviceMode: continuityAttempts.deviceMode,
        status: continuityAttempts.status,
        deadlineAt: continuityAttempts.deadlineAt,
        targetKeyEpoch: continuityAttempts.targetKeyEpoch,
        platform: continuityAttempts.platform,
        appBuild: continuityAttempts.appBuild,
        appBuildSortKey: continuityAttempts.appBuildSortKey,
      })
      .from(continuityAttempts)
      .where(
        and(
          eq(continuityAttempts.accountId, auth.accountId),
          eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION),
          eq(continuityAttempts.idempotencyKey, idempotencyKey)
        )
      )
      .get(),
    contDb
      .select({ id: continuityAttempts.id })
      .from(continuityAttempts)
      .where(
        and(
          eq(continuityAttempts.assignmentId, assignment.id),
          inArray(continuityAttempts.status, ['started', 'verifying']),
          sql`${continuityAttempts.deadlineAt} > ${now}`
        )
      )
      .get(),
  ])

  if (attempt) {
    if (attempt.isRecovery) return 'recovery_attempt_not_allowed'
    if (
      attempt.cohortId !== assignment.cohortId ||
      assignment.currentAttemptId !== attempt.id
    ) {
      return 'stale_attempt'
    }
    if (attempt.status === 'timed_out') return 'attempt_timed_out'
    if (attempt.status !== 'started' && attempt.status !== 'verifying') {
      return 'attempt_terminal'
    }
    if (attempt.deadlineAt.getTime() <= now) return 'attempt_timed_out'
    if (attempt.platform !== auth.platform) return 'platform_mismatch'
    if (attempt.targetKeyEpoch !== auth.keyEpoch) return 'epoch_mismatch'
    if (
      rollout.minAppBuildSortKey &&
      attempt.appBuildSortKey < rollout.minAppBuildSortKey
    ) {
      return 'build_below_minimum'
    }
    if (attempt.appBuild !== parsedBuild.raw) return 'build_mismatch'
    if (attempt.deviceMode !== deviceMode) return 'invalid_input'
    return 'enrollment_ineligible'
  }

  if (liveAttempt) return 'attempt_in_progress'
  return 'enrollment_ineligible'
}

const diagnoseReservationRefusal = async (
  d1: D1Database,
  validated: ValidatedReserveInput
): Promise<AccountReservationDenyCode> => {
  const { auth, parsedBuild, attemptId, challenge, now } = validated
  const prefix = await diagnoseCallerAndRollout(d1, {
    auth,
    parsedBuild,
    now,
    requireFreshStepUpWhenGuardAbsent: true,
    alwaysRequireFreshStepUp: false,
  })
  if (prefix.code !== null) return prefix.code

  const { rollout, assignment } = prefix.context
  const contDb = continuityDb(d1)
  const attempt = await contDb
    .select({
      id: continuityAttempts.id,
      cohortId: continuityAttempts.cohortId,
      isRecovery: continuityAttempts.isRecovery,
      status: continuityAttempts.status,
      deadlineAt: continuityAttempts.deadlineAt,
      targetKeyEpoch: continuityAttempts.targetKeyEpoch,
      platform: continuityAttempts.platform,
      appBuildSortKey: continuityAttempts.appBuildSortKey,
      challenge: continuityAttempts.challenge,
    })
    .from(continuityAttempts)
    .where(
      and(
        eq(continuityAttempts.id, attemptId),
        eq(continuityAttempts.accountId, auth.accountId),
        eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
    )
    .get()

  if (!attempt) return 'attempt_not_found'
  if (attempt.isRecovery) return 'recovery_attempt_not_allowed'
  if (
    attempt.cohortId !== assignment.cohortId ||
    assignment.currentAttemptId !== attempt.id
  ) {
    return 'stale_attempt'
  }
  if (attempt.status === 'timed_out') return 'attempt_timed_out'
  if (attempt.status !== 'started' && attempt.status !== 'verifying') {
    return 'attempt_terminal'
  }
  if (attempt.deadlineAt.getTime() <= now) return 'attempt_timed_out'
  if (assignment.outcome !== 'in_progress') return 'reservation_ineligible'
  if (attempt.platform !== auth.platform) return 'platform_mismatch'
  if (attempt.targetKeyEpoch !== auth.keyEpoch) return 'epoch_mismatch'
  if (
    rollout.minAppBuildSortKey &&
    attempt.appBuildSortKey < rollout.minAppBuildSortKey
  ) {
    return 'build_below_minimum'
  }
  if (!timingSafeEqual(challenge, attempt.challenge)) return 'invalid_challenge'

  return 'reservation_ineligible'
}

/**
 * Atomically stages a migration v2 enrollment attempt for a trusted live v1
 * `AccountAuth` using the fixed 1921s enrollment window (1021s token drain +
 * 900s verification budget).
 *
 * Delegates attempt creation and deduplication to `stageMigrationStart` with a
 * narrow internal SQL eligibility predicate so all session, account, epoch,
 * platform, proof, web step-up, rollout, cohort, build, and current-attempt
 * checks run atomically inside the D1 batch transaction on both first staging
 * and deduplicated retries before returning any challenge or probe token.
 */
export const stageAccountEnrollmentAttempt = async (
  env: AccountReservationEnv,
  input: StageAccountEnrollmentAttemptInput
): Promise<StageAccountEnrollmentAttemptResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const validated = validateStageInput(input)
  if (!validated) return { ok: false, code: 'invalid_input' }

  const d1 = env.ACCOUNTS_DB

  try {
    if (validated.auth.proofVersion === undefined) {
      const staged = await stageMigrationStart(
        env,
        {
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          accountId: validated.auth.accountId,
          idempotencyKey: validated.idempotencyKey,
          deviceMode: validated.deviceMode,
          targetKeyEpoch: validated.auth.keyEpoch,
          platform: validated.auth.platform,
          appBuild: validated.parsedBuild.raw,
          attemptTimeoutMs: ACCOUNT_ENROLLMENT_ATTEMPT_TIMEOUT_MS,
          now: validated.now,
        },
        {
          additionalEligibilitySql: enrollmentStageEligibilitySql(
            validated.auth,
            validated.now
          ),
        }
      )
      if (staged.ok) return staged
      if (staged.code === 'guard_error' || staged.code === 'db_unavailable') {
        return { ok: false, code: staged.code }
      }
    }

    const code = await diagnoseStageRefusal(d1, validated)
    return { ok: false, code }
  } catch (error) {
    captureFailure(error, 'pq/stageAccountEnrollmentAttempt')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Atomically reserves an eligible v1 account in `account_proof_guards` (or
 * checks an existing immutable reservation without restarting its drain clock)
 * and reports DB-clock drain status and retry delay.
 *
 * Requires fresh web step-up (5-minute policy, exempting `STEP_UP_EXEMPT`) at
 * first guard creation, avoids requiring fresh web step-up on readiness polls
 * once the guard row exists, and rejects recovery-only attempts
 * (`att.is_recovery = 1`) on both first insertion and retries.
 */
export const reserveAccountProofGuard = async (
  env: AccountReservationEnv,
  input: ReserveAccountProofGuardInput
): Promise<ReserveAccountProofGuardResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const validated = validateReserveInput(input)
  if (!validated) return { ok: false, code: 'invalid_input' }

  const d1 = env.ACCOUNTS_DB
  const acctDb = accountsDb(d1)
  const contDb = continuityDb(d1)

  try {
    // Read-only lookup of the attempt's cohort and challenge so we can verify
    // the challenge in constant time and bind `cohortId` into
    // `activeRolloutGuardSql`. No write happens outside the guarded transaction.
    const attemptTarget = await contDb
      .select({
        cohortId: continuityAttempts.cohortId,
        challenge: continuityAttempts.challenge,
      })
      .from(continuityAttempts)
      .where(
        and(
          eq(continuityAttempts.id, validated.attemptId),
          eq(continuityAttempts.accountId, validated.auth.accountId),
          eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION)
        )
      )
      .get()

    const challengeMatches = timingSafeEqual(
      validated.challenge,
      attemptTarget?.challenge ?? ''
    )

    if (
      attemptTarget &&
      challengeMatches &&
      validated.auth.proofVersion === undefined
    ) {
      const insertEligible = reservationEligibleSql(
        validated,
        attemptTarget.cohortId,
        { requireFreshStepUp: true }
      )
      const readEligible = reservationEligibleSql(
        validated,
        attemptTarget.cohortId,
        { requireFreshStepUp: false }
      )
      const [insertResult, guardRows] = await acctDb.batch([
        // Columns in schema order: account_id, reserved_at.
        // Never use INSERT OR REPLACE: retries keep the original reserved_at.
        // First guard creation enforces fresh web step-up (or exempt phone/dev).
        acctDb.insert(accountProofGuards).select(
          sql`SELECT ${validated.auth.accountId}, unixepoch()
            WHERE ${insertEligible}
            ON CONFLICT (account_id) DO NOTHING`
        ),
        // Re-check the full live-session, rollout, build, and non-recovery
        // attempt predicate inside the same transaction without requiring fresh
        // web step-up on readiness polls after the guard row already exists.
        acctDb
          .select({
            reservedAt: accountProofGuards.reservedAt,
            dbNowSeconds: sql<number>`unixepoch()`.as('db_now_seconds'),
          })
          .from(accountProofGuards)
          .where(
            and(
              eq(accountProofGuards.accountId, validated.auth.accountId),
              readEligible
            )
          ),
      ])

      const guard = guardRows[0]
      if (guard) {
        const { reservedAt, dbNowSeconds } = guard
        if (
          !Number.isSafeInteger(reservedAt) ||
          !Number.isSafeInteger(dbNowSeconds)
        ) {
          return { ok: false, code: 'guard_error' }
        }
        // Strict inequality matching migration 0012 (`reserved_at + 1020 < unixepoch()`).
        const ready =
          reservedAt + ACCOUNT_PROOF_DRAIN_SECONDS < dbNowSeconds
        const readyAt = reservedAt + ACCOUNT_PROOF_DRAIN_SECONDS + 1
        const retryAfterSeconds = ready
          ? 0
          : Math.max(1, readyAt - dbNowSeconds)
        return {
          ok: true,
          status: ready ? 'ready' : 'draining',
          created: changes(insertResult) === 1,
          reservedAt,
          readyAt,
          retryAfterSeconds,
          dbNowSeconds,
          drainSeconds: ACCOUNT_PROOF_DRAIN_SECONDS,
        }
      }
    }

    const code = await diagnoseReservationRefusal(d1, validated)
    return { ok: false, code }
  } catch (error) {
    captureFailure(error, 'pq/reserveAccountProofGuard')
    return { ok: false, code: 'guard_error' }
  }
}
