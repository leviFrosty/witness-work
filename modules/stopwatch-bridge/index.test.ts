import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  platform: 'android',
  native: null as Record<string, unknown> | null,
  persisted: new Map<string, string>(),
  foregroundListeners: new Set<(state: string) => void>(),
  storageInstances: 0,
}))

vi.mock('expo-modules-core', () => ({
  Platform: {
    get OS() {
      return runtime.platform
    },
  },
  requireOptionalNativeModule: () => runtime.native,
}))

vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      runtime.foregroundListeners.add(listener)
      return { remove: () => runtime.foregroundListeners.delete(listener) }
    },
  },
}))

vi.mock('react-native-mmkv', () => ({
  MMKV: class {
    constructor() {
      runtime.storageInstances += 1
    }
    getString(key: string) {
      return runtime.persisted.get(key)
    }
    set(key: string, value: string) {
      runtime.persisted.set(key, value)
    }
    delete(key: string) {
      runtime.persisted.delete(key)
    }
  },
}))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(100_000)
  runtime.platform = 'android'
  runtime.native = null
  runtime.persisted.clear()
  runtime.foregroundListeners.clear()
  runtime.storageInstances = 0
})

afterEach(() => vi.useRealTimers())

describe('Android stopwatch', () => {
  it('is available without an iOS native module or Live Activities', async () => {
    const stopwatch = await import('./index')
    expect(stopwatch.isAvailable()).toBe(true)
    expect(stopwatch.areLiveActivitiesEnabled()).toBe(false)
  })

  it('keeps time in storage on the web, which has no native module', async () => {
    runtime.platform = 'web'
    const stopwatch = await import('./index')
    expect(stopwatch.isAvailable()).toBe(true)
    expect(stopwatch.areLiveActivitiesEnabled()).toBe(false)
    await stopwatch.start()
    vi.setSystemTime(104_000)
    expect((await stopwatch.pause()).accumulatedMs).toBe(4_000)
  })

  it('accumulates running segments across pause, resume and stop', async () => {
    const stopwatch = await import('./index')
    expect(await stopwatch.start()).toMatchObject({
      isRunning: true,
      startedAt: 100,
      accumulatedMs: 0,
    })
    vi.setSystemTime(110_500)
    expect(await stopwatch.pause()).toMatchObject({
      isRunning: false,
      startedAt: null,
      accumulatedMs: 10_500,
    })
    vi.setSystemTime(120_000)
    expect(await stopwatch.resume()).toMatchObject({
      isRunning: true,
      startedAt: 120,
      accumulatedMs: 10_500,
    })
    vi.setSystemTime(125_000)
    expect(await stopwatch.stop()).toMatchObject({
      isRunning: false,
      accumulatedMs: 15_500,
    })
    expect(stopwatch.getState().accumulatedMs).toBe(15_500)
  })

  it('does not restart an active segment or accrue time while paused', async () => {
    const stopwatch = await import('./index')
    const started = await stopwatch.start()
    vi.setSystemTime(105_000)
    expect(await stopwatch.start()).toEqual(started)
    expect(await stopwatch.resume()).toEqual(started)
    const paused = await stopwatch.pause()
    expect(paused.accumulatedMs).toBe(5_000)
    vi.setSystemTime(200_000)
    expect(await stopwatch.pause()).toEqual(paused)
    expect(await stopwatch.stop()).toEqual(paused)
  })

  it('restores a running timer after process restart without background ticks', async () => {
    let stopwatch = await import('./index')
    await stopwatch.start()
    vi.resetModules()
    vi.setSystemTime(3_700_000)
    stopwatch = await import('./index')
    expect(stopwatch.getState()).toMatchObject({
      isRunning: true,
      startedAt: 100,
    })
    expect((await stopwatch.pause()).accumulatedMs).toBe(3_600_000)
    await stopwatch.reset()
    vi.resetModules()
    stopwatch = await import('./index')
    expect(stopwatch.getState()).toEqual({
      isRunning: false,
      startedAt: null,
      accumulatedMs: 0,
      updatedAt: 3_700,
    })
  })

  it('adjusts elapsed time while idle, running, and paused', async () => {
    const stopwatch = await import('./index')
    expect(await stopwatch.setElapsed(8 * 60_000, true)).toEqual({
      isRunning: true,
      startedAt: 100,
      accumulatedMs: 8 * 60_000,
      updatedAt: 100,
    })
    vi.setSystemTime(130_000)
    expect(await stopwatch.setElapsed(15 * 60_000)).toEqual({
      isRunning: true,
      startedAt: 130,
      accumulatedMs: 15 * 60_000,
      updatedAt: 130,
    })
    vi.setSystemTime(140_000)
    expect((await stopwatch.pause()).accumulatedMs).toBe(15 * 60_000 + 10_000)
    expect(await stopwatch.setElapsed(10 * 60_000)).toEqual({
      isRunning: false,
      startedAt: null,
      accumulatedMs: 10 * 60_000,
      updatedAt: 140,
    })
    expect((await stopwatch.setElapsed(-500)).accumulatedMs).toBe(0)
  })

  it('clamps elapsed time if the clock moves backward', async () => {
    const stopwatch = await import('./index')
    await stopwatch.start()
    vi.setSystemTime(90_000)
    expect((await stopwatch.pause()).accumulatedMs).toBe(0)
    vi.setSystemTime(110_000)
    await stopwatch.resume()
    vi.setSystemTime(115_000)
    expect((await stopwatch.stop()).accumulatedMs).toBe(5_000)
  })

  it.each(['invalid JSON', '{"isRunning":true}'])(
    'can start again when persisted data is damaged: %s',
    async (encoded) => {
      let stopwatch = await import('./index')
      await stopwatch.start()
      for (const key of runtime.persisted.keys()) {
        runtime.persisted.set(key, encoded)
      }
      vi.resetModules()
      stopwatch = await import('./index')
      expect(stopwatch.getState().isRunning).toBe(false)
      expect((await stopwatch.start()).isRunning).toBe(true)
    }
  )

  it('notifies active subscribers on commands and foreground, then unsubscribes', async () => {
    const stopwatch = await import('./index')
    const listener = vi.fn()
    const otherListener = vi.fn()
    const subscription = stopwatch.onStateChange(listener)
    const otherSubscription = stopwatch.onStateChange(otherListener)
    const started = await stopwatch.start()
    expect(listener).toHaveBeenLastCalledWith(started)
    expect(otherListener).toHaveBeenLastCalledWith(started)
    subscription.remove()
    vi.setSystemTime(105_000)
    const paused = await stopwatch.pause()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(otherListener).toHaveBeenLastCalledWith(paused)
    for (const foreground of runtime.foregroundListeners) foreground('active')
    expect(otherListener).toHaveBeenCalledTimes(3)
    otherSubscription.remove()
    expect(runtime.foregroundListeners.size).toBe(0)
    await stopwatch.reset()
    expect(otherListener).toHaveBeenCalledTimes(3)
  })
})

describe('Android stopwatch with the native store', () => {
  const nativeStore = () => {
    let state = {
      startedAt: null as number | null,
      accumulatedMs: 0,
      isRunning: false,
      updatedAt: 0,
    }
    const listeners = new Set<(next: typeof state) => void>()
    const set = async (next: typeof state) => {
      state = next
      listeners.forEach((listener) => listener(state))
      return state
    }
    return {
      getState: vi.fn(() => state),
      areLiveActivitiesEnabled: vi.fn(() => false),
      start: vi.fn(() =>
        set({ ...state, isRunning: true, startedAt: 100, updatedAt: 100 })
      ),
      pause: vi.fn(() =>
        set({ ...state, isRunning: false, startedAt: null, updatedAt: 110 })
      ),
      resume: vi.fn(() => set(state)),
      stop: vi.fn(() => set(state)),
      reset: vi.fn(() => set({ ...state, accumulatedMs: 0 })),
      setElapsed: vi.fn((elapsedMs: number, startRunning: boolean) =>
        set({
          startedAt: state.isRunning || startRunning ? 100 : null,
          accumulatedMs: Math.max(0, elapsedMs),
          isRunning: state.isRunning || startRunning,
          updatedAt: 100,
        })
      ),
      importLegacyState: vi.fn((json: string) => {
        state = JSON.parse(json)
        return true
      }),
      addListener: vi.fn(
        (_event: string, listener: (next: typeof state) => void) => {
          listeners.add(listener)
          return { remove: () => listeners.delete(listener) }
        }
      ),
    }
  }

  it('delegates to the store the watch also changes', async () => {
    const native = nativeStore()
    runtime.native = native
    const stopwatch = await import('./index')
    expect(stopwatch.isAvailable()).toBe(true)
    expect((await stopwatch.start()).isRunning).toBe(true)
    expect(native.start).toHaveBeenCalledOnce()
    expect(native.importLegacyState).not.toHaveBeenCalled()
    expect(runtime.persisted.size).toBe(0)
  })

  it('takes over a running timer the MMKV fallback kept, once', async () => {
    const legacy = {
      startedAt: 90,
      accumulatedMs: 5_000,
      isRunning: true,
      updatedAt: 90,
    }
    runtime.persisted.set('state', JSON.stringify(legacy))
    const native = nativeStore()
    runtime.native = native
    const stopwatch = await import('./index')
    expect(stopwatch.getState()).toEqual(legacy)
    expect(runtime.persisted.has('state')).toBe(false)
    stopwatch.getState()
    await stopwatch.pause()
    expect(native.importLegacyState).toHaveBeenCalledOnce()
  })

  it('re-reads the store on foreground for changes the watch made', async () => {
    const native = nativeStore()
    runtime.native = native
    const stopwatch = await import('./index')
    const listener = vi.fn()
    const subscription = stopwatch.onStateChange(listener)
    await stopwatch.start()
    expect(listener).toHaveBeenCalledTimes(1)
    for (const foreground of runtime.foregroundListeners) foreground('active')
    expect(listener).toHaveBeenCalledTimes(2)
    subscription.remove()
    expect(runtime.foregroundListeners.size).toBe(0)
  })
})

describe('iOS stopwatch', () => {
  it('preserves the unavailable state when the native module is absent', async () => {
    runtime.platform = 'ios'
    const stopwatch = await import('./index')
    expect(stopwatch.isAvailable()).toBe(false)
    expect(stopwatch.areLiveActivitiesEnabled()).toBe(false)
    expect((await stopwatch.start()).isRunning).toBe(false)
    expect(runtime.storageInstances).toBe(0)
  })

  it('continues delegating state, commands and Live Activities to the native module', async () => {
    runtime.platform = 'ios'
    const state = {
      startedAt: 80,
      accumulatedMs: 5_000,
      isRunning: true,
      updatedAt: 80,
    }
    const remove = vi.fn()
    const native = {
      getState: vi.fn(() => state),
      areLiveActivitiesEnabled: vi.fn(() => true),
      start: vi.fn(async () => state),
      pause: vi.fn(async () => state),
      resume: vi.fn(async () => state),
      stop: vi.fn(async () => state),
      reset: vi.fn(async () => state),
      setElapsed: vi.fn(async () => state),
      addListener: vi.fn(() => ({ remove })),
    }
    runtime.native = native
    const stopwatch = await import('./index')
    expect(stopwatch.isAvailable()).toBe(true)
    expect(stopwatch.getState()).toBe(state)
    expect(stopwatch.areLiveActivitiesEnabled()).toBe(true)
    for (const command of [
      'start',
      'pause',
      'resume',
      'stop',
      'reset',
    ] as const) {
      expect(await stopwatch[command]()).toBe(state)
      expect(native[command]).toHaveBeenCalledOnce()
    }
    expect(await stopwatch.setElapsed(480_000, true)).toBe(state)
    expect(native.setElapsed).toHaveBeenCalledWith(480_000, true)
    const listener = vi.fn()
    stopwatch.onStateChange(listener).remove()
    expect(native.addListener).toHaveBeenCalledWith('onStateChange', listener)
    expect(remove).toHaveBeenCalledOnce()
    expect(runtime.storageInstances).toBe(0)
  })
})
