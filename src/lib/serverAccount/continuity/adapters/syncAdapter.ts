import { fromB64u } from '@/lib/bytes'
import { HttpError } from '@/lib/http/request'
import { BackupOpenError } from '@/lib/serverAccount/backupCrypto'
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
import { historyKeys, historyPhotoKeys } from '@/lib/serverAccount/keyHistory'
import {
  openSnapshot,
  type SealKeyring,
} from '@/lib/syncTransport/sealed/sealCrypto'
import {
  parseSealedEnvelope,
  SEALED_FORMAT,
  snapshotNameOf,
} from '@/lib/syncTransport/sealed/sealedFiles'
import {
  ChangeOpenError,
  openChange,
} from '@/lib/syncTransport/server/changeCrypto'
import { derivePhotoKeys } from '@/lib/syncTransport/server/photoCrypto'
import {
  getSyncSlot,
  listSyncChanges,
  listSyncSlots,
  type SyncCatchUp,
  type SyncChange,
  type SyncListing,
  type SyncSlot,
} from '@/lib/syncTransport/server/syncClient'
import {
  deriveSyncKey,
  openSyncBlob,
} from '@/lib/syncTransport/server/syncCrypto'

export const CONTINUITY_OBSERVER_SLOT_ID = 'continuity-observer-readonly'

export type SyncSlotReader = {
  listSlots: () => Promise<SyncListing>
  getSlot: (slotId: string) => Promise<Uint8Array>
  listChanges?: (slotId: string, afterSequence: number) => Promise<SyncCatchUp>
}

export type SealedPlatformSnapshotInput = {
  filename: string
  revision: string
  modifiedAt: number
  blob?: Uint8Array
  envelopeJson?: string
}

export type LocalUnsyncedEditInput = {
  editId: string
  revision: string
  updatedAt: number
  value: unknown
}

export type SyncAdapterDeps = {
  reader?: SyncSlotReader
  bearer?: (context: ContinuityAdapterContext) => BearerAccountOptions
  observerSlotId?: string
  sealedSnapshots?: (
    context: ContinuityAdapterContext
  ) => Promise<readonly SealedPlatformSnapshotInput[]>
  localUnsyncedEdits?: (
    context: ContinuityAdapterContext
  ) => Promise<readonly LocalUnsyncedEditInput[]>
  maxChangePages?: number
  pageSize?: number
}

type SyncCursor =
  | { phase: 'slots'; afterSlotId: string | null }
  | {
      phase: 'changes'
      afterSequence: number
      useDefaultObserver: boolean
    }
  | { phase: 'sealed'; afterFilename: string | null }
  | { phase: 'local'; afterEditId: string | null }

function parseSyncCursor(cursor: string | null): SyncCursor {
  if (!cursor) return { phase: 'slots', afterSlotId: null }
  if (cursor.startsWith('v1:slots:')) {
    const id = cursor.slice('v1:slots:'.length)
    return { phase: 'slots', afterSlotId: id.length > 0 ? id : null }
  }
  if (cursor.startsWith('v1:changes:')) {
    const rest = cursor.slice('v1:changes:'.length)
    const parts = rest.split(':')
    const seq = Number(parts[0])
    return {
      phase: 'changes',
      afterSequence: Number.isSafeInteger(seq) && seq >= 0 ? seq : 0,
      useDefaultObserver: parts[1] === 'default',
    }
  }
  if (cursor.startsWith('v1:sealed:')) {
    const name = cursor.slice('v1:sealed:'.length)
    return { phase: 'sealed', afterFilename: name.length > 0 ? name : null }
  }
  if (cursor.startsWith('v1:local:')) {
    const id = cursor.slice('v1:local:'.length)
    return { phase: 'local', afterEditId: id.length > 0 ? id : null }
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

function openSyncWithSource(
  syncKey: Uint8Array,
  olderSyncKeys: readonly Uint8Array[],
  blob: Uint8Array,
  address: { accountId: string; slotId: string }
):
  | {
      ok: true
      plaintext: ReturnType<typeof openSyncBlob>
      keySource: ContinuityKeySource
    }
  | { ok: false; reason: UnreadableReason } {
  try {
    return {
      ok: true,
      plaintext: openSyncBlob(syncKey, blob, address),
      keySource: 'current',
    }
  } catch (error) {
    if (!(error instanceof BackupOpenError) || error.problem !== 'decrypt') {
      return {
        ok: false,
        reason: error instanceof BackupOpenError ? error.problem : 'unknown',
      }
    }
  }
  for (const older of olderSyncKeys) {
    try {
      return {
        ok: true,
        plaintext: openSyncBlob(older, blob, address),
        keySource: 'history',
      }
    } catch (error) {
      if (!(error instanceof BackupOpenError) || error.problem !== 'decrypt') {
        return {
          ok: false,
          reason: error instanceof BackupOpenError ? error.problem : 'unknown',
        }
      }
    }
  }
  return { ok: false, reason: 'decrypt' }
}

function openChangeWithSource(
  syncKey: Uint8Array,
  olderSyncKeys: readonly Uint8Array[],
  blob: Uint8Array,
  address: { accountId: string; slotId: string; changeId: string }
):
  | { ok: true; value: unknown; keySource: ContinuityKeySource }
  | { ok: false; reason: UnreadableReason } {
  try {
    return {
      ok: true,
      value: openChange(syncKey, blob, address),
      keySource: 'current',
    }
  } catch (error) {
    if (!(error instanceof ChangeOpenError) || error.problem !== 'decrypt') {
      return {
        ok: false,
        reason: error instanceof ChangeOpenError ? error.problem : 'unknown',
      }
    }
  }
  for (const older of olderSyncKeys) {
    try {
      return {
        ok: true,
        value: openChange(older, blob, address),
        keySource: 'history',
      }
    } catch (error) {
      if (!(error instanceof ChangeOpenError) || error.problem !== 'decrypt') {
        return {
          ok: false,
          reason: error instanceof ChangeOpenError ? error.problem : 'unknown',
        }
      }
    }
  }
  return { ok: false, reason: 'decrypt' }
}

function openSealedSnapshotWithSource(
  keyring: SealKeyring,
  logicalFilename: string,
  rawBlob: Uint8Array
):
  | {
      ok: true
      plaintext: ReturnType<typeof openSnapshot>
      keySource: ContinuityKeySource
    }
  | { ok: false; reason: UnreadableReason } {
  try {
    return {
      ok: true,
      plaintext: openSnapshot(
        { current: keyring.current, older: [] },
        logicalFilename,
        rawBlob
      ),
      keySource: 'current',
    }
  } catch (error) {
    if (!(error instanceof BackupOpenError) || error.problem !== 'decrypt') {
      return {
        ok: false,
        reason: error instanceof BackupOpenError ? error.problem : 'unknown',
      }
    }
  }
  for (const older of keyring.older) {
    try {
      return {
        ok: true,
        plaintext: openSnapshot(
          { current: older, older: [] },
          logicalFilename,
          rawBlob
        ),
        keySource: 'history',
      }
    } catch (error) {
      if (!(error instanceof BackupOpenError) || error.problem !== 'decrypt') {
        return {
          ok: false,
          reason: error instanceof BackupOpenError ? error.problem : 'unknown',
        }
      }
    }
  }
  return { ok: false, reason: 'decrypt' }
}

function resolveReader(
  deps: SyncAdapterDeps,
  context: ContinuityAdapterContext
): SyncSlotReader | null {
  if (deps.reader) return deps.reader
  if (!deps.bearer) return null
  const options = deps.bearer(context)
  return {
    listSlots: () =>
      listSyncSlots(options, { readsChanges: true, strictInventory: true }),
    getSlot: (slotId) => getSyncSlot(options, slotId),
    listChanges: (slotId, afterSequence) =>
      listSyncChanges(options, slotId, afterSequence, {
        strictInventory: true,
      }),
  }
}

function nextPhaseAfterRemote(deps: SyncAdapterDeps): {
  nextCursor: string | null
  done: boolean
} {
  if (deps.sealedSnapshots) {
    return { nextCursor: 'v1:sealed:', done: false }
  }
  if (deps.localUnsyncedEdits) {
    return { nextCursor: 'v1:local:', done: false }
  }
  return { nextCursor: null, done: true }
}

export function createSyncContinuityAdapter(
  deps: SyncAdapterDeps
): ContinuityDomainAdapter {
  const pageSize = deps.pageSize ?? 50
  const maxChangePages = deps.maxChangePages ?? 25

  return {
    domain: 'sync',

    async capture(
      context: ContinuityAdapterContext
    ): Promise<ContinuityAdapterPage> {
      const syncKey = deriveSyncKey(context.accountKey)
      const photoKeys = derivePhotoKeys(context.accountKey)
      const olderSyncKeys = historyKeys(context.keyHistory, 'sync')
      const olderPhoto = historyPhotoKeys(context.keyHistory)

      try {
        const reader = resolveReader(deps, context)
        const parsedCursor = parseSyncCursor(context.cursor)
        const items: ContinuityInventoryItem[] = []

        if (parsedCursor.phase === 'slots') {
          if (!reader) {
            return { items, ...nextPhaseAfterRemote(deps) }
          }

          const listing = await reader.listSlots()
          const slots: SyncSlot[] = [...listing.slots].sort((a, b) =>
            a.slotId < b.slotId ? -1 : a.slotId > b.slotId ? 1 : 0
          )
          const observerCollides =
            deps.observerSlotId !== undefined &&
            slots.some((slot) => slot.slotId === deps.observerSlotId)
          const remaining =
            parsedCursor.afterSlotId === null
              ? slots
              : slots.filter((slot) => slot.slotId > parsedCursor.afterSlotId!)
          const slice = remaining.slice(0, pageSize)

          for (const slot of slice) {
            let blob: Uint8Array | null = null
            try {
              blob = await reader.getSlot(slot.slotId)
            } catch (error) {
              if (!isNotFoundError(error)) throw error
            }

            if (!blob) {
              items.push({
                itemId: `sync:slot:${slot.slotId}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: `etag:${slot.etag}`,
                revisionOrder: slot.updatedAt,
                status: 'missing',
                contentDigest: null,
                ciphertextDigest: null,
                unreadableReason: 'not_found',
                keySource: 'none',
              })
              continue
            }

            const ciphertextDigest = localBytesDigest('sync:slot:cipher', blob)
            const opened = openSyncWithSource(syncKey, olderSyncKeys, blob, {
              accountId: context.accountId,
              slotId: slot.slotId,
            })
            if (opened.ok) {
              items.push({
                itemId: `sync:slot:${slot.slotId}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: `etag:${slot.etag}`,
                revisionOrder: slot.updatedAt,
                status: 'readable',
                contentDigest: localValueDigest('sync:slot:payload', {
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
                itemId: `sync:slot:${slot.slotId}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: `etag:${slot.etag}`,
                revisionOrder: slot.updatedAt,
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

          if (reader.listChanges) {
            const obsTag = observerCollides ? ':default' : ''
            return {
              items,
              nextCursor: `v1:changes:0${obsTag}`,
              done: false,
            }
          }

          return { items, ...nextPhaseAfterRemote(deps) }
        }

        if (parsedCursor.phase === 'changes') {
          if (!reader || !reader.listChanges) {
            return { items, ...nextPhaseAfterRemote(deps) }
          }

          const observerSlot = parsedCursor.useDefaultObserver
            ? CONTINUITY_OBSERVER_SLOT_ID
            : (deps.observerSlotId ?? CONTINUITY_OBSERVER_SLOT_ID)

          const seen = new Map<string, SyncChange>()
          let afterSequence = parsedCursor.afterSequence
          let pages = 0
          let hasMore = false
          let stalled = false

          while (pages < maxChangePages) {
            pages += 1
            const page = await reader.listChanges(observerSlot, afterSequence)
            let highest = afterSequence
            for (const change of page.changes) {
              seen.set(
                `${change.slotId}:${change.sequence}:${change.changeId}`,
                change
              )
              if (change.sequence > highest) highest = change.sequence
            }
            if (!page.more) {
              hasMore = false
              break
            }
            if (highest <= afterSequence) {
              hasMore = true
              stalled = true
              break
            }
            afterSequence = highest
            hasMore = true
          }

          const changes = [...seen.values()].sort(
            (a, b) => a.sequence - b.sequence
          )
          for (const change of changes) {
            const blob = fromB64u(change.blob)
            const ciphertextDigest = localBytesDigest(
              'sync:change:cipher',
              blob
            )
            const opened = openChangeWithSource(syncKey, olderSyncKeys, blob, {
              accountId: context.accountId,
              slotId: change.slotId,
              changeId: change.changeId,
            })
            if (opened.ok) {
              items.push({
                itemId: `sync:change:${change.slotId}:${change.changeId}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: `seq:${change.sequence}`,
                revisionOrder: change.sequence,
                status: 'readable',
                contentDigest: localValueDigest(
                  'sync:change:payload',
                  opened.value
                ),
                ciphertextDigest,
                keySource: opened.keySource,
                sizeBytes: blob.length,
              })
            } else {
              items.push({
                itemId: `sync:change:${change.slotId}:${change.changeId}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: `seq:${change.sequence}`,
                revisionOrder: change.sequence,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: opened.reason,
                keySource: 'none',
                sizeBytes: blob.length,
              })
            }
          }

          if (stalled) {
            return { items, nextCursor: 'truncated', done: false }
          }
          if (hasMore) {
            const obsTag = parsedCursor.useDefaultObserver ? ':default' : ''
            return {
              items,
              nextCursor: `v1:changes:${afterSequence}${obsTag}`,
              done: false,
            }
          }

          return { items, ...nextPhaseAfterRemote(deps) }
        }

        if (parsedCursor.phase === 'sealed') {
          if (!deps.sealedSnapshots) {
            if (deps.localUnsyncedEdits) {
              return { items, nextCursor: 'v1:local:', done: false }
            }
            return { items, nextCursor: null, done: true }
          }

          const sealKeyring: SealKeyring = {
            current: { syncKey, photoKeys },
            older: olderSyncKeys.map((olderSyncKey, index) => ({
              syncKey: olderSyncKey,
              photoKeys: olderPhoto[index]
                ? {
                    photoKey: olderPhoto[index].photo,
                    nameKey: olderPhoto[index].name,
                  }
                : photoKeys,
            })),
          }

          const snapshots = [...(await deps.sealedSnapshots(context))].sort(
            (a, b) =>
              a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0
          )
          const remaining =
            parsedCursor.afterFilename === null
              ? snapshots
              : snapshots.filter(
                  (snapshot) => snapshot.filename > parsedCursor.afterFilename!
                )
          const slice = remaining.slice(0, pageSize)

          for (const snapshot of slice) {
            const logicalFilename = snapshotNameOf(snapshot.filename)
            const envelope =
              snapshot.envelopeJson !== undefined
                ? parseSealedEnvelope(snapshot.envelopeJson)
                : null

            if (envelope && envelope.format > SEALED_FORMAT) {
              items.push({
                itemId: `sync:sealed:${logicalFilename}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: snapshot.revision,
                revisionOrder: snapshot.modifiedAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest: localBytesDigest(
                  'sync:sealed:cipher',
                  envelope.blob
                ),
                unreadableReason: 'newer',
                keySource: 'none',
                sizeBytes: envelope.blob.length,
              })
              continue
            }

            const rawBlob = envelope?.blob ?? snapshot.blob ?? null
            if (!rawBlob) {
              items.push({
                itemId: `sync:sealed:${logicalFilename}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: snapshot.revision,
                revisionOrder: snapshot.modifiedAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest:
                  snapshot.envelopeJson !== undefined
                    ? localValueDigest(
                        'sync:sealed:envelope',
                        snapshot.envelopeJson
                      )
                    : null,
                unreadableReason: 'format',
                keySource: 'none',
              })
              continue
            }

            const ciphertextDigest = localBytesDigest(
              'sync:sealed:cipher',
              rawBlob
            )
            const opened = openSealedSnapshotWithSource(
              sealKeyring,
              logicalFilename,
              rawBlob
            )
            if (opened.ok) {
              items.push({
                itemId: `sync:sealed:${logicalFilename}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: snapshot.revision,
                revisionOrder: snapshot.modifiedAt,
                status: 'readable',
                contentDigest: localValueDigest('sync:sealed:payload', {
                  v: opened.plaintext.v,
                  deviceName: opened.plaintext.deviceName,
                  platform: opened.plaintext.platform,
                  createdAt: opened.plaintext.createdAt,
                  payload: opened.plaintext.payload,
                }),
                ciphertextDigest,
                keySource: opened.keySource,
                sizeBytes: rawBlob.length,
              })
            } else {
              items.push({
                itemId: `sync:sealed:${logicalFilename}`,
                domain: 'sync',
                kind: 'content',
                scope: 'remote',
                revision: snapshot.revision,
                revisionOrder: snapshot.modifiedAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: opened.reason,
                keySource: 'none',
                sizeBytes: rawBlob.length,
              })
            }
          }

          if (remaining.length > slice.length) {
            return {
              items,
              nextCursor: `v1:sealed:${slice.at(-1)!.filename}`,
              done: false,
            }
          }
          if (deps.localUnsyncedEdits) {
            return { items, nextCursor: 'v1:local:', done: false }
          }
          return { items, nextCursor: null, done: true }
        }

        if (!deps.localUnsyncedEdits) {
          return { items, nextCursor: null, done: true }
        }
        const localEdits = [...(await deps.localUnsyncedEdits(context))].sort(
          (a, b) => (a.editId < b.editId ? -1 : a.editId > b.editId ? 1 : 0)
        )
        const remaining =
          parsedCursor.afterEditId === null
            ? localEdits
            : localEdits.filter(
                (edit) => edit.editId > parsedCursor.afterEditId!
              )
        const slice = remaining.slice(0, pageSize)

        for (const edit of slice) {
          items.push({
            itemId: `sync:local-unsynced:${edit.editId}`,
            domain: 'sync',
            kind: 'content',
            scope: 'local_unsynced',
            revision: edit.revision,
            revisionOrder: edit.updatedAt,
            status: 'readable',
            contentDigest: localValueDigest('sync:local:edit', edit.value),
            ciphertextDigest: null,
            keySource: 'none',
          })
        }

        if (remaining.length > slice.length) {
          return {
            items,
            nextCursor: `v1:local:${slice.at(-1)!.editId}`,
            done: false,
          }
        }
        return { items, nextCursor: null, done: true }
      } finally {
        zeroizeBytes(syncKey)
        zeroizeBytes(photoKeys.photoKey)
        zeroizeBytes(photoKeys.nameKey)
        for (const key of olderSyncKeys) zeroizeBytes(key)
        for (const pair of olderPhoto) {
          zeroizeBytes(pair.photo)
          zeroizeBytes(pair.name)
        }
      }
    },
  }
}
