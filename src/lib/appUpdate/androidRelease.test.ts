import { beforeEach, expect, it, vi } from 'vitest'
import { androidSource } from './androidSource'
import { readAndroidRelease } from './androidRelease'

const { fetchListing, storage } = vi.hoisted(() => ({
  fetchListing: vi.fn(),
  storage: new Map<string, string>(),
}))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('../../../modules/install-source', () => ({
  installerPackage: vi.fn(),
}))
vi.mock('expo-application', () => ({
  nativeApplicationVersion: '1.5.0',
  nativeBuildVersion: '101',
}))
vi.mock('@/lib/http/request', () => ({ request: fetchListing }))
vi.mock('@/constants/links', () => ({
  default: { androidVersion: 'https://example.com/get/android/version.json' },
}))
vi.mock('@/stores/mmkv', () => ({
  mmkvStorage: {
    set: (key: string, value: string) => storage.set(key, value),
    getString: (key: string) => storage.get(key),
    delete: (key: string) => storage.delete(key),
  },
}))

beforeEach(() => {
  storage.clear()
  fetchListing.mockReset()
})
it.each([
  ['com.android.vending', 'play'],
  [undefined, 'play'],
  ['other.installer', 'direct'],
  ['dev.imranr.obtainium', 'direct'],
  ['com.google.android.packageinstaller', 'direct'],
  [null, 'direct'],
])('routes %s to %s', (name, source) =>
  expect(androidSource(name)).toBe(source)
)

it('caches direct release checks but refreshes manually', async () => {
  fetchListing.mockResolvedValue({
    data: { version: '1.6.0', versionCode: 102 },
  })
  expect(await readAndroidRelease(false)).toMatchObject({
    kind: 'available',
    version: '1.6.0',
  })
  await readAndroidRelease(false)
  expect(fetchListing).toHaveBeenCalledOnce()
  await readAndroidRelease(true)
  expect(fetchListing).toHaveBeenCalledTimes(2)
})
it.each([
  [null, null, 'disabled'],
  ['1.5.0', 101, 'current'],
  ['1.6.0', 99, 'current'],
  ['1.4.0', 102, 'current'],
  ['1.5.0', 102, 'available'],
])(
  'checks both version %s and version code %s',
  async (version, versionCode, kind) => {
    fetchListing.mockResolvedValue({ data: { version, versionCode } })
    expect((await readAndroidRelease(true)).kind).toBe(kind)
  }
)
it('rejects invalid listings instead of caching them', async () => {
  fetchListing.mockResolvedValue({
    data: { version: '1.7.0', versionCode: null },
  })
  await expect(readAndroidRelease(false)).rejects.toThrow()
  expect(storage.size).toBe(0)
})
