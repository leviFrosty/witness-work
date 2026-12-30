import { AppState, type AppStateStatus } from 'react-native'
import { isLocalOnly, onLocalOnly } from '@/lib/appUpdate/localOnly'
import { logger } from '@/lib/logger'
import {
  SyncTransportError,
  syncTransportErrorCode,
  type BinaryFileInfo,
  type SyncFile,
  type SyncRead,
  type SyncStorageUsage,
  type SyncTransport,
  type TransportSubscription,
} from '@/lib/syncTransport/types'
import {
  createDriveApi,
  type DriveApi,
  type DriveFile,
  type DriveFileTransfer,
} from '@/lib/syncTransport/googleDrive/driveApi'
import {
  addGoogleDriveAvailabilityListener,
  googleDriveAccessToken,
  googleDriveOrigin,
  isGoogleDriveConnected,
} from '@/lib/syncTransport/googleDrive/googleDriveAuth'
import { usePreferences } from '@/stores/preferences'
import { isValidImageFilename } from '@/lib/syncTransport/imageNames'

const JSON_PREFIX = 'witness-work'
const JSON_EXT = '.json'

export const isSyncJsonName = (name: string): boolean =>
  name.startsWith(JSON_PREFIX) &&
  name.endsWith(JSON_EXT) &&
  !name.includes('/') &&
  !name.includes('..')

export const POLL_INTERVAL_MS = 60_000

export const LISTING_REUSE_MS = 3_000

export const TRANSFER_TIMEOUT_MS = 90_000

const MAX_POLL_INTERVAL_MS = 10 * 60_000
const DOWNLOAD_CONCURRENCY = 4

const newestFirst = (a: DriveFile, b: DriveFile) =>
  b.modifiedAt - a.modifiedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function assertName(name: string, valid: (name: string) => boolean): void {
  if (!valid(name))
    throw new SyncTransportError('unknown', `Not a sync filename: ${name}`)
}

async function inBatches<T>(
  items: T[],
  size: number,
  run: (item: T) => Promise<void>
): Promise<void> {
  for (let i = 0; i < items.length; i += size)
    await Promise.all(items.slice(i, i + size).map(run))
}

async function withCancel<T>(
  run: () => Promise<T>,
  cancel: () => Promise<void>,
  what: string
): Promise<T> {
  if (isLocalOnly()) throw new SyncTransportError('network', 'Offline')
  const unsubscribe = onLocalOnly(() => void cancel().catch(() => {}))
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void cancel().catch(() => {})
  }, TRANSFER_TIMEOUT_MS)
  try {
    const result = await run()
    if (isLocalOnly()) throw new SyncTransportError('network', 'Offline')
    if (timedOut) throw new Error(`${what} timed out`)
    return result
  } catch (error) {
    throw timedOut ? new Error(`${what} timed out`) : error
  } finally {
    unsubscribe()
    clearTimeout(timer)
  }
}

const header = (headers: Record<string, string> | undefined, name: string) =>
  Object.entries(headers ?? {}).find(
    ([key]) => key.toLowerCase() === name
  )?.[1] ?? null

const fileSystem = () => import('expo-file-system/legacy')
const fileSystemTransfer: DriveFileTransfer = {
  async upload({ url, sourcePath, headers }) {
    const FileSystem = await fileSystem()
    const task = FileSystem.createUploadTask(url, sourcePath, {
      httpMethod: 'PUT',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers,
    })
    const result = await withCancel(
      () => task.uploadAsync(),
      () => task.cancelAsync(),
      'Drive upload'
    )
    if (!result) throw new Error('Drive upload cancelled')
    return {
      status: result.status,
      body: result.body,
      retryAfter: header(result.headers, 'retry-after'),
    }
  },
  async download({ url, destinationPath, headers }) {
    const FileSystem = await fileSystem()
    const partial = `${destinationPath}.part`
    try {
      const download = FileSystem.createDownloadResumable(url, partial, {
        headers,
      })
      const result = await withCancel(
        () => download.downloadAsync(),
        () => download.cancelAsync(),
        'Drive download'
      )
      if (!result) throw new Error('Drive download cancelled')
      if (result.status >= 200 && result.status < 300) {
        await FileSystem.deleteAsync(destinationPath, { idempotent: true })
        await FileSystem.moveAsync({ from: partial, to: destinationPath })
        return { status: result.status }
      }

      const body = await FileSystem.readAsStringAsync(partial).catch(
        () => undefined
      )
      return {
        status: result.status,
        body: body && body.length < 16_384 ? body : undefined,
        retryAfter: header(result.headers, 'retry-after'),
      }
    } finally {
      await FileSystem.deleteAsync(partial, { idempotent: true })
    }
  },
}

export function createGoogleDriveTransport(deps: {
  api: (account: string | null) => DriveApi
  isConnected: () => boolean
  accountToken: () => string | null
  addAvailabilityListener: typeof addGoogleDriveAvailabilityListener
  now?: () => number
  appState?: () => {
    current: AppStateStatus
    subscribe: (listener: (state: AppStateStatus) => void) => {
      remove: () => void
    }
  }
}): SyncTransport & {
  poll(): Promise<void>
} {
  let index: Map<string, DriveFile[]> | null = null

  const observed = new Map<string, DriveFile>()

  const announced = new Map<string, string>()

  const contents = new Map<string, string>()

  const queues = new Map<string, Promise<unknown>>()

  let cachedAccount: string | null = null

  let listedAt = 0

  let listing: { account: string | null; promise: Promise<void> } | null = null
  let shouldPoll: () => boolean = () => true
  const now = deps.now ?? Date.now

  type Op = { account: string | null; api: DriveApi }
  function begin(): Op {
    const account = deps.accountToken()
    return { account, api: deps.api(account) }
  }

  function forAccount(account: string | null): void {
    if (account === cachedAccount) return
    cachedAccount = account
    index = null
    listedAt = 0
    observed.clear()
    announced.clear()
    contents.clear()
  }

  const remoteListeners = new Set<(event: { modifiedAt: number }) => void>()
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let pollDelay = POLL_INTERVAL_MS
  let polling: Promise<void> | null = null
  let appStateSub: { remove: () => void } | null = null
  let availabilitySub: TransportSubscription | null = null

  function serialize<T>(name: string, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(name) ?? Promise.resolve()
    const next = previous.then(work, work)
    const settled = next.then(
      () => undefined,
      () => undefined
    )
    queues.set(name, settled)
    void settled.then(() => {
      if (queues.get(name) === settled) queues.delete(name)
    })
    return next
  }

  async function listNow(op: Op): Promise<void> {
    const next = new Map<string, DriveFile[]>()
    for (const file of await op.api.listFiles()) {
      const copies = next.get(file.name)
      if (copies) copies.push(file)
      else next.set(file.name, [file])
    }
    for (const copies of next.values()) copies.sort(newestFirst)

    if (op.account !== cachedAccount) return
    index = next
    listedAt = now()
    const live = new Set(
      [...next.values()].flatMap((copies) => copies.map((f) => f.id))
    )
    for (const id of [...contents.keys()])
      if (!live.has(id)) contents.delete(id)
  }

  async function list(
    op: Op,
    { fresh = false }: { fresh?: boolean } = {}
  ): Promise<Map<string, DriveFile[]>> {
    forAccount(op.account)
    if (!fresh && index && now() - listedAt < LISTING_REUSE_MS) return index
    if (!fresh && listing?.account === op.account) await listing.promise
    else {
      const promise = listNow(op)
      const entry = { account: op.account, promise }
      listing = entry
      try {
        await promise
      } finally {
        if (listing === entry) listing = null
      }
    }
    if (op.account !== cachedAccount || !index)
      throw new SyncTransportError('network', 'Drive listing lost')
    return index
  }

  const copiesOf = async (op: Op, name: string): Promise<DriveFile[]> => {
    forAccount(op.account)
    return ((index ?? (await list(op))).get(name) ?? []).slice()
  }

  function remember(file: DriveFile): void {
    index ??= new Map<string, DriveFile[]>()
    const copies = index.get(file.name) ?? []
    index.set(
      file.name,
      [file, ...copies.filter((copy) => copy.id !== file.id)].sort(newestFirst)
    )
  }

  function forgetCopies(name: string, ids: Set<string>): void {
    const copies = index?.get(name)
    if (!copies) return
    const kept = copies.filter((copy) => !ids.has(copy.id))
    if (kept.length) index!.set(name, kept)
    else index!.delete(name)
    for (const id of ids) contents.delete(id)
  }

  async function removeCopies(op: Op, name: string, copies: DriveFile[]) {
    const removed = new Set<string>()
    for (const copy of copies) {
      try {
        await op.api.deleteFile(copy.id)
        removed.add(copy.id)
      } catch (error) {
        logger.warn('[GoogleDrive] stale copy not deleted', { name, error })
      }
    }
    forgetCopies(name, removed)
  }

  async function deleteName(op: Op, name: string): Promise<void> {
    const copies = await copiesOf(op, name)
    for (const copy of copies) await op.api.deleteFile(copy.id)
    forgetCopies(name, new Set(copies.map((copy) => copy.id)))
    observed.delete(name)
  }

  function emitRemoteChange(modifiedAt: number): void {
    remoteListeners.forEach((listener) => listener({ modifiedAt }))
  }

  function unannouncedChanges(
    listing: Map<string, DriveFile[]>
  ): number | null {
    let newest: number | null = null
    for (const [name, copies] of listing) {
      if (!isSyncJsonName(name)) continue
      const current = copies[0]
      const seen = observed.get(name)
      if (seen && seen.id === current.id) continue
      if (seen && current.modifiedAt < seen.modifiedAt) continue
      if (announced.get(name) === current.id) continue
      announced.set(name, current.id)
      newest = Math.max(newest ?? 0, current.modifiedAt)
    }
    return newest
  }

  async function pollNow(): Promise<void> {
    if (!deps.isConnected() || !shouldPoll()) return
    let listing: Map<string, DriveFile[]>
    try {
      listing = await list(begin(), { fresh: true })
      pollDelay = POLL_INTERVAL_MS
    } catch (error) {
      pollDelay = Math.min(pollDelay * 2, MAX_POLL_INTERVAL_MS)
      logger.warn('[GoogleDrive] poll failed', error)
      return
    }
    const changedAt = unannouncedChanges(listing)
    if (changedAt !== null) emitRemoteChange(changedAt)
  }

  function poll(): Promise<void> {
    polling ??= pollNow().finally(() => {
      polling = null
    })
    return polling
  }

  const appState = () =>
    deps.appState?.() ?? {
      current: AppState.currentState,
      subscribe: (listener: (state: AppStateStatus) => void) =>
        AppState.addEventListener('change', listener),
    }

  function stopPolling(): void {
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = null
  }

  function schedulePoll(): void {
    stopPolling()
    if (!remoteListeners.size || !deps.isConnected()) return
    if (appState().current !== 'active') return
    pollTimer = setTimeout(() => {
      pollTimer = null
      void poll().finally(schedulePoll)
    }, pollDelay)
  }

  function startWatching(): void {
    if (appStateSub) return
    appStateSub = appState().subscribe((state) => {
      if (state === 'active') schedulePoll()
      else stopPolling()
    })
    availabilitySub = deps.addAvailabilityListener(() => schedulePoll())
    schedulePoll()
  }

  function stopWatching(): void {
    stopPolling()
    appStateSub?.remove()
    appStateSub = null
    availabilitySub?.remove()
    availabilitySub = null
  }

  return {
    kind: 'google-drive',
    writeConfirmsUpload: true,
    isAvailable: () => deps.isConnected(),
    identityToken: () => deps.accountToken(),
    identityTokenMatches: (stored) => {
      const current = deps.accountToken()
      return current === null ? null : current === stored
    },

    waitForInitialScan: async () => true,

    async readFiles(include, options): Promise<SyncRead> {
      const op = begin()
      const fresh = options?.fresh === true
      const wantedIn = (listing: Map<string, DriveFile[]>) =>
        [...listing.entries()]
          .filter(([name]) => isSyncJsonName(name) && include(name))
          .map(([, copies]) => copies[0])
      const files: SyncFile[] = []
      const pending: string[] = []

      const replaced: string[] = []
      const read = (wanted: DriveFile[], last: boolean) =>
        inBatches(wanted, DOWNLOAD_CONCURRENCY, async (file) => {
          try {
            let json = fresh ? undefined : contents.get(file.id)
            if (json === undefined) {
              json = await op.api.downloadText(file.id)
              contents.set(file.id, json)
            }
            files.push({
              filename: file.name,
              json,
              modifiedAt: file.modifiedAt,
            })
            observed.set(file.name, file)
          } catch (error) {
            if (!last && syncTransportErrorCode(error) === 'not-found') {
              replaced.push(file.name)
              return
            }
            logger.warn('[GoogleDrive] file not read', {
              name: file.name,
              error,
            })
            pending.push(file.name)

            announced.delete(file.name)
          }
        })
      await read(wantedIn(await list(op, { fresh })), false)
      if (replaced.length) {
        const names = new Set(replaced)
        await read(
          wantedIn(await list(op, { fresh: true })).filter((file) =>
            names.has(file.name)
          ),
          true
        )
      }
      files.sort((a, b) => a.filename.localeCompare(b.filename))
      return { files, pending }
    },

    write: async (filename, json) => {
      assertName(filename, isSyncJsonName)
      const op = begin()
      return serialize(filename, async () => {
        const previous = await copiesOf(op, filename)
        const created = await op.api.createJson(filename, json)
        contents.set(created.id, json)
        remember(created)
        observed.set(filename, created)
        await removeCopies(op, filename, previous)
        return created.modifiedAt
      })
    },

    supportsUploadStatus: () => false,
    uploadStatus: async () => null,

    deleteFile: async (filename) => {
      assertName(filename, isSyncJsonName)
      const op = begin()
      return serialize(filename, () => deleteName(op, filename))
    },

    async deleteAll() {
      const op = begin()
      const listing = await list(op)
      for (const name of listing.keys())
        if (isSyncJsonName(name))
          await serialize(name, () => deleteName(op, name))
    },

    writeBinary: async (filename, sourcePath) => {
      assertName(filename, isValidImageFilename)
      const op = begin()
      return serialize(filename, async () => {
        const [current, ...stale] = await copiesOf(op, filename)
        const upload = (existingId: string | null) =>
          op.api.uploadBinary({ existingId, name: filename, sourcePath })
        let uploaded: DriveFile
        try {
          uploaded = await upload(current?.id ?? null)
        } catch (error) {
          if (!current || syncTransportErrorCode(error) !== 'not-found')
            throw error
          forgetCopies(filename, new Set([current.id]))
          uploaded = await upload(null)
        }
        remember(uploaded)
        await removeCopies(op, filename, stale)
        return uploaded.modifiedAt
      })
    },

    async readBinary(filename, destinationPath) {
      assertName(filename, isValidImageFilename)
      const op = begin()
      const [current] = await copiesOf(op, filename)
      if (!current || current.size === 0)
        throw new SyncTransportError('not-found', `${filename} is not in Drive`)
      await op.api.downloadBinary(current.id, destinationPath)
      return current.modifiedAt
    },

    async listBinaryFiles(): Promise<BinaryFileInfo[]> {
      const listing = await list(begin())
      const files: BinaryFileInfo[] = []
      for (const [name, copies] of listing) {
        if (!isValidImageFilename(name) || copies[0].size === 0) continue
        files.push({
          filename: name,
          modifiedAt: copies[0].modifiedAt,
          ...(copies[0].size !== null && { size: copies[0].size }),
        })
      }
      return files
    },

    async storageUsage(): Promise<SyncStorageUsage | null> {
      if (!deps.isConnected()) return null
      const op = begin()
      const [listing, quota] = await Promise.all([
        list(op),
        op.api.storageQuota().catch(() => null),
      ])
      let dataBytes = 0
      let photoBytes = 0
      let photoCount = 0
      for (const [name, copies] of listing) {
        const bytes = copies.reduce((sum, copy) => sum + (copy.size ?? 0), 0)
        if (isSyncJsonName(name)) dataBytes += bytes
        else if (isValidImageFilename(name) && copies[0].size !== 0) {
          photoBytes += bytes
          photoCount += 1
        }
      }
      return {
        dataBytes,
        photoBytes,
        photoCount,
        photoLimit: null,
        account: quota ? { used: quota.usage, limit: quota.limit } : null,
      }
    },

    deleteBinaryFile: async (filename) => {
      assertName(filename, isValidImageFilename)
      const op = begin()
      return serialize(filename, () => deleteName(op, filename))
    },

    async deleteAllBinaries() {
      const op = begin()
      const listing = await list(op)
      for (const name of listing.keys())
        if (isValidImageFilename(name))
          await serialize(name, () => deleteName(op, name))
    },

    addRemoteChangeListener(listener) {
      remoteListeners.add(listener)
      startWatching()
      return {
        remove: () => {
          remoteListeners.delete(listener)
          if (!remoteListeners.size) stopWatching()
        },
      }
    },

    addAvailabilityChangeListener: (listener) =>
      deps.addAvailabilityListener(listener),

    setShouldPoll(next) {
      shouldPoll = next
    },

    poll,
  }
}

export const googleDriveTransport = createGoogleDriveTransport({
  api: (account) =>
    createDriveApi({
      origin: googleDriveOrigin(),
      getToken: (options) => googleDriveAccessToken({ ...options, account }),
      transfer: fileSystemTransfer,
    }),
  isConnected: isGoogleDriveConnected,
  accountToken: () => usePreferences.getState().googleDriveAccountId,
  addAvailabilityListener: addGoogleDriveAvailabilityListener,
})
