import type { StateCreator, StoreMutatorIdentifier } from 'zustand'
import {
  persist as zustandPersist,
  type PersistOptions,
} from 'zustand/middleware'

type Persist = <
  T,
  Mps extends [StoreMutatorIdentifier, unknown][] = [],
  Mcs extends [StoreMutatorIdentifier, unknown][] = [],
  U = T,
>(
  initializer: StateCreator<T, [...Mps, ['zustand/persist', unknown]], Mcs>,
  options: PersistOptions<T, U> &
    Required<Pick<PersistOptions<T, U>, 'migrate'>>
) => StateCreator<T, Mps, [['zustand/persist', U], ...Mcs]>

type PendingWrite = () => void

const isVitest = () =>
  typeof process !== 'undefined' && Boolean(process.env?.VITEST)

let deferOverride: boolean | undefined
let appActive = true

export function setDeferredPersistForTesting(enabled: boolean | undefined) {
  deferOverride = enabled
  appActive = true
}

export function setPersistedAppActive(active: boolean) {
  appActive = active
  if (!active) flushPersistedStores()
}

const shouldDeferWrites = () => {
  if (deferOverride !== undefined) return deferOverride && appActive
  if (isVitest()) return false
  return appActive
}

const pendingWrites = new Map<string, PendingWrite>()
let flushFrame: number | undefined
let flushTimer: ReturnType<typeof setTimeout> | undefined
let lifecycleAttached = false

const clearScheduledFlush = () => {
  if (flushFrame !== undefined && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(flushFrame)
  }
  flushFrame = undefined
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer)
  }
  flushTimer = undefined
}

const flushKey = (key: string) => {
  const write = pendingWrites.get(key)
  if (!write) return
  pendingWrites.delete(key)
  if (pendingWrites.size === 0) clearScheduledFlush()
  write()
}

export function flushPersistedStores() {
  clearScheduledFlush()
  if (pendingWrites.size === 0) return
  const entries = [...pendingWrites.values()]
  pendingWrites.clear()
  for (const write of entries) {
    try {
      write()
    } catch {}
  }
}

export function cancelPendingPersistedWrites() {
  clearScheduledFlush()
  pendingWrites.clear()
}

const ensureLifecycleFlush = () => {
  if (lifecycleAttached) return
  lifecycleAttached = true
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPersistedStores()
    })
  }
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('pagehide', flushPersistedStores)
  }
}

const scheduleFlush = () => {
  ensureLifecycleFlush()
  if (flushTimer !== undefined || flushFrame !== undefined) return
  const runAfterFrame = () => {
    flushFrame = undefined
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer)
    }
    flushTimer = setTimeout(flushPersistedStores, 0)
  }
  if (typeof requestAnimationFrame === 'function') {
    flushFrame = requestAnimationFrame(runAfterFrame)
    flushTimer = setTimeout(flushPersistedStores, 50)
  } else {
    flushTimer = setTimeout(flushPersistedStores, 0)
  }
}

export const keepPersistedState = <U>(persistedState: unknown) =>
  persistedState as U

export const persist: Persist = (initializer, options) =>
  zustandPersist(initializer, keepUnloadedData(options))

function keepUnloadedData<T, U>(
  options: PersistOptions<T, U> &
    Required<Pick<PersistOptions<T, U>, 'migrate'>>
): PersistOptions<T, U> {
  const { name, storage, migrate } = options
  if (!storage) return options
  const version = options.version ?? 0
  const merge =
    options.merge ??
    ((persisted: unknown, current: T) => ({
      ...current,
      ...(persisted as Partial<T>),
    }))

  let hydration: 'loading' | 'loaded' | 'kept' = 'loaded'
  let reported = false

  const keep = (reason: string, details: Record<string, unknown> = {}) => {
    hydration = 'kept'
    if (reported) return
    reported = true

    void import('@/lib/errorTracking')
      .then(({ errorTracking }) =>
        errorTracking.captureException(
          new Error(`Kept the saved ${name} store: ${reason}`),
          { storageKey: name, reason, version, ...details }
        )
      )
      .catch(() => {})
  }

  return {
    ...options,
    storage: {
      getItem: (key) => {
        flushKey(key)
        return storage.getItem(key)
      },
      setItem: (key, value) => {
        if (hydration !== 'loaded') return undefined
        if (!shouldDeferWrites()) {
          pendingWrites.delete(key)
          return storage.setItem(key, value)
        }
        pendingWrites.set(key, () => {
          void storage.setItem(key, value)
        })
        scheduleFlush()
        return undefined
      },
      removeItem: (key) => {
        pendingWrites.delete(key)
        if (pendingWrites.size === 0) clearScheduledFlush()
        return storage.removeItem(key)
      },
    },
    migrate: (persistedState, savedVersion) => {
      if (savedVersion <= version) return migrate(persistedState, savedVersion)
      keep('saved by a newer version', { savedVersion })
      return persistedState as U
    },
    merge: (persistedState, current) => {
      const merged = merge(persistedState, current)
      if (hydration === 'loading') hydration = 'loaded'
      return merged
    },
    onRehydrateStorage: (state) => {
      hydration = 'loading'
      const after = options.onRehydrateStorage?.(state)
      return (hydrated, error) => {
        if (error !== undefined) {
          keep('could not be loaded', {
            errorName: error instanceof Error ? error.name : typeof error,
          })
        }
        after?.(hydrated, error)
      }
    },
  }
}
