import { desc, eq, notInArray } from 'drizzle-orm'
import type { AppContext, Environment } from '../types'
import { buddiesErrorResponse } from '../buddies/errorResponse'
import { continuityProbes } from '../continuity/schema'
import { authenticateAccount } from './auth'
import { backupPrefix } from './contracts'
import { authorizeDeletion } from './deleteProof'
import {
  accountActivity,
  accountInboxes,
  accountKeyHistory,
  accountProofGuards,
  accountProofs,
  accountRevenueCatCustomers,
  accountSessions,
  accountStatusEvents,
  accounts,
  inboxSuccessors,
  passkeys,
  retiredAccountKeys,
  revenueCatCustomers,
} from './schema'
import { guarded, refuseAtEdge } from './signed'
import { accountsDb } from './store'

/**
 * GDPR data subject rights for server accounts:
 * - `GET /accounts/v1/account/export` (Art. 15 / Art. 20): returns a complete,
 *   structured JSON copy of everything ww-api holds for the authenticated
 *   account (sealed device/passkey labels stay as stored so the client can
 *   unseal them with its account key before saving the export).
 * - `DELETE /accounts/v1/account` (Art. 17): permanently deletes the account
 *   and its resources — D1 rows including probe blobs and receipts, retired
 *   keys, unlinked RevenueCat rows, R2 backups, Cloud Sync snapshots and
 *   photos (bypassing the 30-day soft-delete window), Buddies inboxes and
 *   blobs, Scribe and route-planning meters, and legacy Notes Import indexes.
 *   The frozen rollout ledger retains assignments and incident history.
 *
 * Privacy: nothing here logs or reports tokens, keys, account ids, or exports.
 */

interface BackupSlotSummary {
  slotId: string
  size: number
  uploadedAt: number
}

const listBackupSlots = async (
  bucket: R2Bucket,
  accountId: string
): Promise<BackupSlotSummary[]> => {
  const prefix = backupPrefix(accountId)
  const slots: BackupSlotSummary[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await bucket.list({
      prefix,
      cursor,
      include: ['customMetadata'],
    } as R2ListOptions)
    for (const object of page.objects) {
      const stamped = Number(object.customMetadata?.uploadedAt)
      slots.push({
        slotId: object.key.slice(prefix.length),
        size: object.size,
        uploadedAt: Number.isSafeInteger(stamped)
          ? stamped
          : object.uploaded.getTime(),
      })
    }
    if (!page.truncated) return slots
    cursor = page.cursor
  }
}

const deleteAllBackupObjects = async (
  bucket: R2Bucket,
  accountId: string
): Promise<void> => {
  const prefix = backupPrefix(accountId)
  let cursor: string | undefined
  for (;;) {
    const page = await bucket.list({ prefix, cursor })
    const keys = page.objects.map((object) => object.key)
    for (let start = 0; start < keys.length; start += 1_000) {
      await bucket.delete(keys.slice(start, start + 1_000))
    }
    if (!page.truncated) return
    cursor = page.cursor
  }
}

const purgeOptionalDurableObjects = async (
  env: Environment,
  accountId: string,
  inboxIds: string[]
): Promise<void> => {
  const tasks: Promise<unknown>[] = []

  if (env.BUDDY_INBOX) {
    for (const inboxId of inboxIds) {
      const stub = env.BUDDY_INBOX.get(env.BUDDY_INBOX.idFromName(inboxId))
      tasks.push(stub.purgeForAccountDeletion())
    }
  }

  if (env.ACCOUNT_SYNC_INDEX) {
    const stub = env.ACCOUNT_SYNC_INDEX.get(
      env.ACCOUNT_SYNC_INDEX.idFromName(accountId)
    )
    tasks.push(stub.purgeAll({ accountId }))
  }

  if (env.ACCOUNT_BACKUPS) {
    tasks.push(deleteAllBackupObjects(env.ACCOUNT_BACKUPS, accountId))
  }

  if (env.SCRIBE_METER) {
    const stub = env.SCRIBE_METER.get(env.SCRIBE_METER.idFromName(accountId))
    tasks.push(stub.purge())
  }

  if (env.ROUTE_PLANNING_QUOTA) {
    for (const key of [
      `account:${accountId}`,
      `directions:account:${accountId}`,
      `mapkit-token:account:${accountId}`,
    ]) {
      const stub = env.ROUTE_PLANNING_QUOTA.get(
        env.ROUTE_PLANNING_QUOTA.idFromName(key)
      )
      tasks.push(stub.purge())
    }
  }

  if (env.NOTES_IMPORT_INDEX) {
    const stub = env.NOTES_IMPORT_INDEX.get(
      env.NOTES_IMPORT_INDEX.idFromName(accountId)
    )
    tasks.push(stub.purge())
  }

  await Promise.all(tasks)
}

/**
 * `GET /accounts/v1/account/export`: structured copy of all server-side data
 * associated with the live bearer session's account.
 */
const handleExport = guarded('account/export', async (c: AppContext) => {
  const d1 = c.env.ACCOUNTS_DB
  if (!d1) return buddiesErrorResponse('disabled')
  const limited = await refuseAtEdge(c, 'inbox/sync')
  if (limited) return limited
  const auth = await authenticateAccount(c, { requireLiveSession: true })
  if (!auth.ok) return auth.response
  const { accountId } = auth.account
  const db = accountsDb(d1)

  const accountRow = await db
    .select({
      id: accounts.id,
      status: accounts.status,
      createdAt: accounts.createdAt,
      createdVia: accounts.createdVia,
      keyEpoch: accounts.keyEpoch,
      keyChangedAt: accounts.keyChangedAt,
      passkeyUserHandle: accounts.passkeyUserHandle,
      proofReservedAt: accountProofGuards.reservedAt,
      proofMinimum: accountProofs.minimumVersion,
      proofGeneration: accountProofs.generation,
      proofCommittedAt: accountProofs.committedAt,
    })
    .from(accounts)
    .leftJoin(accountProofGuards, eq(accountProofGuards.accountId, accounts.id))
    .leftJoin(accountProofs, eq(accountProofs.accountId, accounts.id))
    .where(eq(accounts.id, accountId))
    .get()
  if (!accountRow) return buddiesErrorResponse('unknown_account')

  const [
    keyHistoryRow,
    retiredKeys,
    statusEvents,
    sessions,
    activity,
    passkeyRows,
    inboxes,
    successors,
    rcLinks,
    backups,
    cloudSync,
  ] = await Promise.all([
    db
      .select({ updatedAt: accountKeyHistory.updatedAt })
      .from(accountKeyHistory)
      .where(eq(accountKeyHistory.accountId, accountId))
      .get(),
    db
      .select({
        keyEpoch: retiredAccountKeys.keyEpoch,
        retiredAt: retiredAccountKeys.retiredAt,
      })
      .from(retiredAccountKeys)
      .where(eq(retiredAccountKeys.accountId, accountId))
      .all(),
    db
      .select({
        status: accountStatusEvents.status,
        reason: accountStatusEvents.reason,
        createdAt: accountStatusEvents.createdAt,
      })
      .from(accountStatusEvents)
      .where(eq(accountStatusEvents.accountId, accountId))
      .all(),
    db
      .select({
        id: accountSessions.id,
        platform: accountSessions.platform,
        device: accountSessions.device,
        createdAt: accountSessions.createdAt,
        expiresAt: accountSessions.expiresAt,
        revokedAt: accountSessions.revokedAt,
        endedReason: accountSessions.endedReason,
        appVersion: accountSessions.appVersion,
        method: accountSessions.method,
        keyEpoch: accountSessions.keyEpoch,
        proofVersion: accountSessions.proofVersion,
      })
      .from(accountSessions)
      .where(eq(accountSessions.accountId, accountId))
      .orderBy(desc(accountSessions.createdAt))
      .all(),
    db
      .select({
        id: accountActivity.id,
        kind: accountActivity.kind,
        sessionId: accountActivity.sessionId,
        sessionPlatform: accountActivity.sessionPlatform,
        sessionDevice: accountActivity.sessionDevice,
        actorSessionId: accountActivity.actorSessionId,
        actorPlatform: accountActivity.actorPlatform,
        actorDevice: accountActivity.actorDevice,
        slotId: accountActivity.slotId,
        createdAt: accountActivity.createdAt,
        method: accountActivity.method,
        credentialId: accountActivity.credentialId,
      })
      .from(accountActivity)
      .where(eq(accountActivity.accountId, accountId))
      .orderBy(desc(accountActivity.id))
      .all(),
    db
      .select({
        credentialId: passkeys.credentialId,
        deviceType: passkeys.deviceType,
        backedUp: passkeys.backedUp,
        aaguid: passkeys.aaguid,
        rpId: passkeys.rpId,
        createdPlatform: passkeys.createdPlatform,
        label: passkeys.label,
        name: passkeys.name,
        createdAt: passkeys.createdAt,
        lastUsedAt: passkeys.lastUsedAt,
      })
      .from(passkeys)
      .where(eq(passkeys.accountId, accountId))
      .all(),
    db
      .select({
        inboxId: accountInboxes.inboxId,
        createdAt: accountInboxes.createdAt,
        keyEpoch: accountInboxes.keyEpoch,
        firstKeyEpoch: accountInboxes.firstKeyEpoch,
      })
      .from(accountInboxes)
      .where(eq(accountInboxes.accountId, accountId))
      .all(),
    db
      .select({
        inboxId: inboxSuccessors.inboxId,
        successorId: inboxSuccessors.successorId,
        recordedAt: inboxSuccessors.recordedAt,
      })
      .from(inboxSuccessors)
      .where(eq(inboxSuccessors.accountId, accountId))
      .all(),
    db
      .select({
        appUserId: accountRevenueCatCustomers.appUserId,
        linkedAt: accountRevenueCatCustomers.linkedAt,
        firstLinkedAt: accountRevenueCatCustomers.firstLinkedAt,
        supporter: revenueCatCustomers.supporter,
        supporterExpiresAt: revenueCatCustomers.supporterExpiresAt,
        checkedAt: revenueCatCustomers.checkedAt,
      })
      .from(accountRevenueCatCustomers)
      .leftJoin(
        revenueCatCustomers,
        eq(accountRevenueCatCustomers.appUserId, revenueCatCustomers.appUserId)
      )
      .where(eq(accountRevenueCatCustomers.accountId, accountId))
      .all(),
    c.env.ACCOUNT_BACKUPS
      ? listBackupSlots(c.env.ACCOUNT_BACKUPS, accountId)
      : Promise.resolve([]),
    c.env.ACCOUNT_SYNC_INDEX
      ? c.env.ACCOUNT_SYNC_INDEX.get(
          c.env.ACCOUNT_SYNC_INDEX.idFromName(accountId)
        ).exportSummary()
      : Promise.resolve(null),
  ])

  return c.json(
    {
      ok: true as const,
      exportedAt: Date.now(),
      account: {
        id: accountRow.id,
        status: accountRow.status,
        createdAt: accountRow.createdAt.getTime(),
        createdVia: accountRow.createdVia,
        keyEpoch: accountRow.keyEpoch,
        ...((accountRow.proofReservedAt != null ||
          accountRow.proofMinimum != null) && {
          proof: {
            reservedAt:
              accountRow.proofReservedAt != null
                ? accountRow.proofReservedAt * 1000
                : null,
            minimumVersion: accountRow.proofMinimum ?? 1,
            generation: accountRow.proofGeneration,
            committedAt: accountRow.proofCommittedAt?.getTime() ?? null,
          },
        }),
        keyChangedAt: accountRow.keyChangedAt?.getTime() ?? null,
        hasPasskeyUserHandle: accountRow.passkeyUserHandle != null,
        hasKeyHistory: keyHistoryRow != null,
        keyHistoryUpdatedAt: keyHistoryRow?.updatedAt.getTime() ?? null,
      },
      retiredKeys: retiredKeys.map((row) => ({
        keyEpoch: row.keyEpoch,
        retiredAt: row.retiredAt.getTime(),
      })),
      statusEvents: statusEvents.map((row) => ({
        status: row.status,
        reason: row.reason,
        createdAt: row.createdAt.getTime(),
      })),
      sessions: sessions.map((row) => ({
        id: row.id,
        platform: row.platform,
        device: row.device,
        createdAt: row.createdAt.getTime(),
        expiresAt: row.expiresAt.getTime(),
        revokedAt: row.revokedAt?.getTime() ?? null,
        endedReason: row.endedReason,
        appVersion: row.appVersion,
        method: row.method,
        keyEpoch: row.keyEpoch,
        ...(row.proofVersion === 2 && { proofVersion: 2 }),
      })),
      activity: activity.map((row) => ({
        id: row.id,
        kind: row.kind,
        sessionId: row.sessionId,
        sessionPlatform: row.sessionPlatform,
        sessionDevice: row.sessionDevice,
        actorSessionId: row.actorSessionId,
        actorPlatform: row.actorPlatform,
        actorDevice: row.actorDevice,
        slotId: row.slotId,
        createdAt: row.createdAt.getTime(),
        method: row.method,
        credentialId: row.credentialId,
      })),
      passkeys: passkeyRows.map((row) => ({
        credentialId: row.credentialId,
        deviceType: row.deviceType,
        backedUp: row.backedUp,
        aaguid: row.aaguid,
        rpId: row.rpId,
        createdPlatform: row.createdPlatform,
        label: row.label,
        name: row.name,
        createdAt: row.createdAt.getTime(),
        lastUsedAt: row.lastUsedAt?.getTime() ?? null,
      })),
      inboxes: inboxes.map((row) => ({
        inboxId: row.inboxId,
        createdAt: row.createdAt.getTime(),
        keyEpoch: row.keyEpoch,
        firstKeyEpoch: row.firstKeyEpoch,
      })),
      inboxSuccessors: successors.map((row) => ({
        inboxId: row.inboxId,
        successorId: row.successorId,
        recordedAt: row.recordedAt.getTime(),
      })),
      revenueCatCustomers: rcLinks.map((row) => ({
        appUserId: row.appUserId,
        linkedAt: row.linkedAt.getTime(),
        firstLinkedAt: row.firstLinkedAt.getTime(),
        supporter: row.supporter ?? null,
        supporterExpiresAt: row.supporterExpiresAt?.getTime() ?? null,
        checkedAt: row.checkedAt?.getTime() ?? null,
      })),
      backups,
      cloudSync,
    },
    200,
    { 'Cache-Control': 'no-store' }
  )
})

/**
 * `DELETE /accounts/v1/account`: permanent account deletion. Requires a live
 * bearer session, a fresh account-key-signed `account/delete` envelope (same
 * bar as `backup/delete`), and a recent passkey step-up on web sessions.
 */
const handleDelete = guarded('account/delete', async (c: AppContext) => {
  const d1 = c.env.ACCOUNTS_DB
  if (!d1) return buddiesErrorResponse('disabled')
  const limited = await refuseAtEdge(c, 'inbox/sync')
  if (limited) return limited
  const auth = await authenticateAccount(c, { requireLiveSession: true })
  if (!auth.ok) return auth.response
  const { account } = auth
  const db = accountsDb(d1)

  // Check migration 0015 before consuming the nonce or purging DO/R2 data.
  // Always delete in the batch below, even if a probe arrives after this read.
  await db
    .select({ generation: continuityProbes.objectGeneration })
    .from(continuityProbes)
    .where(eq(continuityProbes.accountId, account.accountId))
    .limit(1)
    .get()

  const signed = await authorizeDeletion(c, 'account/delete', account)
  if ('refusal' in signed) return signed.refusal

  const inboxRows = await db
    .select({ inboxId: accountInboxes.inboxId })
    .from(accountInboxes)
    .where(eq(accountInboxes.accountId, account.accountId))
    .all()

  // Wipe external Durable Objects and R2 buckets first so any transient
  // failure leaves the account intact for a clean retry.
  await purgeOptionalDurableObjects(
    c.env,
    account.accountId,
    inboxRows.map((row) => row.inboxId)
  )

  // Delete retired keys (no FK), continuity probe blobs and receipts (no FK to
  // accounts; continuity ledger rows stay intact for frozen denominators and
  // sticky aggregate history), the account row (cascading sessions, activity,
  // key history, status events, inboxes, successors, passkeys, wraps, RC links,
  // and RC locks), and any RevenueCat customer rows no other account links.
  await db.batch([
    db
      .delete(retiredAccountKeys)
      .where(eq(retiredAccountKeys.accountId, account.accountId)),
    db
      .delete(continuityProbes)
      .where(eq(continuityProbes.accountId, account.accountId)),
    db.delete(accounts).where(eq(accounts.id, account.accountId)),
    db.delete(revenueCatCustomers).where(
      notInArray(
        revenueCatCustomers.appUserId,
        db
          .select({ appUserId: accountRevenueCatCustomers.appUserId })
          .from(accountRevenueCatCustomers)
      )
    ),
  ])

  return c.json({ ok: true as const }, 200, { 'Cache-Control': 'no-store' })
})

export const dataRightsHandlers = {
  export: handleExport,
  delete: handleDelete,
}
