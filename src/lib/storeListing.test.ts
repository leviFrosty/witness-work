import { beforeEach, expect, it, vi } from 'vitest'
import { hasCapability } from './platformCapabilities'
import { openAppUpdate } from './storeListing'

const routing = vi.hoisted(() => ({ source: 'play', open: vi.fn() }))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('@/lib/appUpdate/androidSource', () => ({
  androidUpdateSource: () => routing.source,
}))
vi.mock('@/constants/links', () => ({
  default: {
    androidDirect: 'direct-url',
    playStoreApp: 'market-url',
    playStore: 'play-url',
  },
}))
vi.mock('@/lib/links', () => ({ openURL: routing.open }))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/lib/webOffline/newestVersion', () => ({
  reloadIntoNewestVersion: vi.fn(),
}))
beforeEach(() => routing.open.mockReset())
it.each([
  ['play', 'market-url'],
  ['direct', 'direct-url'],
])(
  'uses the %s installation channel for required updates',
  async (source, url) => {
    routing.source = source
    await openAppUpdate()
    expect(routing.open).toHaveBeenCalledWith(url, expect.anything())
    expect(routing.open.mock.calls[0][1].fallbackUrl).toBe(
      source === 'play' ? 'play-url' : undefined
    )
    expect(hasCapability('storeReview')).toBe(source === 'play')
  }
)
