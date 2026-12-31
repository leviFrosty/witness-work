import { sql, type SQL } from 'drizzle-orm'
import { sessionMayAct } from '../accounts/activity'
import type { AccountAuth } from '../accounts/auth'
import { ACCOUNT_LIMITS, isAccountId } from '../accounts/contracts'
import { isPlainObject } from '../buddies/contracts'

/**
 * Final enrollment requires a fresh v1 session after the token drain.
 * On phones only an attested session open or renewal establishes freshness.
 * The server cannot verify local biometric user presence.
 * On web, opening a session (`passkey` ticket, `signup`, `approval`, or
 * `recovery`) sets `step_up_at = created_at`. Because passkey tickets remain
 * redeemable for up to 2 minutes after assertion (and can predate a rekey or
 * push the assertion past 5 minutes), opening a web session never proves final
 * enrollment freshness. Instead, web requires evidence of an explicit,
 * session-bound passkey step-up strictly after open (`step_up_at > created_at`)
 * using a passkey that still belongs to this account, within 5 minutes and
 * strictly after any rekey (`key_changed_at < step_up_at`). Same-millisecond
 * ambiguity against open or rekey is refused. Session refresh never counts.
 *
 * The caller must separately bind both ownership proofs, the non-recovery
 * attempt, the active rollout and the completed database-clock drain in the
 * same mutation. This predicate is dormant until that coordinator exists.
 */

/** Reuses the existing 5-minute server freshness window (`300_000` ms). */
export const FINAL_ENROLLMENT_FRESHNESS_WINDOW_MS = ACCOUNT_LIMITS.stepUpMs

/** Phone platforms with server-verified attestation (`method = 'attestation'`). */
export const FINAL_ENROLLMENT_PHONE_PLATFORMS = ['ios', 'android'] as const

/**
 * Platforms accepted for final enrollment freshness. Intentionally excludes
 * `'dev'` (development bypass has no server-observed attestation or step-up).
 */
export const FINAL_ENROLLMENT_ALLOWED_PLATFORMS = [
  ...FINAL_ENROLLMENT_PHONE_PLATFORMS,
  'web',
] as const

export type FinalEnrollmentPlatform =
  (typeof FINAL_ENROLLMENT_ALLOWED_PLATFORMS)[number]

/** Server-authorized web session open methods from `session.ts` & `webSignup.ts`. */
export const FINAL_ENROLLMENT_WEB_METHODS = [
  'passkey',
  'approval',
  'recovery',
  'signup',
] as const

export interface FinalEnrollmentFreshnessInput {
  /**
   * Trusted v1 caller identity from `AccountAuth` (produced by server-side
   * token verification, never from client claims). Must carry a valid
   * `accountId`, `sessionId`, supported non-dev `platform` (`ios`, `android`,
   * or `web`), numeric `keyEpoch`, and v1 proof version (`proofVersion` absent).
   */
  auth: AccountAuth
  /**
   * Optional exact target account id the guarded mutation operates on. When
   * supplied, must be valid and strictly equal `auth.accountId`.
   */
  accountId?: string
  /**
   * Optional exact target key epoch the guarded mutation operates on. When
   * supplied, must be a non-negative safe integer equal to `auth.keyEpoch`.
   */
  keyEpoch?: number
  /**
   * Authoritative server wall-clock time in epoch milliseconds (defaults to
   * `Date.now()`). Must be a positive safe integer; malformed values fail
   * closed.
   */
  now?: number
}

interface ValidatedFreshnessInput {
  accountId: string
  sessionId: string
  platform: FinalEnrollmentPlatform
  keyEpoch: number
  now: number
}

const isAllowedPlatform = (value: unknown): value is FinalEnrollmentPlatform =>
  typeof value === 'string' &&
  (FINAL_ENROLLMENT_ALLOWED_PLATFORMS as readonly string[]).includes(value)

const isValidKeyEpoch = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isValidTimestampMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

const validateInput = (
  input: FinalEnrollmentFreshnessInput
): ValidatedFreshnessInput | null => {
  if (!isPlainObject(input) || !isPlainObject(input.auth)) return null

  const auth = input.auth as Record<string, unknown>
  if (
    !isAccountId(auth.accountId) ||
    !isAccountId(auth.sessionId) ||
    !isAllowedPlatform(auth.platform) ||
    !isValidKeyEpoch(auth.keyEpoch)
  ) {
    return null
  }
  // Only v1 sessions (`proofVersion` omitted on `AccountAuth`) may authorize
  // final v1 -> v2 enrollment commit; v2 sessions and malformed values fail closed.
  if (auth.proofVersion !== undefined) return null
  if (auth.proofGuard !== undefined && auth.proofGuard !== true) return null

  if (input.accountId !== undefined) {
    if (!isAccountId(input.accountId) || input.accountId !== auth.accountId) {
      return null
    }
  }
  if (input.keyEpoch !== undefined) {
    if (!isValidKeyEpoch(input.keyEpoch) || input.keyEpoch !== auth.keyEpoch) {
      return null
    }
  }

  const now = input.now === undefined ? Date.now() : input.now
  if (!isValidTimestampMs(now)) return null

  return {
    accountId: auth.accountId,
    sessionId: auth.sessionId,
    platform: auth.platform,
    keyEpoch: auth.keyEpoch,
    now,
  }
}

const FAIL_CLOSED_SQL = sql`0`

/**
 * Builds the single atomic D1 SQL authorization predicate proving that the
 * trusted v1 `AccountAuth` names an active, uncommitted account and a live v1
 * session (`sessionMayAct`) at the exact bound account, session, platform, and
 * key epoch, with server-observed authentication freshness within
 * `FINAL_ENROLLMENT_FRESHNESS_WINDOW_MS` (`ACCOUNT_LIMITS.stepUpMs`, 5 minutes)
 * — attested open/renewal on phones, or an explicit post-open session-bound
 * passkey step-up (`step_up_at > created_at`) on web.
 *
 * Compose the returned `SQL` directly into the `WHERE` clause of a guarded D1
 * write (`INSERT ... SELECT ... WHERE ...` or `UPDATE ... WHERE ...`). Never
 * evaluate it in a separate read to produce a reusable approval boolean or
 * token.
 */
export const freshFinalEnrollmentAuthSql = (
  input: FinalEnrollmentFreshnessInput
): SQL => {
  const validated = validateInput(input)
  if (!validated) return FAIL_CLOSED_SQL

  const { accountId, sessionId, platform, keyEpoch, now } = validated
  const windowStart = now - FINAL_ENROLLMENT_FRESHNESS_WINDOW_MS

  const platformEvidenceSql =
    platform === 'web'
      ? sql`(
          fresh_sess.platform = 'web'
          AND fresh_sess.method IN ('passkey', 'approval', 'recovery', 'signup')
          AND typeof(fresh_sess.created_at) = 'integer'
          AND fresh_sess.created_at > 0
          AND fresh_sess.created_at <= ${now}
          AND fresh_sess.created_at < fresh_sess.expires_at
          AND fresh_sess.step_up_at IS NOT NULL
          AND typeof(fresh_sess.step_up_at) = 'integer'
          AND fresh_sess.step_up_at > 0
          AND fresh_sess.step_up_at <= ${now}
          AND fresh_sess.step_up_at >= ${windowStart}
          AND fresh_sess.step_up_at > fresh_sess.created_at
          AND typeof(fresh_sess.step_up_credential_id) = 'text'
          AND length(fresh_sess.step_up_credential_id) > 0
          AND fresh_sess.step_up_credential_id NOT GLOB '*[^A-Za-z0-9_-]*'
          AND EXISTS (
            SELECT 1 FROM passkeys AS fresh_pk
            WHERE fresh_pk.credential_id = fresh_sess.step_up_credential_id
              AND fresh_pk.account_id = fresh_acct.id
              AND typeof(fresh_pk.created_at) = 'integer'
              AND fresh_pk.created_at > 0
              AND fresh_pk.created_at <= fresh_sess.step_up_at
          )
          AND (
            fresh_acct.key_changed_at IS NULL
            OR (
              typeof(fresh_acct.key_changed_at) = 'integer'
              AND fresh_acct.key_changed_at > 0
              AND fresh_acct.key_changed_at <= ${now}
              AND fresh_acct.key_changed_at < fresh_sess.step_up_at
            )
          )
        )`
      : sql`(
          fresh_sess.platform IN ('ios', 'android')
          AND fresh_sess.method = 'attestation'
          AND typeof(fresh_sess.created_at) = 'integer'
          AND fresh_sess.created_at > 0
          AND fresh_sess.created_at <= ${now}
          AND fresh_sess.created_at >= ${windowStart}
          AND fresh_sess.created_at < fresh_sess.expires_at
          AND (
            fresh_acct.key_changed_at IS NULL
            OR (
              typeof(fresh_acct.key_changed_at) = 'integer'
              AND fresh_acct.key_changed_at > 0
              AND fresh_acct.key_changed_at <= ${now}
              AND fresh_acct.key_changed_at < fresh_sess.created_at
            )
          )
        )`

  return sql`EXISTS (
    SELECT 1
    FROM accounts AS fresh_acct
    INNER JOIN account_sessions AS fresh_sess
      ON fresh_sess.account_id = fresh_acct.id
    WHERE fresh_acct.id = ${accountId}
      AND fresh_acct.status = 'active'
      AND typeof(fresh_acct.key_epoch) = 'integer'
      AND fresh_acct.key_epoch = ${keyEpoch}
      AND fresh_sess.id = ${sessionId}
      AND fresh_sess.account_id = ${accountId}
      AND fresh_sess.platform = ${platform}
      AND fresh_sess.revoked_at IS NULL
      AND fresh_sess.ended_reason IS NULL
      AND typeof(fresh_sess.expires_at) = 'integer'
      AND fresh_sess.expires_at > ${now}
      AND typeof(fresh_sess.proof_version) = 'integer'
      AND fresh_sess.proof_version = 1
      AND typeof(fresh_sess.key_epoch) = 'integer'
      AND fresh_sess.key_epoch = ${keyEpoch}
      AND NOT EXISTS (
        SELECT 1
        FROM account_proofs AS fresh_proof
        WHERE fresh_proof.account_id = fresh_acct.id
      )
      AND ${sessionMayAct(accountId, sessionId, now)}
      AND ${platformEvidenceSql}
  )`
}
