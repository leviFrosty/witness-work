import { beforeEach, afterEach, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  platform: { OS: 'ios', Version: '18.1' },
  environment: vi.fn(),
  fetch: vi.fn(),
  storage: new Map<string, string>(),
  country: vi.fn(),
}))
vi.mock('./androidSource', () => ({ androidUpdateSource: () => 'play' }))
vi.mock('@/constants/links', () => ({ default: {} }))
vi.mock('react-native', () => ({ Platform: runtime.platform }))
vi.mock('expo-application', () => ({
  applicationId: 'com.leviwilkerson.jwtime',
  nativeApplicationVersion: '1.9.3',
  getAppleStoreEnvironmentAsync: runtime.environment,
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ regionCode: 'GB' }],
}))
vi.mock('@/constants/buildVariant', () => ({ BUILD_ENVIRONMENT: 'production' }))
vi.mock('@/constants/apis', () => ({
  default: { iosRelease: 'https://example.com/app/v1/ios-release' },
}))
vi.mock('@/lib/http/request', () => ({ request: runtime.fetch }))
vi.mock('@/lib/purchasesModule', () => ({
  getPurchasesSync: () => ({ default: { getStorefront: runtime.country } }),
}))
vi.mock('@/stores/mmkv', () => ({
  mmkvStorage: {
    getString: (key: string) => runtime.storage.get(key),
    set: (key: string, value: string) => runtime.storage.set(key, value),
    delete: (key: string) => runtime.storage.delete(key),
  },
}))

import { checkStoreRelease, dismissRelease, shouldRemind } from './storeRelease'

const day = 86_400_000
const data = {
  version: '1.10.0',
  minimumOsVersion: '18.1.0',
  releasedAt: '2026-01-01T00:00:00Z',
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(data.releasedAt))
  vi.stubGlobal('__DEV__', false)
  vi.clearAllMocks()
  runtime.storage.clear()
  runtime.platform.OS = 'ios'
  runtime.country.mockResolvedValue({ countryCode: 'USA' })
  runtime.environment.mockResolvedValue('production')
  runtime.fetch.mockResolvedValue({ data })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('checks the native version immediately, delays the reminder and remembers dismissal per release', async () => {
  const release = await checkStoreRelease(true)
  expect(release.kind).toBe('available')
  if (release.kind !== 'available') throw new Error('Missing release')
  expect(shouldRemind(release)).toBe(false)
  vi.advanceTimersByTime(3 * day)
  expect(shouldRemind(release)).toBe(true)
  dismissRelease(release.version)
  expect(shouldRemind(release)).toBe(false)
  expect(await checkStoreRelease(true)).toEqual(release)
  expect(shouldRemind({ ...release, version: '1.11.0' })).toBe(true)
})

it('reuses successful checks for a day per storefront but always refreshes manually', async () => {
  await checkStoreRelease(false)
  await checkStoreRelease(false)
  expect(runtime.fetch).toHaveBeenCalledOnce()
  expect(runtime.fetch.mock.calls[0][0].url).toMatch(/country=USA$/)
  vi.advanceTimersByTime(day)
  await checkStoreRelease(false)
  await checkStoreRelease(true)
  runtime.country.mockResolvedValue(null)
  await checkStoreRelease(false)
  expect(runtime.fetch).toHaveBeenCalledTimes(4)
  expect(runtime.fetch.mock.calls[3][0].url).toMatch(/country=GB$/)
})

it.each([
  { version: '1.9.3' },
  { version: '1.8' },
  { version: null },
  { minimumOsVersion: '18.2' },
  { releasedAt: '2026-01-02T00:00:00Z' },
])('filters unavailable releases %o', async (overrides) => {
  runtime.fetch.mockResolvedValue({ data: { ...data, ...overrides } })
  expect(await checkStoreRelease(true)).toEqual({ kind: 'current' })
})

it('uses the verified Apple listing when the Worker cannot read the storefront', async () => {
  const item = {
    kind: 'software',
    trackId: 6469723047,
    bundleId: 'com.leviwilkerson.jwtime',
    version: data.version,
    minimumOsVersion: data.minimumOsVersion,
    currentVersionReleaseDate: data.releasedAt,
  }
  runtime.fetch
    .mockResolvedValueOnce({ data: { lookupCountry: 'us' } })
    .mockResolvedValueOnce({ data: { resultCount: 1, results: [item] } })
  expect((await checkStoreRelease(true)).kind).toBe('available')
  expect(runtime.fetch.mock.calls[1][0].url).toBe(
    'https://itunes.apple.com/lookup?id=6469723047&country=us'
  )
  expect((await checkStoreRelease(false)).kind).toBe('available')
  expect(runtime.fetch).toHaveBeenCalledTimes(2)
  runtime.fetch
    .mockResolvedValueOnce({ data: { lookupCountry: 'us' } })
    .mockResolvedValueOnce({
      data: { resultCount: 1, results: [{ ...item, trackId: 123 }] },
    })
  expect((await checkStoreRelease(true)).kind).toBe('failed')
  runtime.fetch.mockResolvedValueOnce({ data: { lookupCountry: 'us&fake=1' } })
  expect((await checkStoreRelease(true)).kind).toBe('failed')
  expect(runtime.fetch).toHaveBeenCalledTimes(5)
})

it('skips sandbox, development and Android', async () => {
  runtime.environment.mockResolvedValue('sandbox')
  expect((await checkStoreRelease(true)).kind).toBe('disabled')
  vi.stubGlobal('__DEV__', true)
  await checkStoreRelease(true)
  vi.stubGlobal('__DEV__', false)
  runtime.platform.OS = 'android'
  await checkStoreRelease(false)
  expect(runtime.environment).toHaveBeenCalledOnce()
  expect(runtime.fetch).not.toHaveBeenCalled()
})

it('can retry invalid responses and network failures, and bounds StoreKit waits', async () => {
  runtime.fetch
    .mockResolvedValueOnce({ data: { version: 'bad' } })
    .mockRejectedValueOnce(new Error('offline'))
  expect((await checkStoreRelease(false)).kind).toBe('failed')
  expect((await checkStoreRelease(false)).kind).toBe('failed')
  runtime.environment.mockReturnValueOnce(new Promise(() => {}))
  const pending = checkStoreRelease(true)
  await vi.advanceTimersByTimeAsync(9000)
  expect((await pending).kind).toBe('failed')
  expect((await checkStoreRelease(false)).kind).toBe('available')
})
