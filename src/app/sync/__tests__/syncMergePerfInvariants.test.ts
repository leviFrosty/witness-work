import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: 'ios' },
}))
vi.mock('expo-crypto', () => ({ randomUUID: () => 'test-uuid' }))
vi.mock('expo-device', () => ({
  DeviceType: { TABLET: 2 },
  deviceType: 1,
  osName: 'iOS',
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
vi.mock('@/lib/locales', () => ({ default: { t: (k: string) => k } }))

import { canonicalEquals, canonicalJson } from '@/lib/canonicalJson'
import { translateSyncTimestamps } from '@/app/sync/clockSkew'
import { PersistStorage, MmkvStorage } from '@/stores/mmkv'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useServiceReport from '@/stores/serviceReport'
import useCategories from '@/stores/categories'
import { usePreferences, PREFERENCE_DEFAULTS } from '@/stores/preferences'
import { useProfile } from '@/stores/profile'
import {
  applyMergedState,
  localMergeState,
  mergePayloadsInto,
} from '@/app/sync/mergeIntoLocal'
import { buildPayload } from '@/app/sync/payload'

describe('canonicalEquals parity with canonicalJson', () => {
  const cases: Array<[unknown, unknown]> = [
    [undefined, undefined],
    [undefined, null],
    [null, null],
    [0, -0],
    [NaN, NaN],
    [NaN, null],
    [Infinity, null],
    [new Date('2026-06-08T12:00:00.000Z'), '2026-06-08T12:00:00.000Z'],
    ['2026-06-08T12:00:00.000Z', new Date('2026-06-08T12:00:00.000Z')],
    [
      new Date('2026-06-08T12:00:00.000Z'),
      new Date('2026-06-08T12:00:00.000Z'),
    ],
    [
      new Date('2026-06-08T12:00:00.000Z'),
      new Date('2026-06-09T12:00:00.000Z'),
    ],
    [
      { b: 2, a: 1, ignored: undefined, fn: () => {} },
      { a: 1, b: 2 },
    ],
    [
      { a: 1, b: 2 },
      { a: 1, b: 3 },
    ],
    [[{ x: 1, y: [true, 'hi'] }], [{ y: [true, 'hi'], x: 1 }]],
    [
      [1, 2],
      [1, 2, 3],
    ],
  ]

  it.each(cases)('matches canonicalJson(%j) === canonicalJson(%j)', (a, b) => {
    expect(canonicalEquals(a, b)).toBe(canonicalJson(a) === canonicalJson(b))
  })
})

describe('copy-on-write translateSyncTimestamps', () => {
  it('returns the exact same reference when no timestamps change', () => {
    const input = {
      contacts: [{ id: 'c1', name: 'Alice', updatedAt: 1000 }],
      preferenceUpdatedAt: { role: 1000 },
    }
    const output = translateSyncTimestamps(input, 0, 5000)
    expect(output).toBe(input)
    expect(output.contacts).toBe(input.contacts)
    expect(output.preferenceUpdatedAt).toBe(input.preferenceUpdatedAt)
  })

  it('clones only the branch with an out-of-ceiling timestamp', () => {
    const cleanBranch = [{ id: 'c1', name: 'Alice', updatedAt: 1000 }]
    const futureBranch = [{ id: 'v1', updatedAt: 99_999 }]
    const input = { contacts: cleanBranch, conversations: futureBranch }
    const output = translateSyncTimestamps(input, 0, 5000)
    expect(output).not.toBe(input)
    expect(output.contacts).toBe(cleanBranch)
    expect(output.conversations).not.toBe(futureBranch)
    expect(output.conversations[0].updatedAt).toBe(5000)
  })
})

describe('selective applyMergedState', () => {
  it('only writes the changed store when a single preference updates', () => {
    useContacts.getState().set({
      contacts: [
        {
          id: 'c1',
          name: 'Alice',
          createdAt: new Date('2026-06-08T12:00:00.000Z'),
          updatedAt: 1000,
        },
      ],
      deletedContacts: [],
      customFieldDefs: [],
      deletedCustomFieldDefs: [],
    })
    useConversations.getState()._WARNING_forceDeleteConversations()
    useServiceReport.getState()._WARNING_forceDeleteServiceReports()
    useCategories.getState()._WARNING_forceDeleteCategories()
    usePreferences.setState({
      ...PREFERENCE_DEFAULTS,
      preferenceUpdatedAt: { timeDisplayFormat: 1000 },
    })
    useProfile.setState({ name: 'Test', profileUpdatedAt: { name: 1000 } })

    const local = localMergeState()
    const remote = JSON.parse(
      JSON.stringify(buildPayload({ deviceId: 'remote-1', deviceName: 'iPad' }))
    )
    remote.preferencesStore.values.timeDisplayFormat = 'decimal'
    remote.preferencesStore.updatedAt.timeDisplayFormat = 2000

    const { changed, merged } = mergePayloadsInto(local, [remote])
    expect(changed).toBe(true)

    const writtenKeys: string[] = []
    const origP = PersistStorage.setItem
    const origM = MmkvStorage.setItem
    PersistStorage.setItem = (name, value) => {
      writtenKeys.push(name)
      return origP(name, value)
    }
    MmkvStorage.setItem = (name, value) => {
      writtenKeys.push(name)
      return origM(name, value)
    }
    try {
      applyMergedState(merged, local)
    } finally {
      PersistStorage.setItem = origP
      MmkvStorage.setItem = origM
    }

    expect(writtenKeys).toEqual(['preferences'])
    expect(usePreferences.getState().timeDisplayFormat).toBe('decimal')
  })
})
