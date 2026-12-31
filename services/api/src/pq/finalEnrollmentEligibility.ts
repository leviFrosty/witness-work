import { decodeStrictBase64Url } from '@shared/pq/proofs'
import { sql, type SQL } from 'drizzle-orm'
import type { AccountAuth } from '../accounts/auth'
import { isPlainObject } from '../buddies/contracts'
import {
  CONTINUITY_ROLLOUT_STATE_ID,
  isCohortId,
  isKeyEpoch,
  isValidAccountId,
} from '../continuity/contracts'
import {
  ACCOUNT_PROOF_DRAIN_SECONDS,
  reservationEligibleSql,
  validateReserveInput,
  type ValidatedReserveInput,
} from './accountReservation'
import {
  FINAL_ENROLLMENT_ALLOWED_PLATFORMS,
  freshFinalEnrollmentAuthSql,
  type FinalEnrollmentPlatform,
} from './enrollmentFreshness'

/**
 * Dormant reusable SQL eligibility predicate for eventual atomic guarded D1
 * writes on post-quantum (v2) final enrollment.
 *
 * Composes `#1665` validation and `reservationEligibleSql` together with
 * `#1672` `freshFinalEnrollmentAuthSql` plus final-enrollment-specific D1
 * bindings:
 * - Exact binding to a trusted live v1 `AccountAuth` and target `accountId`
 * - Exact current Ed25519 `accounts.account_pub` (non-retired) and `key_epoch`
 * - Exact current non-recovery migration v2 `attemptId` and `challenge`
 * - Designated frozen, active rollout `cohortId`
 * - Trusted non-dev caller `platform` (`ios`, `android`, or `web`) and
 *   `appBuild` matching the staged attempt and durable build floors
 * - Active rollout state with frozen population/cohort scope, no pause
 *   metadata, no unacknowledged or unremediated incidents, active current
 *   assignment/attempt with no terminal/expired/conflicting active attempts
 * - Active, uncommitted v1 account (`NOT EXISTS account_proofs`)
 * - Immutable `account_proof_guards` drain using strict D1 `unixepoch()`
 *   (`reserved_at + 1020 < unixepoch()`)
 *
 * Non-goals and caller obligations (NOT proved by this predicate):
 * 1. Does NOT prove cryptographic ownership of the v1 Ed25519 account key or
 *    the candidate v2 ML-DSA-65 proof key.
 * 2. Does NOT prove clean-device recovery or post-commit continuity
 *    verification.
 * 3. Returns a composable SQL predicate only — never an authorization boolean,
 *    ticket, or token, and never writes `account_proofs` or registers a route.
 * 4. The future final-enrollment coordinator MUST independently verify dual
 *    ownership proofs and any required clean-device recovery evidence, and
 *    compose them with `finalEnrollmentEligibleSql(...)` inside one atomic
 *    guarded D1 write.
 *
 * Privacy: never logs account ids, session ids, attempt ids, challenges, or
 * public keys.
 */

export interface FinalEnrollmentEligibilityInput {
  /**
   * Trusted live v1 caller identity from `AccountAuth` (produced by server-side
   * token verification, never client claims). Must carry a valid `accountId`,
   * `sessionId`, supported non-dev `platform` (`ios`, `android`, or `web`),
   * numeric `keyEpoch`, and v1 proof version (`proofVersion` absent).
   */
  auth: AccountAuth
  /** Exact target account id for the guarded D1 write; must equal `auth.accountId`. */
  accountId: string
  /**
   * Exact current Ed25519 account public key (canonical 32-byte b64u) bound to
   * `accounts.account_pub`.
   */
  accountPub: string
  /** Exact current account key epoch; must equal `auth.keyEpoch`. */
  keyEpoch: number
  /** Designated frozen, active rollout cohort id for this enrollment. */
  cohortId: string
  /** Exact current non-recovery migration v2 attempt id. */
  attemptId: string
  /** Exact server-issued challenge nonce bound to `attemptId`. */
  challenge: string
  /**
   * Optional trusted caller platform assertion; when supplied, must be a
   * supported non-dev `FinalEnrollmentPlatform` equal to `auth.platform`.
   */
  platform?: FinalEnrollmentPlatform
  /**
   * Trusted caller app build (`major.minor.patch[+build]`). Must meet durable
   * rollout build floors and match the staged attempt's `app_build`.
   */
  appBuild: string
  /**
   * Authoritative server wall-clock time in epoch milliseconds (defaults to
   * `Date.now()`). Drain readiness always uses D1's `unixepoch()` clock.
   */
  now?: number
}

interface ValidatedFinalEnrollmentInput {
  reserve: ValidatedReserveInput
  accountId: string
  accountPub: string
  keyEpoch: number
  cohortId: string
}

const FAIL_CLOSED_SQL = sql`0`

const CANONICAL_BUILD_SORT_KEY_GLOB =
  '[0-9][0-9][0-9][0-9][0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9]+[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'

/**
 * Verifies in SQLite that `(rawCol, sortKeyCol)` is a NUL-free canonical
 * `parseAppBuild` pair: 30-char fixed sort key matching `MMMMMM.mmmmmm.pppppp+bbbbbbbbb`
 * whose integer components reconstruct `rawCol` exactly (`M.m.p+b`, or `M.m.p`
 * when `b = 0`).
 */
const canonicalAppBuildPairSql = (rawCol: SQL, sortKeyCol: SQL): SQL => sql`(
  typeof(${rawCol}) = 'text'
  AND length(${rawCol}) > 0
  AND instr(${rawCol}, char(0)) = 0
  AND typeof(${sortKeyCol}) = 'text'
  AND length(${sortKeyCol}) = 30
  AND instr(${sortKeyCol}, char(0)) = 0
  AND ${sortKeyCol} GLOB '${sql.raw(CANONICAL_BUILD_SORT_KEY_GLOB)}'
  AND (
    ${rawCol} = printf('%d.%d.%d+%d', CAST(substr(${sortKeyCol}, 1, 6) AS INTEGER), CAST(substr(${sortKeyCol}, 8, 6) AS INTEGER), CAST(substr(${sortKeyCol}, 15, 6) AS INTEGER), CAST(substr(${sortKeyCol}, 22, 9) AS INTEGER))
    OR (
      substr(${sortKeyCol}, 22, 9) = '000000000'
      AND ${rawCol} = printf('%d.%d.%d', CAST(substr(${sortKeyCol}, 1, 6) AS INTEGER), CAST(substr(${sortKeyCol}, 8, 6) AS INTEGER), CAST(substr(${sortKeyCol}, 15, 6) AS INTEGER))
    )
  )
)`

const isAllowedFinalPlatform = (
  value: unknown
): value is FinalEnrollmentPlatform =>
  typeof value === 'string' &&
  (FINAL_ENROLLMENT_ALLOWED_PLATFORMS as readonly string[]).includes(value)

const validateFinalEnrollmentInput = (
  input: FinalEnrollmentEligibilityInput
): ValidatedFinalEnrollmentInput | null => {
  if (!isPlainObject(input)) return null
  const raw = input as unknown as Record<string, unknown>
  const accountId = raw.accountId
  const accountPub = raw.accountPub
  const keyEpoch = raw.keyEpoch
  const cohortId = raw.cohortId
  const platform = raw.platform
  const auth = raw.auth
  const appBuild = raw.appBuild
  const attemptId = raw.attemptId
  const challenge = raw.challenge
  const now = raw.now

  const reserve = validateReserveInput({
    auth: auth as AccountAuth,
    appBuild: appBuild as string,
    attemptId: attemptId as string,
    challenge: challenge as string,
    ...(now !== undefined ? { now: now as number } : {}),
  })
  if (!reserve) return null

  if (reserve.auth.proofVersion !== undefined) return null
  if (!isAllowedFinalPlatform(reserve.auth.platform)) return null
  if (platform !== undefined) {
    if (!isAllowedFinalPlatform(platform) || platform !== reserve.auth.platform) {
      return null
    }
  }
  if (!isValidAccountId(accountId) || accountId !== reserve.auth.accountId) {
    return null
  }
  if (
    typeof accountPub !== 'string' ||
    decodeStrictBase64Url(accountPub, 32) === null
  ) {
    return null
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    !isKeyEpoch(keyEpoch) ||
    keyEpoch !== reserve.auth.keyEpoch
  ) {
    return null
  }
  if (!isCohortId(cohortId)) return null

  return {
    reserve,
    accountId,
    accountPub,
    keyEpoch,
    cohortId,
  }
}

/**
 * Builds the single dormant composable D1 SQL eligibility predicate for an
 * eventual atomic guarded final-enrollment write (`INSERT ... SELECT ... WHERE`
 * or `UPDATE ... WHERE`).
 *
 * Fails closed (`sql\`0\``) on any malformed or mismatched input. Never proves
 * dual key ownership or clean-device recovery; callers must compose verified
 * dual ownership and recovery evidence alongside this predicate in the same
 * guarded D1 write.
 */
export const finalEnrollmentEligibleSql = (
  input: FinalEnrollmentEligibilityInput
): SQL => {
  const validated = validateFinalEnrollmentInput(input)
  if (!validated) return FAIL_CLOSED_SQL

  const { reserve, accountId, accountPub, keyEpoch, cohortId } = validated
  const { auth, parsedBuild, now } = reserve

  const extraWhere = sql`
    typeof(acct.account_pub) = 'text'
    AND acct.account_pub = ${accountPub}
    AND NOT EXISTS (
      SELECT 1 FROM retired_account_keys AS final_retired
      WHERE final_retired.account_pub = acct.account_pub
    )
    AND att.app_build = ${parsedBuild.raw}
    AND att.app_build_sort_key = ${parsedBuild.sortKey}
    AND att.completed_at IS NULL
    AND typeof(att.started_at) = 'integer'
    AND att.started_at > 0
    AND att.started_at <= ${now}
    AND typeof(att.deadline_at) = 'integer'
    AND att.started_at < att.deadline_at
    AND NOT EXISTS (
      SELECT 1 FROM continuity_attempts AS other_att
      WHERE (other_att.assignment_id = assign.id OR other_att.account_id = acct.id)
        AND other_att.migration_version = assign.migration_version
        AND other_att.id != att.id
        AND other_att.status IN ('started', 'verifying')
    )
    AND typeof(att.remediation_watermark) = 'integer'
    AND att.remediation_watermark >= 0
    AND att.remediation_watermark = COALESCE(
      (SELECT MAX(final_rem_max.id) FROM continuity_remediations AS final_rem_max),
      0
    )
    AND EXISTS (
      SELECT 1 FROM continuity_rollout_state AS final_rollout
      WHERE final_rollout.id = ${CONTINUITY_ROLLOUT_STATE_ID}
        AND typeof(final_rollout.population_frozen_at) = 'integer'
        AND final_rollout.population_frozen_at > 0
        AND typeof(final_rollout.eligible_with_data_population) = 'integer'
        AND final_rollout.eligible_with_data_population > 0
        AND final_rollout.pause_reason IS NULL
        AND final_rollout.paused_at IS NULL
        AND final_rollout.pause_incident_id IS NULL
        AND final_rollout.pause_first_incident_id IS NULL
        AND typeof(final_rollout.sticky_incident_total) = 'integer'
        AND final_rollout.sticky_incident_total >= 0
        AND final_rollout.sticky_incident_total = (
          SELECT COUNT(*) FROM continuity_incidents AS final_inc_cnt
          WHERE final_inc_cnt.migration_version = assign.migration_version
        )
        AND (
          (
            final_rollout.min_app_build IS NULL
            AND final_rollout.min_app_build_sort_key IS NULL
          )
          OR ${canonicalAppBuildPairSql(
            sql`final_rollout.min_app_build`,
            sql`final_rollout.min_app_build_sort_key`
          )}
        )
        AND NOT EXISTS (
          SELECT 1 FROM continuity_incidents AS final_inc
          WHERE final_inc.migration_version = assign.migration_version
            AND (
              final_inc.acknowledged_at IS NULL
              OR typeof(final_inc.acknowledged_at) != 'integer'
              OR final_inc.acknowledged_at <= 0
              OR NOT EXISTS (
                SELECT 1 FROM continuity_remediations AS final_rem
                WHERE final_rem.incident_id = final_inc.id
                  AND typeof(final_rem.remediated_at) = 'integer'
                  AND final_rem.remediated_at > 0
                  AND ${canonicalAppBuildPairSql(
                    sql`final_rem.fixed_app_build`,
                    sql`final_rem.fixed_app_build_sort_key`
                  )}
                  AND final_rollout.min_app_build_sort_key IS NOT NULL
                  AND final_rollout.min_app_build_sort_key >= final_rem.fixed_app_build_sort_key
              )
            )
        )
    )
    AND EXISTS (
      SELECT 1 FROM continuity_cohorts AS final_cohort
      WHERE final_cohort.cohort_id = assign.cohort_id
        AND typeof(final_cohort.frozen_at) = 'integer'
        AND final_cohort.frozen_at > 0
        AND typeof(final_cohort.frozen_member_count) = 'integer'
        AND final_cohort.frozen_member_count > 0
    )
    AND EXISTS (
      SELECT 1 FROM account_proof_guards AS final_guard
      WHERE final_guard.account_id = acct.id
        AND typeof(final_guard.reserved_at) = 'integer'
        AND final_guard.reserved_at > 0
        AND final_guard.reserved_at + ${ACCOUNT_PROOF_DRAIN_SECONDS} < unixepoch()
    )
  `

  return sql`(${reservationEligibleSql(reserve, cohortId, {
    requireFreshStepUp: false,
    extraWhere,
  })} AND ${freshFinalEnrollmentAuthSql({
    auth,
    accountId,
    keyEpoch,
    now,
  })})`
}
