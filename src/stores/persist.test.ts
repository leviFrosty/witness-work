import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { createJSONStorage } from 'zustand/middleware'

vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: vi.fn(), addBreadcrumb: vi.fn() },
}))

import {
  cancelPendingPersistedWrites,
  flushPersistedStores,
  keepPersistedState,
  persist,
  setDeferredPersistForTesting,
  setPersistedAppActive,
} from '@/stores/persist'

type Counter = { count: number; inc: () => void }

describe('deferred persist writes', () => {
  const disk = new Map<string, string>()
  const setItemSpy = vi.fn((key: string, value: string) => {
    disk.set(key, value)
  })

  const createCounter = (name = 'counter') =>
    create<Counter>()(
      persist<Counter, [], [], Pick<Counter, 'count'>>(
        (set) => ({
          count: 0,
          inc: () => set((state) => ({ count: state.count + 1 })),
        }),
        {
          name,
          version: 1,
          migrate: keepPersistedState,
          partialize: ({ count }) => ({ count }),
          storage: createJSONStorage(() => ({
            getItem: (key) => disk.get(key) ?? null,
            setItem: setItemSpy,
            removeItem: (key) => void disk.delete(key),
          })),
        }
      )
    )

  beforeEach(() => {
    vi.useFakeTimers()
    disk.clear()
    setItemSpy.mockClear()
    setDeferredPersistForTesting(true)
  })

  afterEach(() => {
    cancelPendingPersistedWrites()
    setDeferredPersistForTesting(undefined)
    vi.useRealTimers()
  })

  it('defers serialization off setState and coalesces bursts into one write', () => {
    const store = createCounter()
    store.getState().inc()
    store.getState().inc()
    store.getState().inc()

    expect(setItemSpy).not.toHaveBeenCalled()
    expect(disk.has('counter')).toBe(false)

    vi.advanceTimersByTime(60)
    expect(setItemSpy).toHaveBeenCalledTimes(1)
    expect(JSON.parse(disk.get('counter')!).state.count).toBe(3)
  })

  it('flushes synchronously when app leaves active state', () => {
    const store = createCounter()
    store.getState().inc()
    expect(setItemSpy).not.toHaveBeenCalled()

    setPersistedAppActive(false)
    expect(setItemSpy).toHaveBeenCalledTimes(1)
    expect(JSON.parse(disk.get('counter')!).state.count).toBe(1)
  })

  it('flushes synchronously before reading the same key back via getItem', () => {
    const store = createCounter()
    store.getState().inc()
    expect(setItemSpy).not.toHaveBeenCalled()

    const persisted = store.persist.getOptions().storage?.getItem('counter')
    expect(setItemSpy).toHaveBeenCalledTimes(1)
    expect(persisted).toEqual({ state: { count: 1 }, version: 1 })
  })

  it('cancels pending writes when clearStorage removes the key', () => {
    const store = createCounter()
    store.getState().inc()
    store.persist.clearStorage()

    vi.advanceTimersByTime(100)
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(disk.has('counter')).toBe(false)
  })

  it('writes synchronously once backgrounded', () => {
    const store = createCounter('bg-counter')
    setPersistedAppActive(false)
    store.getState().inc()
    expect(setItemSpy).toHaveBeenCalledTimes(1)
    expect(JSON.parse(disk.get('bg-counter')!).state.count).toBe(1)
    setPersistedAppActive(true)
    flushPersistedStores()
  })
})
