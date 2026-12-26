import { describe, expect, it, vi } from 'vitest'

vi.mock('@/stores/preferences', () => ({}))
vi.mock('@/app/sync/syncOption', () => ({}))
vi.mock('@/app/sync/switchFailureMessage', () => ({}))
vi.mock('@/stores/toasts', () => ({}))
vi.mock('@/lib/analytics', () => ({}))
vi.mock('@/lib/locales', () => ({}))

import {
  cloudSyncTrayOfferVariant,
  type CloudSyncTrayOfferInput,
} from '@/app/sync/cloudSyncTrayOffer'

const existing: CloudSyncTrayOfferInput = {
  hasSyncTransport: true,
  cloudSyncOffered: true,
  entitlement: 'everyone',
  installedBeforeFreeSync: true,
  onboardingComplete: true,
  cloudSyncTrayOffer: null,
  option: 'off',
  isSupporter: false,
}
const variant = (overrides: Partial<CloudSyncTrayOfferInput> = {}) =>
  cloudSyncTrayOfferVariant({ ...existing, ...overrides })

describe('who sees the tray offer (ADR 0040 §2, §4)', () => {
  it('tells an existing install that isn’t a Supporter it’s free', () => {
    expect(variant()).toBe('free')
    expect(variant({ cloudSyncTrayOffer: 'shown' })).toBe('free')
  })

  it('thanks a Supporter, whatever the entitlement', () => {
    expect(variant({ isSupporter: true })).toBe('thanks')
    expect(variant({ isSupporter: true, entitlement: 'supporter' })).toBe(
      'thanks'
    )
  })

  it('says nothing to someone who isn’t a Supporter until it’s free', () => {
    expect(variant({ entitlement: 'supporter' })).toBeNull()
    expect(variant({ entitlement: undefined })).toBeNull()
  })

  it.each(['off', 'platform'] as const)(
    'offers it to a device whose sync is %s',
    (option) => {
      expect(variant({ option })).toBe('free')
      expect(variant({ option, isSupporter: true })).toBe('thanks')
    }
  )

  it('leaves a device on Cloud Sync alone', () => {
    expect(variant({ option: 'cloud' })).toBeNull()
    expect(variant({ option: 'cloud', isSupporter: true })).toBeNull()
  })

  it('never comes back once answered', () => {
    expect(variant({ cloudSyncTrayOffer: 'answered' })).toBeNull()
    expect(
      variant({ cloudSyncTrayOffer: 'answered', isSupporter: true })
    ).toBeNull()
  })

  it('isn’t for a new install, which got Cloud Sync as its default', () => {
    expect(variant({ installedBeforeFreeSync: false })).toBeNull()
    expect(
      variant({ installedBeforeFreeSync: false, isSupporter: true })
    ).toBeNull()
  })

  it('waits for onboarding, a sync transport and the server’s switch', () => {
    expect(variant({ onboardingComplete: false })).toBeNull()
    expect(variant({ hasSyncTransport: false })).toBeNull()
    expect(variant({ cloudSyncOffered: false })).toBeNull()
  })
})
