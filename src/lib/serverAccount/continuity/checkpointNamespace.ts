export const DEFAULT_MMKV_CHECKPOINT_STORE_ID = 'account-continuity-checkpoint'

export const mmkvCheckpointLockScope = (
  id = DEFAULT_MMKV_CHECKPOINT_STORE_ID
) => `mmkv:${id}`
