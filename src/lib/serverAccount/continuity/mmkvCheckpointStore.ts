import { MMKV } from 'react-native-mmkv'
import type { CheckpointStore } from '@/lib/serverAccount/continuity/types'

export function createMmkvCheckpointStore(
  id = 'account-continuity-checkpoint'
): CheckpointStore {
  let store: MMKV | null = null
  const mmkv = () => (store ??= new MMKV({ id }))
  return {
    read: async (key) => mmkv().getString(key) ?? null,
    write: async (key, value) => {
      mmkv().set(key, value)
    },
    remove: async (key) => {
      mmkv().delete(key)
    },
  }
}
