import { sql } from 'drizzle-orm'
import type { AppContext } from '../types'
import { buddiesErrorResponse } from '../buddies/errorResponse'
import type { AccountAuth } from './auth'
import { ACCOUNT_LIMITS } from './contracts'
import { findUsedToken, usedTokenInsert } from './passkeyStore'
import { signedForSession } from './proofReader'
import { sessionProofRefusal } from './proofPolicy'
import { STEP_UP_EXEMPT, refuseWithoutStepUp } from './stepUp'
import { accountsDb, changes } from './store'

/**
 * The conditional nonce insert authorizes one deletion before any R2 or DO
 * side effects. Those stores cannot join the D1 statement. Recheck the
 * credential, session, epoch and web step-up together at admission.
 */
export async function authorizeDeletion<K extends 'account/delete' | 'backup/delete'>(
  c: AppContext,
  op: K,
  account: AccountAuth
) {
  const signed = await signedForSession(c, op, account)
  if ('refusal' in signed) return signed
  const db = accountsDb(c.env.ACCOUNTS_DB!)
  const stepUp = await refuseWithoutStepUp(db, account)
  if (stepUp) return { refusal: stepUp }

  const now = Date.now()
  const recent = STEP_UP_EXEMPT.includes(account.platform)
    ? sql`1`
    : sql`s.step_up_at >= ${now - ACCOUNT_LIMITS.stepUpMs}`
  const allowed = sql`${signed.guard} AND ${signed.nonce.expiresAt} >= ${now}
    AND EXISTS (SELECT 1 FROM account_sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.id = ${account.sessionId} AND s.account_id = ${account.accountId}
        AND s.platform = ${account.platform} AND s.key_epoch = ${account.keyEpoch}
        AND a.key_epoch = s.key_epoch AND s.expires_at > ${now} AND ${recent})`
  const claim = await usedTokenInsert(db, signed.nonce, allowed).onConflictDoNothing()
  if (changes(claim) === 1) return { fields: signed.fields }
  if (await findUsedToken(db, signed.nonce.id))
    return { refusal: buddiesErrorResponse('replay') }
  if ((await sessionProofRefusal(c.env.ACCOUNTS_DB!, account)) === 'upgrade_required')
    return { refusal: buddiesErrorResponse('upgrade_required') }
  return { refusal: buddiesErrorResponse('unauthorized') }
}
