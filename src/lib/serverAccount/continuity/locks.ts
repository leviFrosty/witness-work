import {
  accountStickyStorageKey,
  checkpointStorageKey,
} from '@/lib/serverAccount/continuity/checkpoint'
import type {
  CheckpointStore,
  CheckpointStoreLockScope,
} from '@/lib/serverAccount/continuity/types'

export type KeyedAsyncLock = {
  withLock: <T>(key: string, run: () => Promise<T>) => Promise<T>
  withLocks: <T>(keys: readonly string[], run: () => Promise<T>) => Promise<T>
  isIdle: () => boolean
  size: () => number
}

export function createKeyedAsyncLock(
  options: { onIdle?: () => void } = {}
): KeyedAsyncLock {
  const locks = new Map<string, Promise<void>>()

  async function withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    locks.set(key, tail)
    await previous
    try {
      return await run()
    } finally {
      release()
      if (locks.get(key) === tail) {
        locks.delete(key)
        if (locks.size === 0) {
          options.onIdle?.()
        }
      }
    }
  }

  function withLocks<T>(
    keys: readonly string[],
    run: () => Promise<T>
  ): Promise<T> {
    const uniqueSortedKeys = [...new Set(keys)].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    )
    const acquire = (index: number): Promise<T> => {
      if (index >= uniqueSortedKeys.length) {
        return Promise.resolve().then(run)
      }
      return withLock(uniqueSortedKeys[index], () => acquire(index + 1))
    }
    return acquire(0)
  }

  return {
    withLock,
    withLocks,
    isIdle: () => locks.size === 0,
    size: () => locks.size,
  }
}

type RuntimeStoreLockBucket = {
  attemptLocks: KeyedAsyncLock
  accountStickyLocks: KeyedAsyncLock
}

const objectScopedLocks = new WeakMap<object, RuntimeStoreLockBucket>()
const stringScopedLocks = new Map<string, RuntimeStoreLockBucket>()

export function resolveCheckpointStoreLockScope(
  store: CheckpointStore
): CheckpointStoreLockScope {
  let current: unknown = store
  const visited = new Set<object>()
  while (typeof current === 'object' && current !== null) {
    if (visited.has(current)) break
    visited.add(current)
    const candidate = (current as { lockScope?: unknown }).lockScope
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate
    }
    if (typeof candidate === 'object' && candidate !== null) {
      current = candidate
      continue
    }
    return current
  }
  return store
}

function getOrCreateLockBucket(
  scope: CheckpointStoreLockScope
): RuntimeStoreLockBucket {
  if (typeof scope === 'string') {
    const scopeKey = scope
    const existing = stringScopedLocks.get(scopeKey)
    if (existing) return existing
    const bucket: RuntimeStoreLockBucket = {
      attemptLocks: createKeyedAsyncLock({ onIdle: pruneIfIdle }),
      accountStickyLocks: createKeyedAsyncLock({ onIdle: pruneIfIdle }),
    }
    function pruneIfIdle() {
      if (
        stringScopedLocks.get(scopeKey) === bucket &&
        bucket.attemptLocks.isIdle() &&
        bucket.accountStickyLocks.isIdle()
      ) {
        stringScopedLocks.delete(scopeKey)
      }
    }
    stringScopedLocks.set(scopeKey, bucket)
    return bucket
  }

  const existing = objectScopedLocks.get(scope)
  if (existing) return existing
  const bucket: RuntimeStoreLockBucket = {
    attemptLocks: createKeyedAsyncLock(),
    accountStickyLocks: createKeyedAsyncLock(),
  }
  objectScopedLocks.set(scope, bucket)
  return bucket
}

export type ContinuityCheckpointLockManager = {
  withAttemptLock: <T>(
    accountId: string,
    attemptId: string,
    run: () => Promise<T>
  ) => Promise<T>
  withAttemptLocks: <T>(
    accountId: string,
    attemptIds: readonly string[],
    run: () => Promise<T>
  ) => Promise<T>
  withAccountStickyLock: <T>(
    accountId: string,
    run: () => Promise<T>
  ) => Promise<T>
}

export function getContinuityCheckpointLocks(
  store: CheckpointStore
): ContinuityCheckpointLockManager {
  const scope = resolveCheckpointStoreLockScope(store)

  return {
    withAttemptLock<T>(
      accountId: string,
      attemptId: string,
      run: () => Promise<T>
    ): Promise<T> {
      const lockKey = checkpointStorageKey(accountId, attemptId)
      return getOrCreateLockBucket(scope).attemptLocks.withLock(lockKey, run)
    },

    withAttemptLocks<T>(
      accountId: string,
      attemptIds: readonly string[],
      run: () => Promise<T>
    ): Promise<T> {
      if (attemptIds.length === 0) {
        return Promise.resolve().then(run)
      }
      const lockKeys = attemptIds.map((attemptId) =>
        checkpointStorageKey(accountId, attemptId)
      )
      return getOrCreateLockBucket(scope).attemptLocks.withLocks(lockKeys, run)
    },

    withAccountStickyLock<T>(
      accountId: string,
      run: () => Promise<T>
    ): Promise<T> {
      const lockKey = accountStickyStorageKey(accountId)
      return getOrCreateLockBucket(scope).accountStickyLocks.withLock(
        lockKey,
        run
      )
    },
  }
}
