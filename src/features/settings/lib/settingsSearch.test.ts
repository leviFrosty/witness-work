import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: enUS } = await import('@/locales/en-US.json')
  const i18n = new I18n({ 'en-us': enUS })
  i18n.locale = 'en-us'
  return { default: i18n }
})
import { settingsDetailScreens } from '@/app/navigation/settingsDetailScreens'
import {
  filterAvailableSettingsSearchItems,
  normalizeSearchText,
  SETTINGS_SEARCH_ITEMS,
  SETTINGS_SEARCH_PAGES,
  searchSettings,
  settingsSearchPath,
  type SettingsSearchAvailability,
  type SettingsSearchItem,
} from '@/features/settings/lib/settingsSearch'

const ids = (query: string, items?: readonly SettingsSearchItem[]) =>
  searchSettings(query, items).map((item) => item.id)

const everything: SettingsSearchAvailability = {
  ios: true,
  account: true,
  accountBackup: true,
  deviceSync: true,
  calendarSync: true,
  pet: true,
  petLighting: true,
  rewardAnimations: true,
  scribeOffered: true,
  scribeOn: true,
  labs: true,
  logHoursChoice: true,
  logHoursGoal: true,
  annualGoal: true,
  creditLimit: true,
  creditCapped: true,
  timeRollover: true,
  mileage: true,
  routineOn: true,
  buddies: true,
  dataProtection: true,
  addressLookup: true,
  deviceNotifications: true,
  haptics: true,
  speech: true,
  appLock: true,
}

describe('searchSettings', () => {
  it('returns nothing for an empty query', () => {
    expect(searchSettings('   ')).toEqual([])
  })

  it('matches titles, the page a setting is on, and its keywords', () => {
    expect(ids('color scheme')[0]).toBe('colorScheme')
    expect(ids('dark mode')).toContain('colorScheme')
    expect(ids('vibration')).toEqual(['haptics'])
    expect(ids('conversations')).toEqual(
      expect.arrayContaining([
        'page:PreferencesConversation',
        'followUpOffset',
        'autoFillAddress',
      ])
    )
  })

  it('needs every word to match somewhere', () => {
    expect(ids('mileage vibration')).toEqual([])
  })

  it('ranks an exact title, then other title matches, before keyword matches', () => {
    expect(ids('mileage').slice(0, 2)).toEqual(['mileage', 'trackMileage'])
    expect(ids('kilometers')).toEqual(['trackMileage', 'mileage'])
  })

  it('ignores case and accents', () => {
    expect(ids('HÁPTICS')[0]).toBe('haptics')
    expect(normalizeSearchText('  Résumé   Plan ')).toBe('resume plan')
  })

  it('falls back to a fuzzy match only when nothing matches exactly', () => {
    expect(ids('hapticks')[0]).toBe('haptics')
    expect(ids('hapt')).not.toContain('page:PreferencesNavigation')
    expect(ids('zz')).toEqual([])
  })

  it('finds pet settings and their controls', () => {
    expect(ids('pet')[0]).toBe('page:PetSettings')
    expect(ids('pet')).toEqual(
      expect.arrayContaining([
        'page:PetSettings',
        'petShowOnHome',
        'petName',
        'petChange',
        'page:PetGraphics',
        'petBuddyVisits',
        'page:PreferencesRewards',
      ])
    )
    expect(ids('show on home')[0]).toBe('petShowOnHome')
    expect(ids('hide pet')).toContain('petShowOnHome')
    expect(ids('rename pet')).toContain('petName')
    expect(ids('change pet')[0]).toBe('petChange')
    expect(ids('pet graphics')[0]).toBe('page:PetGraphics')
    expect(ids('weather')).toContain('page:PetGraphics')
    expect(ids('reward animations')[0]).toBe('rewardAnimations')
  })
})

describe('filterAvailableSettingsSearchItems', () => {
  it('hides settings whose row is hidden', () => {
    const none = Object.fromEntries(
      Object.keys(everything).map((key) => [key, false])
    ) as unknown as SettingsSearchAvailability
    const available = filterAvailableSettingsSearchItems(none).map(
      (item) => item.id
    )
    expect(available).not.toContain('page:PreferencesWidgets')
    expect(available).not.toContain('mileage')
    expect(available).toContain('trackMileage')
    expect(available).toContain('page:PetSettings')
    expect(available).toContain('petShowOnHome')
    expect(available).not.toContain('petName')
    expect(available).not.toContain('petChange')
    expect(available).not.toContain('page:PetGraphics')
    expect(available).not.toContain('petBuddyVisits')
    expect(available).not.toContain('page:PreferencesRewards')
    expect(
      filterAvailableSettingsSearchItems(everything).map((item) => item.id)
    ).toContain('page:PreferencesWidgets')
    expect(
      filterAvailableSettingsSearchItems({
        ...everything,
        petLighting: false,
      }).map((item) => item.id)
    ).not.toContain('page:PetGraphics')
  })
})

describe('settings search registry', () => {
  it('has unique ids', () => {
    const all = SETTINGS_SEARCH_ITEMS.map((item) => item.id)
    expect(new Set(all).size).toBe(all.length)
  })

  it('only opens non-modal pages the settings split view can show', () => {
    const detailScreens = new Set<string>(
      settingsDetailScreens.map(({ name }) => name)
    )
    for (const [page, definition] of Object.entries(SETTINGS_SEARCH_PAGES)) {
      if (page === 'SettingsRoot' || definition.modal) continue
      expect(detailScreens).toContain(page)
    }
  })

  it('opens nested pages through their parent', () => {
    expect(settingsSearchPath('PreferencesColorKey')).toEqual([
      'PreferencesPersonalization',
      'PreferencesColorKey',
    ])
    expect(settingsSearchPath('PetGraphics')).toEqual([
      'Preferences',
      'PetSettings',
      'PetGraphics',
    ])
    expect(settingsSearchPath('PreferencesAudioAndHaptics')).toEqual([
      'PreferencesAudioAndHaptics',
    ])
    expect(settingsSearchPath('SettingsRoot')).toEqual([])
  })
})
