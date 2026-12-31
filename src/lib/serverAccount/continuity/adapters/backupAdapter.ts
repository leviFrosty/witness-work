import {
  readLockedBackupFile,
  unlockWithAccountKey,
  unlockWithPassword,
  BackupUnlockError,
} from '@/lib/backupFileLock'
import { HttpError } from '@/lib/http/request'
import {
  getBackupSlot,
  listBackups,
  type BackupSlot,
} from '@/lib/serverAccount/backupClient'
import {
  BackupOpenError,
  deriveBackupKey,
  openBackup,
} from '@/lib/serverAccount/backupCrypto'
import type { BearerAccountOptions } from '@/lib/serverAccount/client'
import {
  localBytesDigest,
  localValueDigest,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import type {
  ContinuityAdapterContext,
  ContinuityAdapterPage,
  ContinuityDomainAdapter,
  ContinuityInventoryItem,
  ContinuityKeySource,
  UnreadableReason,
} from '@/lib/serverAccount/continuity/types'
import { historyKeys } from '@/lib/serverAccount/keyHistory'

export type BackupSlotReader = {
  list: () => Promise<BackupSlot[]>
  get: (slotId: string) => Promise<{ blob: Uint8Array; etag: string | null }>
}

export type LocalBackupFileInput = {
  fileId: string
  revision: string
  updatedAt: number
  raw: unknown
  password?: string
  scope?: 'remote' | 'local_unsynced'
}

export type BackupAdapterDeps = {
  slots?: BackupSlotReader
  bearer?: (context: ContinuityAdapterContext) => BearerAccountOptions
  localFiles?: (
    context: ContinuityAdapterContext
  ) => Promise<readonly LocalBackupFileInput[]>
  pageSize?: number
}

type BackupCursor =
  | { phase: 'slots'; afterSlotId: string | null }
  | { phase: 'files'; afterFileId: string | null }

function parseBackupCursor(cursor: string | null): BackupCursor {
  if (!cursor) return { phase: 'slots', afterSlotId: null }
  if (cursor.startsWith('v1:slots:')) {
    const id = cursor.slice('v1:slots:'.length)
    return { phase: 'slots', afterSlotId: id.length > 0 ? id : null }
  }
  if (cursor.startsWith('v1:files:')) {
    const id = cursor.slice('v1:files:'.length)
    return { phase: 'files', afterFileId: id.length > 0 ? id : null }
  }
  return { phase: 'slots', afterSlotId: null }
}

function isNotFoundError(error: unknown): boolean {
  if (error instanceof HttpError) {
    return error.status === 404 || error.serverCode === 'not_found'
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as {
      status?: unknown
      serverCode?: unknown
      code?: unknown
    }
    return (
      record.status === 404 ||
      record.serverCode === 'not_found' ||
      record.code === 'not_found'
    )
  }
  return false
}

function mapBackupOpenProblem(error: unknown): UnreadableReason {
  if (error instanceof BackupOpenError) return error.problem
  if (error instanceof BackupUnlockError) return error.problem
  return 'unknown'
}

function tryOpenServerBackup(
  currentKey: Uint8Array,
  olderKeys: readonly Uint8Array[],
  blob: Uint8Array,
  address: { accountId: string; slotId: string }
):
  | {
      ok: true
      plaintext: ReturnType<typeof openBackup>
      keySource: ContinuityKeySource
    }
  | { ok: false; reason: UnreadableReason } {
  try {
    return {
      ok: true,
      plaintext: openBackup(currentKey, blob, address),
      keySource: 'current',
    }
  } catch (error) {
    if (!(error instanceof BackupOpenError) || error.problem !== 'decrypt') {
      return { ok: false, reason: mapBackupOpenProblem(error) }
    }
  }
  for (const olderKey of olderKeys) {
    try {
      return {
        ok: true,
        plaintext: openBackup(olderKey, blob, address),
        keySource: 'history',
      }
    } catch (error) {
      if (!(error instanceof BackupOpenError) || error.problem !== 'decrypt') {
        return { ok: false, reason: mapBackupOpenProblem(error) }
      }
    }
  }
  return { ok: false, reason: 'decrypt' }
}

function serverSlotReader(
  deps: BackupAdapterDeps,
  context: ContinuityAdapterContext
): BackupSlotReader | null {
  if (deps.slots) return deps.slots
  if (!deps.bearer) return null
  const options = deps.bearer(context)
  return {
    list: () => listBackups(options),
    get: (slotId) => getBackupSlot(options, slotId),
  }
}

export function createBackupContinuityAdapter(
  deps: BackupAdapterDeps
): ContinuityDomainAdapter {
  const pageSize = deps.pageSize ?? 50

  return {
    domain: 'backup',

    async capture(
      context: ContinuityAdapterContext
    ): Promise<ContinuityAdapterPage> {
      const backupKey = deriveBackupKey(context.accountKey)
      const olderBackupKeys = historyKeys(context.keyHistory, 'backup')
      const olderFileKeys = historyKeys(context.keyHistory, 'backupFile')

      try {
        const parsedCursor = parseBackupCursor(context.cursor)
        const items: ContinuityInventoryItem[] = []

        if (parsedCursor.phase === 'slots') {
          const reader = serverSlotReader(deps, context)
          const slots = reader
            ? [...(await reader.list())].sort((a, b) =>
                a.slotId < b.slotId ? -1 : a.slotId > b.slotId ? 1 : 0
              )
            : []
          const remaining =
            parsedCursor.afterSlotId === null
              ? slots
              : slots.filter((slot) => slot.slotId > parsedCursor.afterSlotId!)
          const slice = remaining.slice(0, pageSize)

          for (const slot of slice) {
            let fetched: { blob: Uint8Array; etag: string | null } | null = null
            try {
              fetched = await reader!.get(slot.slotId)
            } catch (error) {
              if (!isNotFoundError(error)) throw error
            }

            if (!fetched) {
              items.push({
                itemId: `backup:slot:${slot.slotId}`,
                domain: 'backup',
                kind: 'content',
                scope: 'remote',
                revision: `ts:${slot.uploadedAt}:len:${slot.size}`,
                revisionOrder: slot.uploadedAt,
                status: 'missing',
                contentDigest: null,
                ciphertextDigest: null,
                unreadableReason: 'not_found',
                keySource: 'none',
              })
              continue
            }

            const { blob, etag } = fetched
            const ciphertextDigest = localBytesDigest('backup:cipher', blob)
            const opened = tryOpenServerBackup(
              backupKey,
              olderBackupKeys,
              blob,
              { accountId: context.accountId, slotId: slot.slotId }
            )
            const revision =
              etag !== null
                ? `etag:${etag}`
                : `ts:${slot.uploadedAt}:len:${slot.size}`
            if (opened.ok) {
              items.push({
                itemId: `backup:slot:${slot.slotId}`,
                domain: 'backup',
                kind: 'content',
                scope: 'remote',
                revision,
                revisionOrder: slot.uploadedAt,
                status: 'readable',
                contentDigest: localValueDigest('backup:payload', {
                  v: opened.plaintext.v,
                  deviceName: opened.plaintext.deviceName,
                  platform: opened.plaintext.platform,
                  createdAt: opened.plaintext.createdAt,
                  payload: opened.plaintext.payload,
                }),
                ciphertextDigest,
                keySource: opened.keySource,
                sizeBytes: blob.length,
              })
            } else {
              items.push({
                itemId: `backup:slot:${slot.slotId}`,
                domain: 'backup',
                kind: 'content',
                scope: 'remote',
                revision,
                revisionOrder: slot.uploadedAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: opened.reason,
                keySource: 'none',
                sizeBytes: blob.length,
              })
            }
          }

          if (remaining.length > slice.length) {
            return {
              items,
              nextCursor: `v1:slots:${slice.at(-1)!.slotId}`,
              done: false,
            }
          }
          if (deps.localFiles) {
            return { items, nextCursor: 'v1:files:', done: false }
          }
          return { items, nextCursor: null, done: true }
        }

        if (!deps.localFiles) {
          return { items, nextCursor: null, done: true }
        }

        const localFiles = [...(await deps.localFiles(context))].sort((a, b) =>
          a.fileId < b.fileId ? -1 : a.fileId > b.fileId ? 1 : 0
        )
        const remaining =
          parsedCursor.afterFileId === null
            ? localFiles
            : localFiles.filter(
                (file) => file.fileId > parsedCursor.afterFileId!
              )
        const slice = remaining.slice(0, pageSize)

        for (const file of slice) {
          const ciphertextDigest = localValueDigest(
            'backup:file:cipher',
            file.raw
          )
          const scope = file.scope ?? 'remote'
          try {
            const locked = readLockedBackupFile(file.raw)
            let unlocked: Awaited<ReturnType<typeof unlockWithPassword>>
            let keySource: ContinuityKeySource = 'current'
            if (locked.lock === 'password') {
              if (!file.password) {
                throw new BackupUnlockError('key')
              }
              unlocked = await unlockWithPassword(locked, file.password)
              keySource = 'password'
            } else {
              try {
                unlocked = unlockWithAccountKey(locked, context.accountKey)
                keySource = 'current'
              } catch (error) {
                if (
                  !(error instanceof BackupUnlockError) ||
                  error.problem !== 'key' ||
                  olderFileKeys.length === 0
                ) {
                  throw error
                }
                unlocked = unlockWithAccountKey(
                  locked,
                  context.accountKey,
                  olderFileKeys
                )
                keySource = 'history'
              }
            }
            items.push({
              itemId: `backup:file:${file.fileId}`,
              domain: 'backup',
              kind: 'content',
              scope,
              revision: file.revision,
              revisionOrder: file.updatedAt,
              status: 'readable',
              contentDigest: localValueDigest('backup:file:payload', {
                deviceName: unlocked.deviceName,
                platform: unlocked.platform,
                createdAt: unlocked.createdAt,
                file: unlocked.file,
              }),
              ciphertextDigest,
              keySource,
            })
          } catch (error) {
            items.push({
              itemId: `backup:file:${file.fileId}`,
              domain: 'backup',
              kind: 'content',
              scope,
              revision: file.revision,
              revisionOrder: file.updatedAt,
              status: 'unreadable',
              contentDigest: null,
              ciphertextDigest,
              unreadableReason: mapBackupOpenProblem(error),
              keySource: 'none',
            })
          }
        }

        if (remaining.length > slice.length) {
          return {
            items,
            nextCursor: `v1:files:${slice.at(-1)!.fileId}`,
            done: false,
          }
        }
        return { items, nextCursor: null, done: true }
      } finally {
        zeroizeBytes(backupKey)
        for (const key of olderBackupKeys) zeroizeBytes(key)
        for (const key of olderFileKeys) zeroizeBytes(key)
      }
    },
  }
}
