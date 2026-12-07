import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: {
    OS: 'ios',
    select: (options: { ios?: unknown }) => options.ios,
  },
  AppState: { currentState: 'active', addEventListener: vi.fn() },
}))
vi.mock('expo-crypto', () => ({
  randomUUID: () => 'test-uuid',
  getRandomBytes: (count: number) => new Uint8Array(count),
}))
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
  getLocales: () => [{ languageTag: 'en-US', regionCode: 'US' }],
  getCalendars: () => [
    { uses24hourClock: false, firstWeekday: 1, timeZone: 'America/Chicago' },
  ],
}))

const { NOW, PREFERENCES, fixtureStores } = await import(
  '@/features/scribe/tools/__fixtures__/stores'
)
const {
  extractSuggestionPersonalizationState,
  personalizeSuggestionTemplates,
} = await import('@/features/scribe/lib/suggestionsContext')
import type { ScribeSuggestionTemplateWire } from '@/features/scribe/lib/wire'

const SHARED_CATALOG: ScribeSuggestionTemplateWire[] = [
  { text: 'Add {hours}', when: 'hours', slots: ['hours'] },
  { text: 'Log {hours} from today', when: 'hours', slots: ['hours'] },
  { text: 'How am I pacing toward my goal?', when: 'goal', slots: [] },
  { text: 'Mark that I shared this month', when: 'checkbox', slots: [] },
  { text: "What's my next service plan?", when: 'has_plan', slots: [] },
  { text: 'Cancel my {day} plan', when: 'has_plan', slots: ['day'] },
  { text: 'Plan service for {day}', when: 'plan_new', slots: ['day'] },
  {
    text: 'When is my next plan with {buddy}?',
    when: 'buddy',
    slots: ['buddy'],
  },
  {
    text: 'Move my follow-up with {contact} to {day}',
    when: 'followup',
    slots: ['contact', 'day'],
  },
  { text: 'Who should I follow up with?', when: 'followup', slots: [] },
  {
    text: 'Log a return visit with {contact}',
    when: 'visit',
    slots: ['contact'],
  },
]

describe('on-device personalization of shared suggestion templates', () => {
  it('fills {hours}, {buddy}, {contact}, and {day} from local pioneer records with zero unreplaced braces', () => {
    const stores = fixtureStores()
    const state = extractSuggestionPersonalizationState(stores, {
      now: NOW,
      locale: 'en-US',
      timeDisplayFormat: 'decimal',
    })
    const chips = personalizeSuggestionTemplates(SHARED_CATALOG, state, 0)

    expect(chips).toHaveLength(4)
    for (const chip of chips) {
      expect(chip).not.toMatch(/[{}]/)
    }
    expect(chips.some((chip) => chip.includes(state.buddies[0]))).toBe(true)
    expect(
      chips.some((chip) =>
        state.followUpContacts.some((contact) => chip.includes(contact))
      )
    ).toBe(true)
  })

  it('adapts the same shared catalog for checkbox-mode publishers without any hours prompts', () => {
    const stores = fixtureStores({
      serviceReports: {},
      preferences: {
        ...PREFERENCES,
        role: 'publisher',
        roleHistory: null,
        logsHours: false,
      },
    })
    const state = extractSuggestionPersonalizationState(stores, {
      now: NOW,
      locale: 'en-US',
    })
    const chips = personalizeSuggestionTemplates(SHARED_CATALOG, state, 0)

    expect(chips).toHaveLength(4)
    expect(chips).toContain('Mark that I shared this month')
    for (const chip of chips) {
      expect(chip).not.toMatch(/[{}]/)
      expect(chip).not.toMatch(/\b(?:hours?|hrs?|minutes?|mins?)\b/i)
    }
  })

  it('drops buddy, contact, and existing-plan templates cleanly for a brand-new sparse user', () => {
    const stores = fixtureStores({
      contacts: [],
      visits: [],
      dayPlans: [],
      recurringPlans: [],
      buddies: [],
      buddyCards: {},
    })
    const state = extractSuggestionPersonalizationState(stores, {
      now: NOW,
      locale: 'en-US',
    })
    const chips = personalizeSuggestionTemplates(SHARED_CATALOG, state, 0)

    expect(chips.length).toBeGreaterThanOrEqual(3)
    for (const chip of chips) {
      expect(chip).not.toMatch(/[{}]/)
    }
    expect(chips).not.toContain("What's my next service plan?")
  })

  it('keeps actionFingerprint stable until a specific relevant action busts it', () => {
    const stores = fixtureStores()
    const first = extractSuggestionPersonalizationState(stores, {
      now: NOW,
      locale: 'en-US',
    })
    const second = extractSuggestionPersonalizationState(stores, {
      now: NOW,
      locale: 'en-US',
    })
    expect(second.actionFingerprint).toBe(first.actionFingerprint)

    const afterPlanRemoved = extractSuggestionPersonalizationState(
      { ...stores, dayPlans: [] },
      { now: NOW, locale: 'en-US' }
    )
    expect(afterPlanRemoved.actionFingerprint).not.toBe(first.actionFingerprint)

    const afterManualBust = extractSuggestionPersonalizationState(stores, {
      now: NOW,
      locale: 'en-US',
      bustCount: 1,
    })
    expect(afterManualBust.actionFingerprint).not.toBe(first.actionFingerprint)
  })

  it('excludes householder names, buddy names, and visit/follow-up prompts when dataProtectionMode is enabled', () => {
    const baseStores = fixtureStores()
    const normalState = extractSuggestionPersonalizationState(baseStores, {
      now: NOW,
      locale: 'en-US',
    })
    const gdprStores = fixtureStores({
      preferences: {
        ...PREFERENCES,
        dataProtectionMode: true,
      },
    })
    const gdprState = extractSuggestionPersonalizationState(gdprStores, {
      now: NOW,
      locale: 'en-US',
    })
    const chips = personalizeSuggestionTemplates(SHARED_CATALOG, gdprState, 0)

    expect(gdprState.buddies).toEqual([])
    expect(gdprState.followUpContacts).toEqual([])
    expect(gdprState.visitContacts).toEqual([])
    expect(gdprState.actionFingerprint).not.toBe(normalState.actionFingerprint)
    expect(chips).toHaveLength(4)
    for (const chip of chips) {
      expect(chip).not.toMatch(/[{}]/)
      for (const buddy of normalState.buddies) {
        expect(chip).not.toContain(buddy)
      }
      for (const contact of normalState.visitContacts) {
        expect(chip).not.toContain(contact)
      }
    }
    expect(chips).not.toContain('Who should I follow up with?')
  })
})
