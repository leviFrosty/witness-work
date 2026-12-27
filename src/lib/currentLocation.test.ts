import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getForegroundPermissionsAsync: vi.fn(),
  requestForegroundPermissionsAsync: vi.fn(),
  getLastKnownPositionAsync: vi.fn(),
  getCurrentPositionAsync: vi.fn(),
  captureException: vi.fn(),
}))

vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: mocks.getForegroundPermissionsAsync,
  requestForegroundPermissionsAsync: mocks.requestForegroundPermissionsAsync,
  getLastKnownPositionAsync: mocks.getLastKnownPositionAsync,
  getCurrentPositionAsync: mocks.getCurrentPositionAsync,
}))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: mocks.captureException },
}))
vi.mock('@/lib/locationError', () => ({
  isExpectedLocationError: () => false,
}))

import {
  refreshCurrentLocation,
  useCurrentLocation,
} from '@/lib/currentLocation'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const pos = (latitude: number, longitude: number) => ({
  coords: { latitude, longitude },
})

beforeEach(() => {
  vi.clearAllMocks()
  useCurrentLocation.setState({
    coordinate: null,
    fixedAt: null,
    granted: null,
    canAsk: true,
  })
})

describe('refreshCurrentLocation', () => {
  it('deduplicates concurrent non-prompted calls', async () => {
    const perm = deferred<{ granted: boolean; canAskAgain: boolean }>()
    mocks.getForegroundPermissionsAsync.mockReturnValue(perm.promise)
    mocks.getLastKnownPositionAsync.mockResolvedValue(pos(1, 2))

    const first = refreshCurrentLocation()
    const second = refreshCurrentLocation()

    expect(second).toBe(first)
    perm.resolve({ granted: true, canAskAgain: true })
    await expect(first).resolves.toEqual({ latitude: 1, longitude: 2 })
    expect(mocks.getForegroundPermissionsAsync).toHaveBeenCalledTimes(1)
  })

  it('keeps the prompted in-flight promise deduplicated when an earlier non-prompted call finishes first', async () => {
    const silentPerm = deferred<{ granted: boolean; canAskAgain: boolean }>()
    const promptPerm = deferred<{ granted: boolean; canAskAgain: boolean }>()
    mocks.getForegroundPermissionsAsync.mockReturnValueOnce(silentPerm.promise)
    mocks.requestForegroundPermissionsAsync.mockReturnValueOnce(
      promptPerm.promise
    )
    mocks.getLastKnownPositionAsync.mockResolvedValue(pos(10, 20))

    const silent = refreshCurrentLocation()
    const prompted = refreshCurrentLocation({ prompt: true })

    silentPerm.resolve({ granted: false, canAskAgain: true })
    await expect(silent).resolves.toBeNull()

    expect(useCurrentLocation.getState().granted).toBeNull()

    const follower = refreshCurrentLocation()
    const duplicatePrompt = refreshCurrentLocation({ prompt: true })
    expect(follower).toBe(prompted)
    expect(duplicatePrompt).toBe(prompted)
    expect(mocks.getForegroundPermissionsAsync).toHaveBeenCalledTimes(1)
    expect(mocks.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1)

    promptPerm.resolve({ granted: true, canAskAgain: true })
    await expect(prompted).resolves.toEqual({ latitude: 10, longitude: 20 })
    expect(useCurrentLocation.getState()).toMatchObject({
      granted: true,
      canAsk: true,
      coordinate: { latitude: 10, longitude: 20 },
    })
  })

  it('prevents a slower superseded non-prompted call from overwriting fresher permission or coordinates', async () => {
    const silentPos = deferred<{
      coords: { latitude: number; longitude: number }
    }>()
    mocks.getForegroundPermissionsAsync.mockResolvedValueOnce({
      granted: true,
      canAskAgain: true,
    })
    mocks.getLastKnownPositionAsync
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(pos(50, 60))
    mocks.getCurrentPositionAsync.mockReturnValueOnce(silentPos.promise)
    mocks.requestForegroundPermissionsAsync.mockResolvedValueOnce({
      granted: true,
      canAskAgain: true,
    })

    const silent = refreshCurrentLocation()
    await Promise.resolve()
    await Promise.resolve()

    const prompted = refreshCurrentLocation({ prompt: true })
    await expect(prompted).resolves.toEqual({ latitude: 50, longitude: 60 })

    silentPos.resolve(pos(1, 2))
    await expect(silent).resolves.toBeNull()

    expect(useCurrentLocation.getState().coordinate).toEqual({
      latitude: 50,
      longitude: 60,
    })
  })

  it('recovers cleanly if a location call throws synchronously', async () => {
    mocks.getForegroundPermissionsAsync.mockImplementationOnce(() => {
      throw new Error('sync boom')
    })

    await expect(refreshCurrentLocation()).resolves.toBeNull()
    expect(mocks.captureException).toHaveBeenCalledTimes(1)

    mocks.getForegroundPermissionsAsync.mockResolvedValueOnce({
      granted: true,
      canAskAgain: true,
    })
    mocks.getLastKnownPositionAsync.mockResolvedValueOnce(pos(7, 8))

    await expect(refreshCurrentLocation()).resolves.toEqual({
      latitude: 7,
      longitude: 8,
    })
  })
})
