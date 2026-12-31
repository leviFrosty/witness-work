import {
  DEFAULT_MMKV_CHECKPOINT_STORE_ID,
  mmkvCheckpointLockScope,
} from '@/lib/serverAccount/continuity/checkpointNamespace'
import type { CheckpointStore } from '@/lib/serverAccount/continuity/types'
import { webStorageBoot, type WebStorageBoot } from '@/lib/webStorage/boot'
import {
  DurableStoreError,
  type DurableStoreErrorCode,
  type StoreDatabase,
} from '@/lib/webStorage/storeDatabase'
import { webStores } from '@/lib/webStorage/webStores'

export { DEFAULT_MMKV_CHECKPOINT_STORE_ID, mmkvCheckpointLockScope }

export type WebCheckpointStoreErrorCode = DurableStoreErrorCode

export class WebCheckpointStoreError extends Error {
  constructor(
    readonly code: WebCheckpointStoreErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options)
    this.name = 'WebCheckpointStoreError'
  }
}

export type WebMmkvCheckpointStore = CheckpointStore & {
  readonly lockScope: string
}

export type WebMmkvCheckpointStoreOptions = {
  id?: string
  stores: Pick<
    StoreDatabase,
    | 'markDurableNamespace'
    | 'durableReadString'
    | 'durableWriteString'
    | 'durableRemoveString'
  >
  isActiveWriter: WebStorageBoot['isActiveWriter']
  writerEpoch?: WebStorageBoot['writerEpoch']
}

const mapError = (
  error: unknown,
  fallback: 'writeFailed' | 'readFailed'
): WebCheckpointStoreError => {
  if (error instanceof WebCheckpointStoreError) return error
  if (error instanceof DurableStoreError) {
    return new WebCheckpointStoreError(error.code, error.message, {
      cause: error.cause ?? error,
    })
  }
  return new WebCheckpointStoreError(
    fallback,
    'Web checkpoint persistence operation failed',
    { cause: error }
  )
}

export function createWebMmkvCheckpointStore(
  options: WebMmkvCheckpointStoreOptions
): WebMmkvCheckpointStore {
  const id = options.id ?? DEFAULT_MMKV_CHECKPOINT_STORE_ID
  if (typeof id !== 'string' || id.length === 0) {
    throw new WebCheckpointStoreError(
      'invalidArgument',
      'Checkpoint store id must be a non-empty string'
    )
  }

  options.stores.markDurableNamespace(id)

  const opOptions = {
    isActiveWriter: options.isActiveWriter,
    writerEpoch: options.writerEpoch,
  }

  return Object.freeze({
    lockScope: mmkvCheckpointLockScope(id),
    read: async (key: string): Promise<string | null> => {
      try {
        return await options.stores.durableReadString(id, key, opOptions)
      } catch (error) {
        throw mapError(error, 'readFailed')
      }
    },
    write: async (key: string, value: string): Promise<void> => {
      try {
        await options.stores.durableWriteString(id, key, value, opOptions)
      } catch (error) {
        throw mapError(error, 'writeFailed')
      }
    },
    remove: async (key: string): Promise<void> => {
      try {
        await options.stores.durableRemoveString(id, key, opOptions)
      } catch (error) {
        throw mapError(error, 'writeFailed')
      }
    },
  })
}

export function createMmkvCheckpointStore(
  id = DEFAULT_MMKV_CHECKPOINT_STORE_ID
): WebMmkvCheckpointStore {
  return createWebMmkvCheckpointStore({
    id,
    stores: webStores,
    isActiveWriter: webStorageBoot.isActiveWriter,
    writerEpoch: webStorageBoot.writerEpoch,
  })
}
