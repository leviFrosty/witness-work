import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.0.0' } },
}))
vi.mock('expo-device', () => ({
  DeviceType: { TABLET: 2 },
  deviceType: 1,
  osName: 'iOS',
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US' }],
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (k: string) => k },
}))

import { PREFERENCE_DEFAULTS, usePreferences } from '@/stores/preferences'

describe('updatePrefillAddress', () => {
  const initialDate = new Date('2026-01-01T00:00:00.000Z')
  const initialAddress = { line1: '123 Main St', city: 'Springfield' }

  beforeEach(() => {
    usePreferences.setState({
      ...PREFERENCE_DEFAULTS,
      prefillAddress: {
        enabled: true,
        address: initialAddress,
        lastUpdated: initialDate,
      },
    })
  })

  it('ignores undefined and empty address objects without overwriting prefillAddress', () => {
    const listener = vi.fn()
    const unsubscribe = usePreferences.subscribe(listener)

    usePreferences.getState().updatePrefillAddress(undefined)
    usePreferences.getState().updatePrefillAddress({})

    unsubscribe()
    expect(listener).not.toHaveBeenCalled()
    expect(usePreferences.getState().prefillAddress).toEqual({
      enabled: true,
      address: initialAddress,
      lastUpdated: initialDate,
    })
  })

  it('updates prefillAddress and lastUpdated when address has keys', () => {
    const nextAddress = { line1: '456 Oak Ave', city: 'Shelbyville' }

    usePreferences.getState().updatePrefillAddress(nextAddress)

    const { prefillAddress } = usePreferences.getState()
    expect(prefillAddress.enabled).toBe(true)
    expect(prefillAddress.address).toEqual(nextAddress)
    expect(prefillAddress.lastUpdated).toBeInstanceOf(Date)
    expect(prefillAddress.lastUpdated).not.toEqual(initialDate)
  })
})
