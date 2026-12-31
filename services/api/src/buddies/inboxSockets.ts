import type { Environment } from '../types'
import { captureFailure } from '../sentry'
import { accountInboxIds, accountsDb } from '../accounts/store'
import type { BuddyInbox } from './inboxDO'

/**
 * Notifies every Buddies inbox linked to `accountId` in D1. Best-effort: a
 * read or DO error is logged and reported to Sentry without failing the
 * account operation that triggered it (rekey, sign-out, revoke).
 *
 * Privacy: nothing here logs account ids, inbox ids, or session ids.
 */
const notifyAccountInboxes = async (
  env: Environment,
  accountId: string,
  context: string,
  notify: (stub: DurableObjectStub<BuddyInbox>) => Promise<void>
): Promise<void> => {
  if (!env.ACCOUNTS_DB || !env.BUDDY_INBOX) return
  let inboxIds: string[]
  try {
    inboxIds = await accountInboxIds(accountsDb(env.ACCOUNTS_DB), accountId)
  } catch (error) {
    console.error('buddies: reading account inboxes failed')
    captureFailure(error, context)
    return
  }
  if (!inboxIds.length) return
  const results = await Promise.allSettled(
    inboxIds.map((inboxId) =>
      notify(env.BUDDY_INBOX.get(env.BUDDY_INBOX.idFromName(inboxId)))
    )
  )
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error('buddies: notifying inbox sockets failed')
      captureFailure(result.reason, context)
    }
  }
}

/**
 * Tells every Buddies inbox linked to `accountId` that the account's key
 * changed (ADR 0039): raises each inbox's known `key_epoch` so pre-rekey
 * bearer tokens are refused on every owner op, and closes open live sockets
 * with `4005 "key_changed"`.
 */
export const closeBuddySocketsForKeyChange = (
  env: Environment,
  accountId: string,
  keyEpoch: number
): Promise<void> =>
  notifyAccountInboxes(
    env,
    accountId,
    'account/rekey buddies sockets',
    (stub) => stub.closeForKeyChange({ keyEpoch })
  )

/**
 * Tells every Buddies inbox linked to `accountId` that `sessionIds` ended
 * (signed out or revoked), closing open live sockets attached to those
 * sessions with `4006 "session_ended"`.
 */
export const closeBuddySocketsForSessionsEnded = (
  env: Environment,
  accountId: string,
  sessionIds: string[]
): Promise<void> => {
  if (!sessionIds.length) return Promise.resolve()
  return notifyAccountInboxes(
    env,
    accountId,
    'buddies sessions ended',
    (stub) => stub.closeForSessionsEnded({ sessionIds })
  )
}

/**
 * Tells every Buddies inbox linked to `accountId` to reconcile its committed
 * proof minimum against authoritative D1 (`BuddyInbox.reconcileProof`),
 * closing obsolete live sockets and fencing future v1/legacy admissions.
 */
export const reconcileBuddyInboxesForProof = (
  env: Environment,
  accountId: string
): Promise<void> =>
  notifyAccountInboxes(
    env,
    accountId,
    'buddies proof reconcile',
    async (stub) => {
      await stub.reconcileProof(accountId)
    }
  )
