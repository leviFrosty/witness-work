import { and, eq, isNull, gt, sql } from 'drizzle-orm'
import { sessionMayAct } from '../accounts/activity'
import type { AccountAuth } from '../accounts/auth'
import { isAccountId } from '../accounts/contracts'
import { liveSessionProofRefusal } from '../accounts/proofPolicy'
import {
  SESSION_PLATFORMS,
  accountProofGuards,
  accountSessions,
  accounts,
  type SessionPlatform,
} from '../accounts/schema'
import { liveSessionPolicy } from '../accounts/sessionStore'
import { accountsDb, changes } from '../accounts/store'
import { ACCESS_TOKEN_SECONDS, IAT_SKEW_SECONDS } from '../accounts/tokens'
import { isPlainObject } from '../buddies/contracts'
import {
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  isAttemptId,
  isChallengeToken,
  isKeyEpoch,
  isValidAccountId,
  parseAppBuild,
  type ParsedAppBuild,
  type StageMigrationStartInput,
} from '../continuity/contracts'
import { activeRolloutGuardSql, continuityDb, stageMigrationStart } from '../continuity/guard'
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
 * Dormant internal D1 account reservation primitive for post-quantum (v2)
 * enrollment staging.
 *
 * Preconditions owned by the future verified enrollment coordinator (NOT
 * implemented here):
 * - Fresh step-up authorization where required for the caller's session.
 * - Verified dual ownership proofs binding the existing v1 account key and the
 *   candidate v2 ML-DSA-65 proof key to the same account, epoch, and challenge.
 *
 * Security invariants enforced here:
 * - Fail closed by default (disabled/missing rollout, unassigned account,
 *   unfrozen/inactive cohort, paused rollout, build below floor, ended/revoked/
 *   rekeyed session, committed proof, or stale/expired/wrong attempt write
 *   nothing).
 * - Enforces all eligibility predicates atomically inside a single D1 batch
 *   transaction for both first insertion (`INSERT ... SELECT ... ON CONFLICT DO
 *   NOTHING`) and duplicate retries (guarded `SELECT` in the same transaction).
 * - Reuses migration 0012's immutable `account_proof_guards` table and DB clock
 *   (`unixepoch()`); never restarts `reserved_at` on retry (`NO INSERT OR
 *   REPLACE`), and reports readiness strictly at `reserved_at + 1020 < unixepoch()`
 *   (draining with `retryAfterSeconds: 1` at 1020s, ready at 1021s).
 * - Reservation alone never writes `account_proofs`, never raises
 *   `minimum_version`, and never commits or authorizes a v2 credential.
 *
 * Privacy: never logs account ids, session ids, attempt ids, or challenges.
 */

/**
 * 900s access token lifetime plus two 60s `iat` clock-skew allowances, matching
 * migration `0012_account-proof-guard.sql` (`reserved_at + 1020 < unixepoch()`).
 */
export const ACCOUNT_PROOF_DRAIN_SECONDS =
  ACCESS_TOKEN_SECONDS + 2 * IAT_SKEW_SECONDS

export type AccountReservationEnv = Pick<Environment, 'ACCOUNTS_DB'>

/**
 * The ordinary 15-minute attempt would expire during the initial token drain.
 * Allow the normal verification budget in addition to the strict drain. This
 * never extends the deadline of an existing attempt, bearer or step-up proof.
 */
export const stageAccountEnrollmentAttempt = (
  env: AccountReservationEnv,
  input: Omit<StageMigrationStartInput, 'attemptTimeoutMs'> &
    Required<Pick<StageMigrationStartInput, 'platform' | 'appBuild'>>
) =>
  stageMigrationStart(env, {
    ...input,
    attemptTimeoutMs:
      (ACCOUNT_PROOF_DRAIN_SECONDS + 1) * 1_000 +
      CONTINUITY_DEFAULTS.attemptTimeoutMs,
  })

export interface ReserveAccountProofGuardInput {
  /**
   * Verified v1 caller identity from `AccountAuth`. Must carry a live v1
   * session id, platform, and `keyEpoch` (live tickets without `keyEpoch` and
   * v2 sessions are refused).
   */
  auth: AccountAuth
  /** Authenticated, server-trusted app build (`major.minor.patch[+build]`). */
  appBuild: string
  /** Current running migration v2 continuity attempt id. */
  attemptId: string
  /** Server-issued challenge nonce bound to `attemptId`. */
  challenge: string
  /**
   * Optional epoch-ms clock for session expiry and attempt deadline checks
   * (defaults to `Date.now()`). Reservation timestamps and drain readiness
   * always come from D1's `unixepoch()` clock.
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

interface ValidatedInput {
  auth: AccountAuth & { keyEpoch: number }
  parsedBuild: ParsedAppBuild
  attemptId: string
  challenge: string
  now: number
}

const validateInput = (
  input: ReserveAccountProofGuardInput
): ValidatedInput | null => {
  if (!isPlainObject(input) || !isPlainObject(input.auth)) return null
  const auth = input.auth as AccountAuth
  if (
    !isValidAccountId(auth.accountId) ||
    !isAccountId(auth.sessionId) ||
    !isSessionPlatform(auth.platform) ||
    !Number.isSafeInteger(auth.keyEpoch) ||
    !isKeyEpoch(auth.keyEpoch)
  ) {
    return null
  }
  if (auth.proofVersion !== undefined && auth.proofVersion !== 2) return null
  if (auth.proofGuard !== undefined && auth.proofGuard !== true) return null
  if (!isAttemptId(input.attemptId) || !isChallengeToken(input.challenge)) {
    return null
  }
  const parsedBuild = parseAppBuild(input.appBuild)
  if (!parsedBuild) return null
  if (
    input.now !== undefined &&
    (typeof input.now !== 'number' ||
      !Number.isSafeInteger(input.now) ||
      input.now <= 0)
  ) {
    return null
  }
  return {
    auth: { ...auth, keyEpoch: auth.keyEpoch },
    parsedBuild,
    attemptId: input.attemptId,
    challenge: input.challenge,
    now: input.now ?? Date.now(),
  }
}

/**
 * Authoritative SQLite eligibility predicate evaluated inside the atomic D1
 * batch transaction for both the guarded `INSERT ... ON CONFLICT DO NOTHING`
 * and the guarded duplicate-retry `SELECT`.
 */
const reservationEligibleSql = (
  validated: ValidatedInput,
  cohortId: string
) => {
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
      AND sess.key_epoch = ${auth.keyEpoch}
      AND ${sessionMayAct(auth.accountId, auth.sessionId, now)}
      AND NOT EXISTS (
        SELECT 1 FROM account_proofs AS proof
        WHERE proof.account_id = acct.id
      )
      AND assign.migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND assign.cohort_id = ${cohortId}
      AND assign.current_attempt_id = ${attemptId}
      AND assign.outcome = 'in_progress'
      AND att.id = ${attemptId}
      AND att.account_id = acct.id
      AND att.cohort_id = ${cohortId}
      AND att.migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND att.status IN ('started', 'verifying')
      AND att.deadline_at > ${now}
      AND att.target_key_epoch = ${auth.keyEpoch}
      AND att.platform = ${auth.platform}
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
  )`
}

/**
 * Read-only refusal classifier executed only when the atomic reservation
 * transaction did not authorize. Orders account/session authentication ahead
 * of rollout and attempt details so ended/revoked callers cannot probe state.
 */
const diagnoseRefusal = async (
  d1: D1Database,
  validated: ValidatedInput
): Promise<AccountReservationDenyCode> => {
  const { auth, parsedBuild, attemptId, challenge, now } = validated
  const acctDb = accountsDb(d1)
  const contDb = continuityDb(d1)

  const [account, liveSession, sessionRow, rollout, assignment, attempt] =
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
        .select({ platform: accountSessions.platform })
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
      contDb
        .select({
          id: continuityAttempts.id,
          cohortId: continuityAttempts.cohortId,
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
            eq(
              continuityAttempts.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            )
          )
        )
        .get(),
    ])

  if (!account) return 'unauthorized'
  if (!liveSession || !sessionRow || sessionRow.platform !== auth.platform) {
    return 'unauthorized'
  }

  const tokenProofVersion: 1 | 2 = auth.proofVersion === 2 ? 2 : 1
  const proofRefusal = liveSessionProofRefusal(liveSession, tokenProofVersion)
  if (proofRefusal === 'unauthorized') return 'unauthorized'
  if (proofRefusal === 'upgrade_required' || liveSession.minimumVersion != null) {
    return 'already_committed'
  }
  if (tokenProofVersion !== 1 || liveSession.proofVersion !== 1) {
    return 'unauthorized'
  }
  if (
    auth.keyEpoch !== liveSession.keyEpoch ||
    auth.keyEpoch !== account.keyEpoch
  ) {
    return 'key_changed'
  }

  if (account.status !== 'active') return 'account_suspended'
  if (!rollout || rollout.status === 'disabled') return 'rollout_disabled'
  if (rollout.status === 'paused') return 'rollout_paused'
  if (
    rollout.populationFrozenAt == null ||
    (rollout.eligibleWithDataPopulation ?? 0) <= 0
  ) {
    return 'population_not_frozen'
  }
  if (rollout.status !== 'active' || !rollout.activeCohortId) {
    return 'rollout_inactive'
  }
  if (!assignment) return 'not_assigned'
  if (
    assignment.cohortStatus !== 'active' ||
    assignment.cohortFrozenAt == null ||
    assignment.cohortId !== rollout.activeCohortId
  ) {
    return 'cohort_not_active'
  }
  if (assignment.outcome === 'verified') return 'already_verified'
  if (assignment.outcome === 'pre_existing_issue') return 'pre_existing_issue'
  if (
    rollout.minAppBuildSortKey &&
    parsedBuild.sortKey < rollout.minAppBuildSortKey
  ) {
    return 'build_below_minimum'
  }

  if (!attempt) return 'attempt_not_found'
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
 * Atomically reserves an eligible v1 account in `account_proof_guards` (or
 * checks an existing immutable reservation without restarting its drain clock)
 * and reports DB-clock drain status and retry delay.
 */
export const reserveAccountProofGuard = async (
  env: AccountReservationEnv,
  input: ReserveAccountProofGuardInput
): Promise<ReserveAccountProofGuardResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const validated = validateInput(input)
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
      const eligible = reservationEligibleSql(validated, attemptTarget.cohortId)
      const [insertResult, guardRows] = await acctDb.batch([
        // Columns in schema order: account_id, reserved_at.
        // Never use INSERT OR REPLACE: retries keep the original reserved_at.
        acctDb.insert(accountProofGuards).select(
          sql`SELECT ${validated.auth.accountId}, unixepoch()
            WHERE ${eligible}
            ON CONFLICT (account_id) DO NOTHING`
        ),
        // Re-check the full eligibility predicate inside the same transaction
        // so duplicate retries also fail closed if rollout paused, session
        // ended, account rekeyed, proof committed, or attempt went stale.
        acctDb
          .select({
            reservedAt: accountProofGuards.reservedAt,
            dbNowSeconds: sql<number>`unixepoch()`.as('db_now_seconds'),
          })
          .from(accountProofGuards)
          .where(
            and(
              eq(accountProofGuards.accountId, validated.auth.accountId),
              eligible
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

    const code = await diagnoseRefusal(d1, validated)
    return { ok: false, code }
  } catch (error) {
    captureFailure(error, 'pq/reserveAccountProofGuard')
    return { ok: false, code: 'guard_error' }
  }
}
