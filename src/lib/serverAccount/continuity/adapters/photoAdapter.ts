import { HttpError } from '@/lib/http/request'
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
import { historyPhotoKeys } from '@/lib/serverAccount/keyHistory'
import { isCloudSyncPhotoFilename } from '@/lib/syncTransport/imageNames'
import {
  openPhotoBytes,
  openPhotoName,
} from '@/lib/syncTransport/sealed/sealCrypto'
import {
  isSealedPhotoName,
  photoFilenameOf,
  sealedPhotoMiddle,
} from '@/lib/syncTransport/sealed/sealedFiles'
import {
  derivePhotoKeys,
  openPhoto,
  openPhotoMeta,
  type PhotoKeys,
  PhotoOpenError,
} from '@/lib/syncTransport/server/photoCrypto'
import {
  getSyncPhoto,
  listSyncPhotos,
  type SyncPhoto,
} from '@/lib/syncTransport/server/syncClient'

export type SyncPhotoReader = {
  list: (cursor: string | null) => Promise<{
    photos: SyncPhoto[]
    cursor: string | null
  }>
  get: (name: string, size?: number) => Promise<{ blob: Uint8Array }>
}

export type SealedPlatformPhotoInput = {
  sealedName: string
  revision: string
  modifiedAt: number
  blob: Uint8Array
}

export type LocalUnsyncedPhotoInput = {
  filename: string
  revision: string
  updatedAt: number
  bytes: Uint8Array
}

export type PhotoAdapterDeps = {
  reader?: SyncPhotoReader
  bearer?: (context: ContinuityAdapterContext) => BearerAccountOptions
  sealedPhotos?: (
    context: ContinuityAdapterContext
  ) => Promise<readonly SealedPlatformPhotoInput[]>
  localUnsyncedPhotos?: (
    context: ContinuityAdapterContext
  ) => Promise<readonly LocalUnsyncedPhotoInput[]>
  expectedAttachmentFilenames?: (
    context: ContinuityAdapterContext
  ) => Promise<readonly string[]>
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

function resolvePhotoReader(
  deps: PhotoAdapterDeps,
  context: ContinuityAdapterContext
): SyncPhotoReader | null {
  if (deps.reader) return deps.reader
  if (!deps.bearer) return null
  const options = deps.bearer(context)
  return {
    list: async (cursor) => {
      const page = await listSyncPhotos(options, cursor, {
        strictInventory: true,
      })
      return { photos: page.photos, cursor: page.cursor }
    },
    get: async (name, size) => {
      const result = await getSyncPhoto(options, name, size)
      return { blob: result.blob }
    },
  }
}

function matchPhotoKeys(
  current: PhotoKeys,
  older: readonly PhotoKeys[],
  meta: string,
  address: { accountId: string; name: string }
): {
  filename: string
  keys: PhotoKeys
  keySource: ContinuityKeySource
} | null {
  const fromCurrent = openPhotoMeta(
    current.photoKey,
    meta,
    address,
    current.nameKey,
    isCloudSyncPhotoFilename
  )
  if (fromCurrent) {
    return { filename: fromCurrent, keys: current, keySource: 'current' }
  }
  for (const candidate of older) {
    const filename = openPhotoMeta(
      candidate.photoKey,
      meta,
      address,
      candidate.nameKey,
      isCloudSyncPhotoFilename
    )
    if (filename) {
      return { filename, keys: candidate, keySource: 'history' }
    }
  }
  return null
}

function decodeSealedPhotoName(
  current: PhotoKeys,
  older: readonly PhotoKeys[],
  sealedName: string
): { middle: string; keys: PhotoKeys; keySource: ContinuityKeySource } | null {
  const token = isSealedPhotoName(sealedName)
    ? sealedPhotoMiddle(sealedName)
    : sealedName
  const currentMiddle = openPhotoName(current, token)
  if (currentMiddle) {
    return { middle: currentMiddle, keys: current, keySource: 'current' }
  }
  for (const candidate of older) {
    const middle = openPhotoName(candidate, token)
    if (middle) {
      return { middle, keys: candidate, keySource: 'history' }
    }
  }
  return null
}

export function createPhotoContinuityAdapter(
  deps: PhotoAdapterDeps
): ContinuityDomainAdapter {
  return {
    domain: 'photos',

    async capture(
      context: ContinuityAdapterContext
    ): Promise<ContinuityAdapterPage> {
      const currentKeys = derivePhotoKeys(context.accountKey)
      const olderKeys: PhotoKeys[] = historyPhotoKeys(context.keyHistory).map(
        ({ name, photo }) => ({ nameKey: name, photoKey: photo })
      )

      try {
        const items: ContinuityInventoryItem[] = []
        const seenRemoteFilenames = new Set<string>()
        for (const existing of context.existingItems) {
          if (existing.itemId.startsWith('photo:file:')) {
            seenRemoteFilenames.add(existing.itemId.slice('photo:file:'.length))
          } else if (existing.itemId.startsWith('photo:sealed:')) {
            seenRemoteFilenames.add(
              existing.itemId.slice('photo:sealed:'.length)
            )
          }
        }

        const reader = resolvePhotoReader(deps, context)
        const remoteCursor =
          context.cursor === '__local__' ? null : context.cursor
        const runRemote = reader !== null && context.cursor !== '__local__'

        if (runRemote) {
          const page = await reader.list(remoteCursor)
          for (const photo of page.photos) {
            const address = { accountId: context.accountId, name: photo.name }
            const matched = matchPhotoKeys(
              currentKeys,
              olderKeys,
              photo.meta,
              address
            )
            const revision = `sha:${photo.sha256}`

            let fetched: { blob: Uint8Array } | null = null
            try {
              fetched = await reader.get(photo.name, photo.size)
            } catch (error) {
              if (!isNotFoundError(error)) throw error
            }

            if (!fetched) {
              if (matched) {
                seenRemoteFilenames.add(matched.filename)
              }
              items.push({
                itemId: matched
                  ? `photo:file:${matched.filename}`
                  : `photo:opaque:${photo.name}`,
                domain: 'photos',
                kind: 'attachment',
                scope: 'remote',
                revision,
                revisionOrder: photo.createdAt,
                status: 'missing',
                contentDigest: null,
                ciphertextDigest: null,
                unreadableReason: 'not_found',
                keySource: 'none',
              })
              continue
            }

            const ciphertextDigest = localBytesDigest(
              'photo:cipher',
              fetched.blob
            )

            if (!matched) {
              items.push({
                itemId: `photo:opaque:${photo.name}`,
                domain: 'photos',
                kind: 'attachment',
                scope: 'remote',
                revision,
                revisionOrder: photo.createdAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: 'meta',
                keySource: 'none',
                sizeBytes: fetched.blob.length,
              })
              continue
            }

            seenRemoteFilenames.add(matched.filename)
            try {
              const plainBytes = await openPhoto(
                matched.keys.photoKey,
                fetched.blob,
                address
              )
              items.push({
                itemId: `photo:file:${matched.filename}`,
                domain: 'photos',
                kind: 'attachment',
                scope: 'remote',
                revision,
                revisionOrder: photo.createdAt,
                status: 'readable',
                contentDigest: localValueDigest('photo:bytes', {
                  filename: matched.filename,
                  bytesDigest: localBytesDigest('photo:raw', plainBytes),
                  length: plainBytes.length,
                }),
                ciphertextDigest,
                keySource: matched.keySource,
                sizeBytes: plainBytes.length,
              })
            } catch (error) {
              const reason: UnreadableReason =
                error instanceof PhotoOpenError ? error.problem : 'unknown'
              items.push({
                itemId: `photo:file:${matched.filename}`,
                domain: 'photos',
                kind: 'attachment',
                scope: 'remote',
                revision,
                revisionOrder: photo.createdAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: reason,
                keySource: 'none',
                sizeBytes: fetched.blob.length,
              })
            }
          }

          if (page.cursor !== null) {
            return { items, nextCursor: page.cursor, done: false }
          }

          if (
            deps.sealedPhotos ||
            deps.localUnsyncedPhotos ||
            deps.expectedAttachmentFilenames
          ) {
            return { items, nextCursor: '__local__', done: false }
          }
          return { items, nextCursor: null, done: true }
        }

        if (deps.sealedPhotos) {
          const sealed = await deps.sealedPhotos(context)
          for (const photo of sealed) {
            const ciphertextDigest = localBytesDigest(
              'photo:sealed:cipher',
              photo.blob
            )
            const matched = decodeSealedPhotoName(
              currentKeys,
              olderKeys,
              photo.sealedName
            )
            if (!matched) {
              items.push({
                itemId: `photo:sealed-opaque:${photo.sealedName}`,
                domain: 'photos',
                kind: 'attachment',
                scope: 'remote',
                revision: photo.revision,
                revisionOrder: photo.modifiedAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason: 'meta',
                keySource: 'none',
                sizeBytes: photo.blob.length,
              })
              continue
            }
            const logicalName = photoFilenameOf(matched.middle)
            seenRemoteFilenames.add(logicalName)
            try {
              const plainBytes = await openPhotoBytes(
                matched.keys,
                logicalName,
                photo.blob
              )
              items.push({
                itemId: `photo:sealed:${logicalName}`,
                domain: 'photos',
                kind: 'attachment',
                scope: 'remote',
                revision: photo.revision,
                revisionOrder: photo.modifiedAt,
                status: 'readable',
                contentDigest: localValueDigest('photo:bytes', {
                  filename: logicalName,
                  bytesDigest: localBytesDigest('photo:raw', plainBytes),
                  length: plainBytes.length,
                }),
                ciphertextDigest,
                keySource: matched.keySource,
                sizeBytes: plainBytes.length,
              })
            } catch (error) {
              items.push({
                itemId: `photo:sealed:${logicalName}`,
                domain: 'photos',
                kind: 'attachment',
                scope: 'remote',
                revision: photo.revision,
                revisionOrder: photo.modifiedAt,
                status: 'unreadable',
                contentDigest: null,
                ciphertextDigest,
                unreadableReason:
                  error instanceof PhotoOpenError ? error.problem : 'unknown',
                keySource: 'none',
                sizeBytes: photo.blob.length,
              })
            }
          }
        }

        const pendingFilenames = new Set<string>()
        if (deps.localUnsyncedPhotos) {
          const locals = await deps.localUnsyncedPhotos(context)
          for (const local of locals) {
            pendingFilenames.add(local.filename)
            items.push({
              itemId: `photo:local-unsynced:${local.filename}`,
              domain: 'photos',
              kind: 'attachment',
              scope: 'local_unsynced',
              revision: local.revision,
              revisionOrder: local.updatedAt,
              status: 'readable',
              contentDigest: localValueDigest('photo:local:bytes', {
                filename: local.filename,
                bytesDigest: localBytesDigest('photo:raw', local.bytes),
                length: local.bytes.length,
              }),
              ciphertextDigest: null,
              keySource: 'none',
              sizeBytes: local.bytes.length,
            })
          }
        }

        if (deps.expectedAttachmentFilenames) {
          const expected = await deps.expectedAttachmentFilenames(context)
          for (const filename of expected) {
            if (
              seenRemoteFilenames.has(filename) ||
              pendingFilenames.has(filename)
            )
              continue
            items.push({
              itemId: `photo:file:${filename}`,
              domain: 'photos',
              kind: 'attachment',
              scope: 'remote',
              revision: 'missing',
              revisionOrder: null,
              status: 'missing',
              contentDigest: null,
              ciphertextDigest: null,
              unreadableReason: 'not_found',
              keySource: 'none',
            })
          }
        }

        return { items, nextCursor: null, done: true }
      } finally {
        zeroizeBytes(currentKeys.photoKey)
        zeroizeBytes(currentKeys.nameKey)
        for (const pair of olderKeys) {
          zeroizeBytes(pair.photoKey)
          zeroizeBytes(pair.nameKey)
        }
      }
    },
  }
}
