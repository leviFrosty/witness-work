import { MMKV } from 'react-native-mmkv'
import type { CheckpointStore } from '@/lib/serverAccount/continuity/types'

export const DEFAULT_MMKV_CHECKPOINT_STORE_ID = 'account-continuity-checkpoint'

export function mmkvCheckpointLockScope(
  id = DEFAULT_MMKV_CHECKPOINT_STORE_ID
): string {
  return `mmkv:${id}`
}

export function createMmkvCheckpointStore(
  id = DEFAULT_MMKV_CHECKPOINT_STORE_ID
): CheckpointStore {
  let store: MMKV | null = null
  const mmkv = () => (store ??= new MMKV({ id }))
  return {
    lockScope: mmkvCheckpointLockScope(id),
    read: async (key) => mmkv().getString(key) ?? null,
    write: async (key, value) => {
      mmkv().set(key, value)
    },
    remove: async (key) => {
      mmkv().delete(key)
    },
  }
}
