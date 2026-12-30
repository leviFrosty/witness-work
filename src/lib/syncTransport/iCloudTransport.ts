import * as ICloudBridge from '../../../modules/icloud-bridge'
import type {
  BinaryFileInfo,
  SyncStorageUsage,
  SyncTransport,
} from '@/lib/syncTransport/types'
import { toICloudTransportError } from '@/lib/syncTransport/iCloudErrors'

const classified = <T>(operation: () => Promise<T>): Promise<T> =>
  operation().catch((error: unknown) => {
    throw toICloudTransportError(error)
  })

export type FakeICloudStorage = {
  syncDataBytes: number
  files: BinaryFileInfo[]
}

let fakeStorage: FakeICloudStorage | null = null
const fakeAvailabilityListeners = new Set<
  (event: { available: boolean }) => void
>()

export function setFakeICloudStorage(next: FakeICloudStorage | null): void {
  if (typeof __DEV__ === 'undefined' || !__DEV__) return
  fakeStorage = next
    ? {
        syncDataBytes: next.syncDataBytes,
        files: next.files.map((file) => ({ ...file })),
      }
    : null
  const available = iCloudTransport.isAvailable()
  fakeAvailabilityListeners.forEach((listener) => listener({ available }))
}

export const iCloudTransport: SyncTransport = {
  kind: 'icloud',
  writeConfirmsUpload: false,
  isAvailable: () => (fakeStorage ? true : ICloudBridge.isAvailable()),
  identityToken: () =>
    fakeStorage ? 'fake-icloud-account' : ICloudBridge.identityToken(),
  identityTokenMatches: (stored) =>
    fakeStorage
      ? stored === 'fake-icloud-account'
      : ICloudBridge.identityTokenMatches(stored),
  waitForInitialScan: (...args) =>
    fakeStorage
      ? Promise.resolve(true)
      : ICloudBridge.waitForInitialScan(...args),
  readFiles: (include) =>
    fakeStorage
      ? Promise.resolve({ files: [], pending: [] })
      : classified(() => ICloudBridge.readFiles(include)),
  write: (filename, json) =>
    fakeStorage
      ? Promise.resolve(Date.now())
      : classified(() => ICloudBridge.write(filename, json)),
  supportsUploadStatus: () => ICloudBridge.supportsUploadStatus(),
  uploadStatus: (filename) =>
    fakeStorage
      ? Promise.resolve({ uploaded: true, uploading: false, error: null })
      : ICloudBridge.uploadStatus(filename),
  deleteFile: (filename) =>
    fakeStorage
      ? Promise.resolve()
      : classified(() => ICloudBridge.deleteFile(filename)),
  deleteAll: () =>
    fakeStorage
      ? Promise.resolve()
      : classified(() => ICloudBridge.deleteAll()),
  writeBinary: (filename, sourcePath) =>
    fakeStorage
      ? Promise.resolve(Date.now())
      : classified(() => ICloudBridge.writeBinary(filename, sourcePath)),
  readBinary: (filename, destinationPath) =>
    fakeStorage
      ? Promise.resolve(Date.now())
      : classified(() => ICloudBridge.readBinary(filename, destinationPath)),
  listBinaryFiles: () =>
    fakeStorage
      ? Promise.resolve(fakeStorage.files.map((file) => ({ ...file })))
      : classified(() => ICloudBridge.listBinaryFiles()),
  storageUsage: async (): Promise<SyncStorageUsage | null> => {
    if (fakeStorage) {
      const photoBytes = fakeStorage.files.reduce(
        (sum, file) => sum + (file.size ?? 0),
        0
      )
      return {
        dataBytes: fakeStorage.syncDataBytes,
        photoBytes,
        photoCount: fakeStorage.files.length,
        photoLimit: null,
        account: null,
      }
    }
    const usage = await classified(() => ICloudBridge.storageUsage())
    if (!usage) return null
    return {
      dataBytes: usage.syncDataBytes,
      photoBytes: usage.photoBytes,
      photoCount: usage.photoCount,
      photoLimit: null,
      account: null,
    }
  },
  deleteBinaryFile: (filename) => {
    if (fakeStorage) {
      fakeStorage.files = fakeStorage.files.filter(
        (file) => file.filename !== filename
      )
      return Promise.resolve()
    }
    return classified(() => ICloudBridge.deleteBinaryFile(filename))
  },
  deleteAllBinaries: () => {
    if (fakeStorage) {
      fakeStorage.files = []
      return Promise.resolve()
    }
    return classified(() => ICloudBridge.deleteAllBinaries())
  },
  addRemoteChangeListener: (listener) =>
    ICloudBridge.addRemoteChangeListener(listener),
  addAvailabilityChangeListener: (listener) => {
    const sub = ICloudBridge.addAvailabilityChangeListener(listener)
    fakeAvailabilityListeners.add(listener)
    return {
      remove: () => {
        sub.remove()
        fakeAvailabilityListeners.delete(listener)
      },
    }
  },
}
