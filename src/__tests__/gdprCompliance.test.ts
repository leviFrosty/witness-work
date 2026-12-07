import { describe, expect, it, vi } from 'vitest'
import {
  analyticsEventAllowed,
  setAnalyticsDataProtectionMode,
  setAnalyticsEventsAllowed,
  setAnalyticsProduction,
} from '@/lib/analyticsPolicy'
import { isDataProtectionLanguage } from '@/lib/dataProtection'
import { hasSensitiveCustomFieldText } from '@/lib/sensitiveCustomFields'
import { buildOutgoingShares } from '@/features/buddies/lib/shares'
import { createWebStorageBoot } from '@/lib/webStorage/boot'
import { frameHeaders } from '../../web/verify-frame/src/headers'

describe('GDPR analytics & survey policy', () => {
  it('blocks survey events in GDPR mode when analytics is off, and allows when opted in or non-GDPR', () => {
    setAnalyticsProduction(true)

    setAnalyticsDataProtectionMode(false)
    setAnalyticsEventsAllowed(false)
    expect(analyticsEventAllowed('survey shown')).toBe(true)

    setAnalyticsDataProtectionMode(true)
    setAnalyticsEventsAllowed(false)
    expect(analyticsEventAllowed('survey shown')).toBe(false)
    expect(analyticsEventAllowed('survey dismissed')).toBe(false)

    setAnalyticsEventsAllowed(true)
    expect(analyticsEventAllowed('survey shown')).toBe(true)

    setAnalyticsDataProtectionMode(false)
  })
})

describe('GDPR multilingual sensitive custom field detection', () => {
  it('detects Art. 9 sensitive terms across European languages', () => {
    expect(hasSensitiveCustomFieldText('Gesundheit')).toBe(true)
    expect(hasSensitiveCustomFieldText('Église catholique')).toBe(true)
    expect(hasSensitiveCustomFieldText('Religión')).toBe(true)
    expect(hasSensitiveCustomFieldText('Zdrowie')).toBe(true)
    expect(hasSensitiveCustomFieldText('Moedertaal')).toBe(true)
    expect(hasSensitiveCustomFieldText('Favorite coffee')).toBe(false)
  })
})

describe('GDPR Buddies outgoing follow-up share suppression', () => {
  it('omits follow-up householder shares when hideHouseholderDetails is true', () => {
    const now = Date.UTC(2026, 10, 1, 12)
    const input = {
      now,
      dayPlans: [
        {
          id: 'plan-1',
          date: new Date(now + 60 * 60 * 1000),
          minutes: 60,
          buddies: ['inbox-1'],
        },
      ] as unknown as Parameters<typeof buildOutgoingShares>[0]['dayPlans'],
      contacts: [
        {
          id: 'c-1',
          name: 'Ada Reyes',
          address: { line1: '123 Main St' },
        },
      ] as unknown as Parameters<typeof buildOutgoingShares>[0]['contacts'],
      visits: [
        {
          id: 'v-1',
          contact: { id: 'c-1' },
          date: new Date(now),
          isBibleStudy: false,
          followUp: {
            date: new Date(now + 60 * 60 * 1000),
            topic: 'Return visit',
            buddies: ['inbox-1'],
          },
        },
      ] as unknown as Parameters<typeof buildOutgoingShares>[0]['visits'],
    }

    const normal = buildOutgoingShares({
      ...input,
      hideHouseholderDetails: false,
    })
    expect(normal.map((spec) => spec.type)).toEqual(['plan', 'followUp'])

    const gdpr = buildOutgoingShares({ ...input, hideHouseholderDetails: true })
    expect(gdpr.map((spec) => spec.type)).toEqual(['plan'])
  })
})

describe('Web sign-out and Turnstile privacy hygiene', () => {
  it('clears Territory Guest, PostHog replay, RevenueCat, and sessionStorage keys on clearAllWebData', async () => {
    const localMap = new Map<string, string>([
      ['ww-web-signed-in', '1'],
      ['revenuecat_user_id', 'rc-123'],
      ['ww.territoryGuest.v1.abc', '{"secret":"s"}'],
      ['ph_token_posthog', '{"distinct_id":"d"}'],
      ['unrelated-key', 'keep'],
    ])
    const sessionRemoved: string[] = []
    const localStorageStub = {
      get length() {
        return localMap.size
      },
      key: (i: number) => Array.from(localMap.keys())[i] ?? null,
      removeItem: (k: string) => {
        localMap.delete(k)
      },
    }
    vi.stubGlobal('localStorage', localStorageStub)
    try {
      const boot = createWebStorageBoot({
        stores: {
          wipe: vi.fn(async () => {}),
          stopWriting: vi.fn(async () => {}),
          hydrate: vi.fn(async () => {}),
          hasEntries: () => false,
        } as unknown as Parameters<typeof createWebStorageBoot>[0]['stores'],
        photos: {
          wipe: vi.fn(async () => {}),
          stopWriting: vi.fn(async () => {}),
          problems: () => [],
          onProblem: () => () => {},
        },
        secureKv: {
          available: true,
          clearAll: vi.fn(async () => {}),
          get: vi.fn(async () => undefined),
          set: vi.fn(async () => {}),
        },
        locks: undefined,
        storage: undefined,
        session: {
          getItem: () => null,
          setItem: () => {},
          removeItem: (k: string) => {
            sessionRemoved.push(k)
          },
        },
        reload: vi.fn(),
        on: () => {},
        isHidden: () => false,
      })

      await boot.clearAllWebData()
      expect(localMap.has('ww-web-signed-in')).toBe(false)
      expect(localMap.has('revenuecat_user_id')).toBe(false)
      expect(localMap.has('ww.territoryGuest.v1.abc')).toBe(false)
      expect(localMap.has('ph_token_posthog')).toBe(false)
      expect(localMap.has('unrelated-key')).toBe(true)
      expect(sessionRemoved).toEqual(
        expect.arrayContaining([
          'ww-replay-draw',
          'ww-web-sign-in',
          'ww.staleChunkReload',
        ])
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('includes no-transform in Turnstile verify-frame Cache-Control header', () => {
    const headers = frameHeaders(['https://app.witnesswork.app'])
    expect(headers['Cache-Control']).toContain('no-transform')
  })

  it('detects regionless European browser languages as GDPR fallback without catching global languages', () => {
    expect(isDataProtectionLanguage('de')).toBe(true)
    expect(isDataProtectionLanguage('fr')).toBe(true)
    expect(isDataProtectionLanguage('nb')).toBe(true)
    expect(isDataProtectionLanguage('pl')).toBe(true)
    expect(isDataProtectionLanguage('en')).toBe(false)
    expect(isDataProtectionLanguage('es')).toBe(false)
    expect(isDataProtectionLanguage('ja')).toBe(false)
    expect(isDataProtectionLanguage(null)).toBe(false)
  })
})
