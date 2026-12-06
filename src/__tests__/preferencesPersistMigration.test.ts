import { describe, expect, it, vi } from 'vitest'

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

import {
  DEFAULT_HOME_SCREEN_ELEMENTS_ORDER,
  getEffectiveHomeScreenOrder,
  migrateDaysCardToShortList,
  migrateDropProgressBarDetailsPreference,
  migrateDropWorshipKindPreference,
  migrateMarkInstalledBeforeFreeSync,
  migratePreferencesPersistedState,
  migrateShowPetHomeSection,
  migrateShowQuickActionsHomeSection,
  migrateShowThisWeekHomeSection,
  migrateTerritoriesHomeSectionLast,
  migrateSeedAccountDataProtection,
  migrateUnchosenContactSortToSuggested,
} from '@/stores/preferences'
import { mergePreferences } from '@/app/sync/preferencesMerge'
import { NON_SYNCABLE_PREFERENCE_KEYS } from '@/lib/syncPreferencePolicy'

const migrateBefore16 = (state: any, version: number) => {
  const migrated = migratePreferencesPersistedState(state, version)
  if (!migrated || typeof migrated !== 'object') return migrated
  const { installedBeforeFreeSync: _marker, ...rest } = migrated
  return rest
}

describe('preferences persist migrate v0 → v1 (excluded/meeting weekdays → offDays/meetingDays)', () => {
  it('renames excludedWeekdays → offDays preserving the array', () => {
    const v0State = {
      excludedWeekdays: [0, 6],
      meetingWeekdays: [3],
    }

    const migrated = migrateBefore16(v0State, 0)

    expect(migrated.offDays).toEqual([0, 6])
    expect(migrated.meetingDays).toEqual([3])
    expect(migrated).not.toHaveProperty('excludedWeekdays')
    expect(migrated).not.toHaveProperty('meetingWeekdays')
  })

  it('also migrates the preferenceUpdatedAt timestamp map so iCloud LWW still works after rename', () => {
    const v0State = {
      excludedWeekdays: [1],
      meetingWeekdays: [3],
      preferenceUpdatedAt: {
        excludedWeekdays: 1700000000000,
        meetingWeekdays: 1700000001000,
        otherKey: 1700000002000,
      },
    }

    const migrated = migrateBefore16(v0State, 0)

    expect(migrated.preferenceUpdatedAt.offDays).toBe(1700000000000)
    expect(migrated.preferenceUpdatedAt.meetingDays).toBe(1700000001000)
    expect(migrated.preferenceUpdatedAt.otherKey).toBe(1700000002000)
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('excludedWeekdays')
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('meetingWeekdays')
  })

  it('fills sensible defaults when the old fields were missing entirely', () => {
    const migrated = migrateBefore16({}, 0)

    expect(migrated).not.toHaveProperty('excludedWeekdays')
    expect(migrated).not.toHaveProperty('meetingWeekdays')
  })

  it('is idempotent — re-running on an already-v1 state is a no-op', () => {
    const v0State = {
      excludedWeekdays: [0, 6],
      meetingWeekdays: [3],
    }
    const v1State = migrateBefore16(v0State, 0)
    const v1Again = migrateBefore16(v1State, 1)

    expect(JSON.stringify(v1Again)).toEqual(JSON.stringify(v1State))
  })

  it('does not overwrite an existing offDays value if both old and new exist (new wins)', () => {
    const mixedState = {
      excludedWeekdays: [1, 2],
      offDays: [4, 5],
      meetingWeekdays: [3],
      meetingDays: [6],
    }

    const migrated = migrateBefore16(mixedState, 0)

    expect(migrated.offDays).toEqual([4, 5])
    expect(migrated.meetingDays).toEqual([6])
    expect(migrated).not.toHaveProperty('excludedWeekdays')
    expect(migrated).not.toHaveProperty('meetingWeekdays')
  })
})

describe('preferences persist migrate v1 → v2 (publisher → role)', () => {
  it('renames publisher → role preserving the value', () => {
    const v1State = {
      publisher: 'regularPioneer',
      offDays: [0, 6],
    }

    const migrated = migrateBefore16(v1State, 1)

    expect(migrated.role).toBe('regularPioneer')
    expect(migrated).not.toHaveProperty('publisher')
  })

  it('preserves the canonical leaf enum value `publisher` when stored under the publisher field', () => {
    const v1State = {
      publisher: 'publisher',
    }

    const migrated = migrateBefore16(v1State, 1)

    expect(migrated.role).toBe('publisher')
    expect(migrated).not.toHaveProperty('publisher')
  })

  it('also migrates the preferenceUpdatedAt timestamp map so iCloud LWW still works after rename', () => {
    const v1State = {
      publisher: 'circuitOverseer',
      preferenceUpdatedAt: {
        publisher: 1700000000000,
        otherKey: 1700000002000,
      },
    }

    const migrated = migrateBefore16(v1State, 1)

    expect(migrated.preferenceUpdatedAt.role).toBe(1700000000000)
    expect(migrated.preferenceUpdatedAt.otherKey).toBe(1700000002000)
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('publisher')
  })

  it('is idempotent — re-running on an already-v2 state is a no-op', () => {
    const v1State = {
      publisher: 'specialPioneer',
      preferenceUpdatedAt: { publisher: 1700000000000 },
    }
    const v2State = migrateBefore16(v1State, 1)
    const v2Again = migrateBefore16(v2State, 2)

    expect(JSON.stringify(v2Again)).toEqual(JSON.stringify(v2State))
  })

  it('does not overwrite an existing role value if both publisher and role exist (new wins)', () => {
    const mixedState = {
      publisher: 'publisher',
      role: 'specialPioneer',
      preferenceUpdatedAt: {
        publisher: 1700000000000,
        role: 1700000001000,
      },
    }

    const migrated = migrateBefore16(mixedState, 1)

    expect(migrated.role).toBe('specialPioneer')
    expect(migrated).not.toHaveProperty('publisher')
    expect(migrated.preferenceUpdatedAt.role).toBe(1700000001000)
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('publisher')
  })

  it('chains cleanly through v0 → v2 when called with version 0', () => {
    const v0State = {
      excludedWeekdays: [0, 6],
      meetingWeekdays: [3],
      publisher: 'regularPioneer',
    }

    const migrated = migrateBefore16(v0State, 0)

    expect(migrated.offDays).toEqual([0, 6])
    expect(migrated.meetingDays).toEqual([3])
    expect(migrated.role).toBe('regularPioneer')
    expect(migrated).not.toHaveProperty('excludedWeekdays')
    expect(migrated).not.toHaveProperty('meetingWeekdays')
    expect(migrated).not.toHaveProperty('publisher')
  })

  it('fills sensible defaults when the publisher field was missing entirely', () => {
    const migrated = migrateBefore16({}, 1)

    expect(migrated).not.toHaveProperty('publisher')
  })
})

describe('preferences persist migrate v2 → v3 (Profile extraction marker)', () => {
  it('passes the profile-shaped fields through unchanged so the boot runner can read them', () => {
    const v2State = {
      role: 'regularPioneer',
      name: 'Alice',
      avatar: { type: 'image', value: 'avatar://x' },
      customAvatarBackground: '#FFAABB',
      hasCompletedProfileSetup: true,
      monthlyGoalOverride: 50,
    }

    const migrated = migrateBefore16(v2State, 2)

    expect(migrated.name).toBe('Alice')
    expect(migrated.avatar).toEqual({ type: 'image', value: 'avatar://x' })
    expect(migrated.customAvatarBackground).toBe('#FFAABB')
    expect(migrated.hasCompletedProfileSetup).toBe(true)
    expect(migrated.role).toBe('regularPioneer')
    expect(migrated.monthlyGoalOverride).toBe(50)
  })

  it('is idempotent — re-running on an already-v3 state is a no-op', () => {
    const v2State = {
      role: 'regularPioneer',
      name: 'Alice',
    }
    const v3State = migrateBefore16(v2State, 2)
    const v3Again = migrateBefore16(v3State, 3)

    expect(JSON.stringify(v3Again)).toEqual(JSON.stringify(v3State))
  })

  it('chains cleanly through v0 → v3 (renames still apply, profile fields pass through)', () => {
    const v0State = {
      excludedWeekdays: [0, 6],
      meetingWeekdays: [3],
      publisher: 'regularPioneer',
      name: 'Alice',
      avatar: { type: 'image', value: 'avatar://x' },
    }

    const migrated = migrateBefore16(v0State, 0)

    expect(migrated.offDays).toEqual([0, 6])
    expect(migrated.meetingDays).toEqual([3])
    expect(migrated.role).toBe('regularPioneer')
    expect(migrated).not.toHaveProperty('publisher')

    expect(migrated.name).toBe('Alice')
    expect(migrated.avatar).toEqual({ type: 'image', value: 'avatar://x' })
  })
})

describe('preferences persist migrate v3 → v4 (pioneerStartDate → tenureStartDate)', () => {
  it('renames pioneerStartDate → tenureStartDate, preserving the value when the role tracks tenure', () => {
    const v3State = {
      role: 'regularPioneer',
      pioneerStartDate: '2020-01-01T00:00:00.000Z',
    }

    const migrated = migrateBefore16(v3State, 3)

    expect(migrated.tenureStartDate).toBe('2020-01-01T00:00:00.000Z')
    expect(migrated).not.toHaveProperty('pioneerStartDate')
  })

  it('keeps the value across all Full-Time Service roles', () => {
    for (const role of [
      'regularPioneer',
      'specialPioneer',
      'circuitOverseer',
    ] as const) {
      const migrated = migrateBefore16(
        { role, pioneerStartDate: '2021-06-15T00:00:00.000Z' },
        3
      )
      expect(migrated.tenureStartDate).toBe('2021-06-15T00:00:00.000Z')
    }
  })

  it('keeps the value for regularAuxiliary (Auxiliary Pioneer tenure)', () => {
    const migrated = migrateBefore16(
      {
        role: 'regularAuxiliary',
        pioneerStartDate: '2024-03-01T00:00:00.000Z',
      },
      3
    )
    expect(migrated.tenureStartDate).toBe('2024-03-01T00:00:00.000Z')
  })

  it('drops a stale start date when the current role has no Tenure Type (publisher)', () => {
    const v3State = {
      role: 'publisher',
      pioneerStartDate: '2020-01-01T00:00:00.000Z',
    }

    const migrated = migrateBefore16(v3State, 3)

    expect(migrated.tenureStartDate).toBeNull()
    expect(migrated).not.toHaveProperty('pioneerStartDate')
  })

  it('drops a stale start date when the current role is custom', () => {
    const v3State = {
      role: 'custom',
      pioneerStartDate: '2020-01-01T00:00:00.000Z',
    }

    const migrated = migrateBefore16(v3State, 3)

    expect(migrated.tenureStartDate).toBeNull()
    expect(migrated).not.toHaveProperty('pioneerStartDate')
  })

  it('also renames the matching preferenceUpdatedAt entry (and drops it on stale-date case)', () => {
    const v3State = {
      role: 'regularPioneer',
      pioneerStartDate: '2020-01-01T00:00:00.000Z',
      preferenceUpdatedAt: {
        pioneerStartDate: 1700000000000,
        otherKey: 1700000001000,
      },
    }

    const migrated = migrateBefore16(v3State, 3)

    expect(migrated.preferenceUpdatedAt.tenureStartDate).toBe(1700000000000)
    expect(migrated.preferenceUpdatedAt.otherKey).toBe(1700000001000)
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('pioneerStartDate')
  })

  it('drops the preferenceUpdatedAt entry when the value is dropped (role has no Tenure Type)', () => {
    const v3State = {
      role: 'publisher',
      pioneerStartDate: '2020-01-01T00:00:00.000Z',
      preferenceUpdatedAt: {
        pioneerStartDate: 1700000000000,
        otherKey: 1700000001000,
      },
    }

    const migrated = migrateBefore16(v3State, 3)

    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('pioneerStartDate')
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('tenureStartDate')
    expect(migrated.preferenceUpdatedAt.otherKey).toBe(1700000001000)
  })

  it('is idempotent — re-running on an already-v4 state is a no-op', () => {
    const v3State = {
      role: 'regularPioneer',
      pioneerStartDate: '2020-01-01T00:00:00.000Z',
    }
    const v4State = migrateBefore16(v3State, 3)
    const v4Again = migrateBefore16(v4State, 4)

    expect(JSON.stringify(v4Again)).toEqual(JSON.stringify(v4State))
  })

  it('prefers the new key when both pioneerStartDate and tenureStartDate exist (downgrade-then-upgrade defensive)', () => {
    const mixedState = {
      role: 'regularPioneer',
      pioneerStartDate: '2018-01-01T00:00:00.000Z',
      tenureStartDate: '2022-05-15T00:00:00.000Z',
    }

    const migrated = migrateBefore16(mixedState, 3)

    expect(migrated.tenureStartDate).toBe('2022-05-15T00:00:00.000Z')
    expect(migrated).not.toHaveProperty('pioneerStartDate')
  })

  it('chains cleanly through v0 → v4 (rename + tenure rename apply, value preserved)', () => {
    const v0State = {
      excludedWeekdays: [0, 6],
      publisher: 'regularPioneer',
      pioneerStartDate: '2020-01-01T00:00:00.000Z',
    }

    const migrated = migrateBefore16(v0State, 0)

    expect(migrated.role).toBe('regularPioneer')
    expect(migrated.tenureStartDate).toBe('2020-01-01T00:00:00.000Z')
    expect(migrated.offDays).toEqual([0, 6])
    expect(migrated).not.toHaveProperty('pioneerStartDate')
    expect(migrated).not.toHaveProperty('publisher')
    expect(migrated).not.toHaveProperty('excludedWeekdays')
  })

  it('treats a null pioneerStartDate as null tenureStartDate (no spurious drop)', () => {
    const v3State = {
      role: 'regularPioneer',
      pioneerStartDate: null,
    }
    const migrated = migrateBefore16(v3State, 3)
    expect(migrated.tenureStartDate).toBeNull()
    expect(migrated).not.toHaveProperty('pioneerStartDate')
  })

  it('leaves a payload without pioneerStartDate untouched (no synthesized field)', () => {
    const v3State = { role: 'regularPioneer' }
    const migrated = migrateBefore16(v3State, 3)
    expect(migrated).not.toHaveProperty('pioneerStartDate')

    expect(migrated).not.toHaveProperty('tenureStartDate')
  })
})

describe('preferences persist migrate v4 → v5 (startOfWeek 0 → Auto)', () => {
  it('drops a stored startOfWeek of 0 (the legacy hardcoded default) so Region/device drives it', () => {
    const v4State = {
      startOfWeek: 0,
      preferenceUpdatedAt: { startOfWeek: 1700000000000, role: 1700000001000 },
    }

    const migrated = migrateBefore16(v4State, 4)

    expect(migrated).not.toHaveProperty('startOfWeek')

    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('startOfWeek')
    expect(migrated.preferenceUpdatedAt.role).toBe(1700000001000)
  })

  it('preserves an explicit 1–6 startOfWeek as a deliberate override, timestamp included', () => {
    const v4State = {
      startOfWeek: 1,
      preferenceUpdatedAt: { startOfWeek: 1700000000000 },
    }

    const migrated = migrateBefore16(v4State, 4)

    expect(migrated.startOfWeek).toBe(1)
    expect(migrated.preferenceUpdatedAt.startOfWeek).toBe(1700000000000)
  })

  it('leaves a payload without startOfWeek untouched', () => {
    const migrated = migrateBefore16({ role: 'publisher' }, 4)
    expect(migrated).not.toHaveProperty('startOfWeek')
    expect(migrated.role).toBe('publisher')
  })

  it('is idempotent — re-running on an already-v5 state is a no-op', () => {
    const v4State = { startOfWeek: 0 }
    const v5State = migrateBefore16(v4State, 4)
    const v5Again = migrateBefore16(v5State, 5)
    expect(JSON.stringify(v5Again)).toEqual(JSON.stringify(v5State))
  })

  it('chains cleanly from v0 with a legacy default startOfWeek', () => {
    const v0State = {
      excludedWeekdays: [0, 6],
      publisher: 'regularPioneer',
      startOfWeek: 0,
    }

    const migrated = migrateBefore16(v0State, 0)

    expect(migrated).not.toHaveProperty('startOfWeek')
    expect(migrated.role).toBe('regularPioneer')
    expect(migrated.offDays).toEqual([0, 6])
  })
})

describe('preferences persist migrate v5 → v6 (Monthly Goal overrides)', () => {
  it('converts serialized Date entries to YYYY-MM keys and preserves decimal hours', () => {
    const migrated = migrateBefore16(
      {
        oneOffGoalHours: [
          { month: '2026-11-01T00:00:00.000Z', hours: 60.5 },
          { month: '2027-01-15T12:00:00.000Z', hours: 42.25 },
        ],
      },
      5
    )

    expect(migrated.monthlyGoalOverrides).toEqual({
      '2026-11': 60.5,
      '2027-01': 42.25,
    })
    expect(migrated).not.toHaveProperty('oneOffGoalHours')
  })

  it('uses the last valid duplicate for a month and filters malformed, negative, and nonfinite entries', () => {
    const migrated = migrateBefore16(
      {
        oneOffGoalHours: [
          { month: '2026-11-01T00:00:00.000Z', hours: 55 },
          { month: 'not-a-date', hours: 70 },
          { month: '2026-12-01T00:00:00.000Z', hours: -1 },
          { month: '2027-01-01T00:00:00.000Z', hours: Number.NaN },
          { month: '2026-11-28T00:00:00.000Z', hours: 65.75 },
          null,
        ],
      },
      5
    )

    expect(migrated.monthlyGoalOverrides).toEqual({ '2026-11': 65.75 })
  })

  it('also supports an in-memory Date value', () => {
    const migrated = migrateBefore16(
      {
        oneOffGoalHours: [{ month: new Date(2026, 6, 15), hours: 30.5 }],
      },
      5
    )

    expect(migrated.monthlyGoalOverrides).toEqual({ '2026-07': 30.5 })
  })

  it('renames the iCloud LWW timestamp key', () => {
    const migrated = migrateBefore16(
      {
        oneOffGoalHours: [],
        preferenceUpdatedAt: {
          oneOffGoalHours: 1700000000000,
          role: 1700000001000,
        },
      },
      5
    )

    expect(migrated.preferenceUpdatedAt.monthlyGoalOverrides).toBe(
      1700000000000
    )
    expect(migrated.preferenceUpdatedAt.role).toBe(1700000001000)
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('oneOffGoalHours')
  })

  it('prefers and sanitizes the canonical map when both shapes coexist', () => {
    const migrated = migrateBefore16(
      {
        oneOffGoalHours: [{ month: '2026-11-01T00:00:00.000Z', hours: 60 }],
        monthlyGoalOverrides: {
          '2026-11': 70.5,
          'bad-key': 80,
          '2026-12': -10,
        },
        preferenceUpdatedAt: {
          oneOffGoalHours: 1,
          monthlyGoalOverrides: 2,
        },
      },
      5
    )

    expect(migrated.monthlyGoalOverrides).toEqual({ '2026-11': 70.5 })
    expect(migrated.preferenceUpdatedAt.monthlyGoalOverrides).toBe(2)
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('oneOffGoalHours')
  })

  it('is idempotent on an already-v6 state', () => {
    const v5State = {
      oneOffGoalHours: [{ month: '2026-11-01T00:00:00.000Z', hours: 60 }],
    }
    const v6State = migrateBefore16(v5State, 5)
    const v6Again = migrateBefore16(v6State, 6)

    expect(JSON.stringify(v6Again)).toEqual(JSON.stringify(v6State))
  })

  it('chains cleanly from v0 through all preference migrations', () => {
    const migrated = migrateBefore16(
      {
        publisher: 'regularPioneer',
        excludedWeekdays: [0, 6],
        oneOffGoalHours: [{ month: '2026-11-01T00:00:00.000Z', hours: 60 }],
      },
      0
    )

    expect(migrated.role).toBe('regularPioneer')
    expect(migrated.offDays).toEqual([0, 6])
    expect(migrated.monthlyGoalOverrides).toEqual({ '2026-11': 60 })
    expect(migrated).not.toHaveProperty('oneOffGoalHours')
  })
})

describe('preferences persist migrate v6 → v7 (remove Profile Card shader)', () => {
  it('drops the retired shader preferences and their iCloud timestamps', () => {
    const migrated = migrateBefore16(
      {
        profileCardShaderEnabled: true,
        profileCardShaderId: 'holographic',
        role: 'regularPioneer',
        preferenceUpdatedAt: {
          profileCardShaderEnabled: 1700000000000,
          profileCardShaderId: 1700000001000,
          role: 1700000002000,
        },
      },
      6
    )

    expect(migrated).not.toHaveProperty('profileCardShaderEnabled')
    expect(migrated).not.toHaveProperty('profileCardShaderId')
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty(
      'profileCardShaderEnabled'
    )
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty(
      'profileCardShaderId'
    )
    expect(migrated.preferenceUpdatedAt.role).toBe(1700000002000)
    expect(migrated.role).toBe('regularPioneer')
  })

  it('is idempotent on an already-v7 state', () => {
    const v7State = { role: 'publisher' }
    expect(migrateBefore16(v7State, 7)).toEqual(v7State)
  })
})

describe('preferences persist migrate v7 → v8 (remove Milestone reveal flags)', () => {
  it('drops the retired reveal flags', () => {
    const migrated = migrateBefore16(
      {
        seenMilestoneUpdateReveal: true,
        dismissedMilestoneRevealOnce: false,
        role: 'regularPioneer',
      },
      7
    )

    expect(migrated).not.toHaveProperty('seenMilestoneUpdateReveal')
    expect(migrated).not.toHaveProperty('dismissedMilestoneRevealOnce')
    expect(migrated.role).toBe('regularPioneer')
  })

  it('is idempotent on an already-v8 state', () => {
    const v8State = { role: 'publisher' }
    expect(migrateBefore16(v8State, 8)).toEqual(v8State)
  })
})

describe('preferences persist migrate v8 → v9 (remove Founding Supporter reveal flag)', () => {
  it('drops the never-set reveal flag', () => {
    const migrated = migrateBefore16(
      { seenFoundingSupporterReveal: false, role: 'regularPioneer' },
      8
    )

    expect(migrated).not.toHaveProperty('seenFoundingSupporterReveal')
    expect(migrated.role).toBe('regularPioneer')
  })

  it('is idempotent on an already-v9 state', () => {
    const v9State = { role: 'publisher' }
    expect(migrateBefore16(v9State, 9)).toEqual(v9State)
  })
})

describe('preferences persist migrate v9 → v10 (remove onboarding intents)', () => {
  it('drops the intents and their iCloud timestamp', () => {
    const migrated = migrateBefore16(
      {
        onboardingIntents: ['trackTime', 'planWeek'],
        role: 'regularPioneer',
        preferenceUpdatedAt: {
          onboardingIntents: 1700000000000,
          role: 1700000002000,
        },
      },
      9
    )

    expect(migrated).not.toHaveProperty('onboardingIntents')
    expect(migrated.preferenceUpdatedAt).not.toHaveProperty('onboardingIntents')
    expect(migrated.preferenceUpdatedAt.role).toBe(1700000002000)
    expect(migrated.role).toBe('regularPioneer')
  })

  it('is idempotent on an already-v10 state', () => {
    const v10State = { role: 'publisher' }
    expect(migrateBefore16(v10State, 10)).toEqual(v10State)
  })
})

describe('preferences persist migrate v10 → v11 (unchosen Recent Visit sort → Suggested)', () => {
  it('moves a never-chosen recentConversation sort to suggested, descending', () => {
    const migrated = migrateBefore16(
      {
        contactSort: 'recentConversation',
        contactSortDirection: 'desc',
        preferenceUpdatedAt: { role: 1700000002000 },
      },
      10
    )

    expect(migrated.contactSort).toBe('suggested')
    expect(migrated.contactSortDirection).toBe('desc')
  })

  it('leaves the timestamps alone, so a real choice elsewhere still wins', () => {
    const timestamps = { role: 1700000002000 }
    const migrated = migrateBefore16(
      { contactSort: 'recentConversation', preferenceUpdatedAt: timestamps },
      10
    )

    expect(migrated.preferenceUpdatedAt).toEqual({ role: 1700000002000 })
  })

  it('migrates a blob with no timestamp map at all', () => {
    const migrated = migrateUnchosenContactSortToSuggested({
      contactSort: 'recentConversation',
      contactSortDirection: 'asc',
    }) as Record<string, unknown>

    expect(migrated.contactSort).toBe('suggested')
    expect(migrated.contactSortDirection).toBe('desc')
  })

  it('keeps a recentConversation sort the User set (stamped)', () => {
    const state = {
      contactSort: 'recentConversation',
      contactSortDirection: 'desc',
      preferenceUpdatedAt: { contactSort: 1700000000000 },
    }

    expect(migrateBefore16(state, 10)).toEqual(state)
  })

  it('keeps the sort when only its direction was set', () => {
    const state = {
      contactSort: 'recentConversation',
      contactSortDirection: 'asc',
      preferenceUpdatedAt: { contactSortDirection: 1700000000000 },
    }

    expect(migrateBefore16(state, 10)).toEqual(state)
  })

  it('leaves every other sort alone', () => {
    for (const contactSort of ['az', 'suggested', 'pinStaleness']) {
      const state = { contactSort, contactSortDirection: 'asc' }
      expect(migrateBefore16(state, 10)).toEqual(state)
    }
  })

  it('is idempotent on an already-v11 state', () => {
    const v11State = { contactSort: 'recentConversation' }
    expect(migrateBefore16(v11State, 11)).toEqual(v11State)
  })

  it("can't be undone by a sync from a device that hasn't migrated", () => {
    const migrated = migrateUnchosenContactSortToSuggested({
      contactSort: 'recentConversation',
      contactSortDirection: 'desc',
      preferenceUpdatedAt: {},
    }) as Record<string, unknown>
    const unmigrated = { contactSort: 'recentConversation' }

    expect(
      mergePreferences(
        { contactSort: migrated.contactSort },
        {},
        unmigrated,
        {},
        NON_SYNCABLE_PREFERENCE_KEYS
      ).values.contactSort
    ).toBe('suggested')
    expect(
      mergePreferences(
        unmigrated,
        {},
        { contactSort: migrated.contactSort },
        {},
        NON_SYNCABLE_PREFERENCE_KEYS
      ).values.contactSort
    ).toBe('suggested')
  })

  it('still lets a stamped Recent Visit choice from another device win', () => {
    expect(
      mergePreferences(
        { contactSort: 'suggested' },
        {},
        { contactSort: 'recentConversation' },
        { contactSort: 1700000000000 },
        NON_SYNCABLE_PREFERENCE_KEYS
      ).values.contactSort
    ).toBe('recentConversation')
  })
})

describe('preferences persist migrate v11 → v12 (Pet Home section starts visible)', () => {
  it('adds pet to a saved visibility map that lacks it', () => {
    const migrated = migrateBefore16(
      {
        homeScreenElements: { mileage: false, timer: true },
        preferenceUpdatedAt: { homeScreenElements: 1700000000000 },
      },
      11
    )
    expect(migrated.homeScreenElements).toEqual({
      mileage: false,
      timer: true,
      pet: true,
      thisWeek: true,
      quickActions: true,
    })

    expect(migrated.preferenceUpdatedAt).toEqual({
      homeScreenElements: 1700000000000,
    })
  })

  it('keeps an explicit choice and is idempotent', () => {
    const hidden = {
      homeScreenElements: { pet: false, thisWeek: true, quickActions: true },
    }
    expect(migrateBefore16(hidden, 11)).toEqual(hidden)
    const once = migrateShowPetHomeSection({ homeScreenElements: {} })
    expect(migrateShowPetHomeSection(once)).toEqual(once)
  })

  it('leaves a blob without a visibility map to the defaults', () => {
    expect(migrateBefore16({}, 11)).toEqual({})
    expect(migrateShowPetHomeSection(null)).toBeNull()
  })

  it('does not run for a v12 blob', () => {
    const v12 = {
      homeScreenElements: { timer: true, thisWeek: false, quickActions: true },
    }
    expect(migrateBefore16(v12, 12)).toEqual(v12)
  })
})

describe('preferences persist migrate v12 → v13 (This Week starts visible)', () => {
  it('adds This Week to a visibility map saved before it existed', () => {
    const migrated = migrateBefore16(
      {
        homeScreenElements: {
          approachingConversations: true,
          serviceReport: true,
          timer: false,
          pet: true,
        },
        preferenceUpdatedAt: { homeScreenElements: 1700000000000 },
      },
      12
    )
    expect(migrated.homeScreenElements).toEqual({
      approachingConversations: true,
      serviceReport: true,
      timer: false,
      pet: true,
      thisWeek: true,
      quickActions: true,
    })
    expect(migrated.preferenceUpdatedAt).toEqual({
      homeScreenElements: 1700000000000,
    })
  })

  it('keeps a hidden This Week and is idempotent', () => {
    const hidden = {
      homeScreenElements: { thisWeek: false, quickActions: true },
    }
    expect(migrateBefore16(hidden, 12)).toEqual(hidden)
    const once = migrateShowThisWeekHomeSection({ homeScreenElements: {} })
    expect(migrateShowThisWeekHomeSection(once)).toEqual(once)
  })

  it('leaves a blob without a visibility map to the defaults', () => {
    expect(migrateBefore16({}, 12)).toEqual({})
    expect(migrateShowThisWeekHomeSection(undefined)).toBeUndefined()
  })

  it('does not run for a v13 blob', () => {
    const v13 = { homeScreenElements: { timer: true, quickActions: true } }
    expect(migrateBefore16(v13, 13)).toEqual(v13)
  })
})

describe('preferences persist migrate v13 → v14 (remove progress bar details)', () => {
  it('drops the unused preference and its iCloud timestamp', () => {
    const migrated = migrateBefore16(
      {
        displayDetailsOnProgressBarHomeScreen: true,
        role: 'regularPioneer',
        preferenceUpdatedAt: {
          displayDetailsOnProgressBarHomeScreen: 1700000000000,
          role: 1700000001000,
        },
      },
      13
    )

    expect(migrated).not.toHaveProperty('displayDetailsOnProgressBarHomeScreen')
    expect(migrated.preferenceUpdatedAt).toEqual({ role: 1700000001000 })
    expect(migrated.role).toBe('regularPioneer')
  })

  it('drops a stamp left without its value', () => {
    const migrated = migrateDropProgressBarDetailsPreference({
      preferenceUpdatedAt: { displayDetailsOnProgressBarHomeScreen: 1 },
    })
    expect(migrated).toEqual({ preferenceUpdatedAt: {} })
  })

  it('is idempotent on an already-v14 state', () => {
    const v14State = { role: 'publisher', preferenceUpdatedAt: { role: 1 } }
    expect(migrateBefore16(v14State, 14)).toEqual(v14State)
    expect(migrateDropProgressBarDetailsPreference(v14State)).toBe(v14State)
  })
})

describe('preferences persist migrate v14 → v15 (Quick Actions starts visible)', () => {
  it('adds Quick Actions to a saved visibility map that lacks it', () => {
    const migrated = migrateBefore16(
      {
        homeScreenElements: { pet: true, thisWeek: false, timer: true },
        preferenceUpdatedAt: { homeScreenElements: 1700000000000 },
      },
      14
    )
    expect(migrated.homeScreenElements).toEqual({
      pet: true,
      thisWeek: false,
      timer: true,
      quickActions: true,
    })

    expect(migrated.preferenceUpdatedAt).toEqual({
      homeScreenElements: 1700000000000,
    })
  })

  it('keeps a hidden Quick Actions and is idempotent', () => {
    const hidden = { homeScreenElements: { quickActions: false } }
    expect(migrateBefore16(hidden, 14)).toEqual(hidden)
    const once = migrateShowQuickActionsHomeSection({ homeScreenElements: {} })
    expect(migrateShowQuickActionsHomeSection(once)).toEqual(once)
  })

  it('leaves a blob without a visibility map to the defaults', () => {
    expect(migrateBefore16({}, 14)).toEqual({})
    expect(migrateShowQuickActionsHomeSection(null)).toBeNull()
  })

  it('does not run for a v15 blob', () => {
    const v15 = { homeScreenElements: { timer: true } }
    expect(migrateBefore16(v15, 15)).toEqual(v15)
  })
})

describe('preferences persist migrate v15 → v16 (installed before sync was free)', () => {
  it('marks a store saved by an older version as an existing install', () => {
    const migrated = migratePreferencesPersistedState(
      { onboardingComplete: false, iCloudSyncEnabled: false },
      15
    )

    expect(migrated.installedBeforeFreeSync).toBe(true)
  })

  it('marks every older version, onboarded or not', () => {
    for (const version of [0, 5, 14])
      expect(
        migratePreferencesPersistedState({}, version).installedBeforeFreeSync
      ).toBe(true)
  })

  it('clears the Supporter lapse pause once', () => {
    const migrated = migratePreferencesPersistedState(
      {
        iCloudSyncEnabled: true,
        iCloudSyncPausedForLapse: true,
        preferenceUpdatedAt: { iCloudSyncPausedForLapse: 1700000000000 },
      },
      15
    )
    expect(migrated).not.toHaveProperty('iCloudSyncPausedForLapse')
    expect(migrated.preferenceUpdatedAt).toEqual({})

    expect(migrated.iCloudSyncEnabled).toBe(true)
  })

  it('is idempotent and never syncs', () => {
    const once = migrateMarkInstalledBeforeFreeSync({ a: 1 })
    expect(migrateMarkInstalledBeforeFreeSync(once)).toEqual(once)
    expect(migrateMarkInstalledBeforeFreeSync(null)).toBeNull()
    expect(NON_SYNCABLE_PREFERENCE_KEYS.has('installedBeforeFreeSync')).toBe(
      true
    )
  })

  it('does not run for a v16 blob', () => {
    expect(migratePreferencesPersistedState({}, 16)).toEqual({})
  })
})

describe('preferences v17: the Days card opens as the short list', () => {
  it('moves a stored Days card to the short size and keeps the rest', () => {
    const migrated = migratePreferencesPersistedState(
      {
        role: 'regularPioneer',
        progressCards: [
          { id: 'studies', size: 'wide' },
          { id: 'days', size: 'full' },
          { id: 'fromTheFuture', size: 'small' },
        ],
      },
      16
    )
    expect(migrated).toEqual({
      role: 'regularPioneer',
      progressCards: [
        { id: 'studies', size: 'wide' },
        { id: 'days', size: 'compact' },
        { id: 'fromTheFuture', size: 'small' },
      ],
    })
  })

  it('leaves an uncustomized or emptied layout alone', () => {
    expect(migrateDaysCardToShortList({ progressCards: null })).toEqual({
      progressCards: null,
    })
    expect(migrateDaysCardToShortList({ progressCards: [] })).toEqual({
      progressCards: [],
    })
    expect(migrateDaysCardToShortList({ a: 1 })).toEqual({ a: 1 })
    expect(migrateDaysCardToShortList(null)).toBeNull()
  })

  it('is idempotent and does not run for a v17 blob', () => {
    const blob = { progressCards: [{ id: 'days', size: 'full' }, null] }
    const once = migrateDaysCardToShortList(blob)
    expect(migrateDaysCardToShortList(once)).toEqual(once)
    expect(migratePreferencesPersistedState(blob, 17)).toEqual(blob)
  })
})

describe('preferences persist migrate v17 → v18 (Territories last on Home)', () => {
  it('moves a saved Territories section to the end of the Home order', () => {
    const migrated = migratePreferencesPersistedState(
      {
        homeScreenElementsOrder: [
          'approachingConversations',
          'territories',
          'serviceReport',
          'routine',
          'didYouKnow',
        ],
      },
      17
    )
    expect(migrated.homeScreenElementsOrder).toEqual([
      'approachingConversations',
      'serviceReport',
      'routine',
      'didYouKnow',
      'territories',
    ])
  })

  it('leaves an order without Territories to the defaults, which put it last', () => {
    const before = DEFAULT_HOME_SCREEN_ELEMENTS_ORDER.filter(
      (key) => key !== 'territories'
    ).reverse()
    const saved = { homeScreenElementsOrder: before }
    expect(migrateTerritoriesHomeSectionLast(saved)).toBe(saved)
    expect(getEffectiveHomeScreenOrder(before)).toEqual([
      ...before,
      'territories',
    ])
    expect(DEFAULT_HOME_SCREEN_ELEMENTS_ORDER.at(-1)).toBe('territories')
  })

  it('is idempotent and does not run for a v18 blob', () => {
    const once = migrateTerritoriesHomeSectionLast({
      homeScreenElementsOrder: ['territories', 'timer'],
    })
    expect(migrateTerritoriesHomeSectionLast(once)).toEqual(once)
    const moved = { homeScreenElementsOrder: ['territories', 'timer'] }
    expect(migratePreferencesPersistedState(moved, 18)).toEqual(moved)
  })
})

describe('preferences persist migrate v18 → v19 (account-wide data protection)', () => {
  it('publishes a device that has it on as the account choice', () => {
    const migrated = migratePreferencesPersistedState(
      { dataProtectionMode: true, preferenceUpdatedAt: { role: 5 } },
      18
    ) as {
      dataProtectionAccount: { at: number }
      dataProtectionAccountAnswered: number
      preferenceUpdatedAt: Record<string, number>
    }
    const at = migrated.dataProtectionAccount.at
    expect(migrated.dataProtectionAccount).toEqual({ on: true, at })
    expect(migrated.dataProtectionAccountAnswered).toBe(at)
    expect(migrated.preferenceUpdatedAt).toEqual({
      role: 5,
      dataProtectionAccount: at,
    })
  })

  it('publishes nothing for a device that has it off', () => {
    const off = { dataProtectionMode: false, dataProtectionModeSetByUser: true }
    expect(migrateSeedAccountDataProtection(off)).toBe(off)
  })

  it('keeps an account choice that is already there and skips v19 blobs', () => {
    const chosen = {
      dataProtectionMode: true,
      dataProtectionAccount: { on: false, at: 1 },
    }
    expect(migrateSeedAccountDataProtection(chosen)).toBe(chosen)
    const on = { dataProtectionMode: true }
    expect(migratePreferencesPersistedState(on, 19)).toBe(on)
  })
})

describe('preferences persist migrate v19 → v20 (remove worshipKind)', () => {
  it('drops worshipKind and its sync timestamp', () => {
    const migrated = migratePreferencesPersistedState(
      {
        worshipKind: 'personal',
        worshipDay: 4,
        preferenceUpdatedAt: {
          worshipKind: 1700000000000,
          worshipDay: 1700000001000,
        },
      },
      19
    )

    expect(migrated).not.toHaveProperty('worshipKind')
    expect(migrated.preferenceUpdatedAt).toEqual({
      worshipDay: 1700000001000,
    })
    expect(migrated.worshipDay).toBe(4)
  })

  it('drops a stamp left without its value', () => {
    const migrated = migrateDropWorshipKindPreference({
      preferenceUpdatedAt: { worshipKind: 1 },
    })
    expect(migrated).toEqual({ preferenceUpdatedAt: {} })
  })

  it('is idempotent and skips v20 blobs', () => {
    const v20State = { worshipDay: 4, preferenceUpdatedAt: { worshipDay: 1 } }
    expect(migratePreferencesPersistedState(v20State, 20)).toBe(v20State)
    expect(migrateDropWorshipKindPreference(v20State)).toBe(v20State)
  })
})
