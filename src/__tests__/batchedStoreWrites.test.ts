import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: 'ios' },
}))
vi.mock('expo-crypto', () => ({ randomUUID: () => 'test-uuid' }))
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.0.0' } },
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)
vi.mock('@/lib/locales', () => ({ default: { t: (k: string) => k } }))

import { PersistStorage } from '@/stores/mmkv'
import useConversations from '@/stores/conversationStore'
import useServiceReport from '@/stores/serviceReport'
import useCategories from '@/stores/categories'
import useContacts from '@/stores/contactsStore'
import { tallyDoors, EMPTY_TALLY } from '@/features/territories/lib/visitTally'
import type { Territory } from '@/features/territories/types/territory'

const AT = new Date('2026-06-08T12:00:00.000Z')

const countWrites = (fn: () => void): number => {
  let writes = 0
  const orig = PersistStorage.setItem
  PersistStorage.setItem = (name, value) => {
    writes++
    return orig(name, value)
  }
  try {
    fn()
  } finally {
    PersistStorage.setItem = orig
  }
  return writes
}

beforeEach(() => {
  useConversations.getState()._WARNING_forceDeleteConversations()
  useServiceReport.getState()._WARNING_forceDeleteServiceReports()
  useServiceReport.setState({ dayPlans: [], deletedDayPlans: [] })
  useCategories.getState()._WARNING_forceDeleteCategories()
  useContacts.getState().set({
    contacts: [],
    deletedContacts: [],
    customFieldDefs: [],
    deletedCustomFieldDefs: [],
  })
})

describe('batched store mutations', () => {
  it('deletes and updates multiple conversations in a single persisted write', () => {
    useConversations.getState().addConversations([
      { id: 'v1', contact: { id: 'c1' }, date: AT, isBibleStudy: false },
      { id: 'v2', contact: { id: 'c1' }, date: AT, isBibleStudy: false },
      { id: 'v3', contact: { id: 'c2' }, date: AT, isBibleStudy: false },
    ])

    const updateWrites = countWrites(() => {
      useConversations.getState().updateConversations([
        { id: 'v1', note: 'updated 1' },
        { id: 'v3', note: 'updated 3' },
      ])
    })
    expect(updateWrites).toBe(1)
    expect(
      useConversations.getState().conversations.map((v) => v.note)
    ).toEqual(['updated 1', undefined, 'updated 3'])

    const deleteWrites = countWrites(() => {
      useConversations.getState().deleteConversations(['v1', 'v2'])
    })
    expect(deleteWrites).toBe(1)
    expect(useConversations.getState().conversations.map((v) => v.id)).toEqual([
      'v3',
    ])
    expect(
      useConversations
        .getState()
        .deletedConversations.map((t) => t.id)
        .sort()
    ).toEqual(['v1', 'v2'])
  })

  it('deletes multiple service reports and applies mixed day plan batches in single writes', () => {
    const entries = [
      { id: 't1', hours: 1, minutes: 0, date: AT },
      { id: 't2', hours: 2, minutes: 0, date: AT },
      { id: 't3', hours: 3, minutes: 0, date: AT },
    ]
    useServiceReport.getState().addServiceReports(entries)

    const deleteWrites = countWrites(() => {
      useServiceReport.getState().deleteServiceReports([entries[0], entries[1]])
    })
    expect(deleteWrites).toBe(1)
    expect(
      useServiceReport
        .getState()
        .deletedServiceReports.map((t) => t.id)
        .sort()
    ).toEqual(['t1', 't2'])

    const planWrites = countWrites(() => {
      useServiceReport.getState().applyDayPlanChanges({
        add: [
          {
            plan: { id: 'p1', date: AT, minutes: 60 },
            options: { automatic: true },
          },
          {
            plan: { id: 'p2', date: AT, minutes: 90 },
            options: { automatic: true },
          },
        ],
      })
    })
    expect(planWrites).toBe(1)
    expect(useServiceReport.getState().dayPlans.map((p) => p.id)).toEqual([
      'p1',
      'p2',
    ])

    const mixedWrites = countWrites(() => {
      useServiceReport.getState().applyDayPlanChanges({
        update: [
          { plan: { id: 'p1', minutes: 120 }, options: { automatic: true } },
        ],
        remove: ['p2'],
      })
    })
    expect(mixedWrites).toBe(1)
    expect(useServiceReport.getState().dayPlans).toHaveLength(1)
    expect(useServiceReport.getState().dayPlans[0].minutes).toBe(120)
    expect(
      useServiceReport.getState().deletedDayPlans.map((t) => t.id)
    ).toEqual(['p2'])
  })

  it('deletes multiple categories and custom field defs in single writes', () => {
    useCategories
      .getState()
      .addCategory({ id: 'cat1', name: 'A', isCredit: false })
    useCategories
      .getState()
      .addCategory({ id: 'cat2', name: 'B', isCredit: true })
    useCategories
      .getState()
      .addCategory({ id: 'cat3', name: 'LDC', isCredit: true, builtin: true })

    const catWrites = countWrites(() => {
      useCategories.getState().deleteCategories(['cat1', 'cat2', 'cat3'])
    })
    expect(catWrites).toBe(1)
    expect(useCategories.getState().categories.map((c) => c.id)).toEqual([
      'cat3',
    ])
    expect(
      useCategories
        .getState()
        .deletedCategories.map((t) => t.id)
        .sort()
    ).toEqual(['cat1', 'cat2'])

    useContacts.getState().set({
      customFieldDefs: [
        { id: 'f1', label: 'One', order: 0, createdAt: 1, updatedAt: 1 },
        { id: 'f2', label: 'Two', order: 1, createdAt: 1, updatedAt: 1 },
      ],
    })
    const fieldWrites = countWrites(() => {
      useContacts.getState().removeCustomFieldDefsForUndo(['f1', 'f2'])
    })
    expect(fieldWrites).toBe(1)
    expect(useContacts.getState().customFieldDefs).toEqual([])
  })

  it('produces identical visit tallies when skipping unchanged territories', () => {
    const t1: Territory = {
      id: 't1',
      number: '1',
      name: 'North',
      streets: [
        {
          id: 's1',
          name: 'Oak',
          numbering: 'both',
          next: 2,
          doors: [
            {
              id: 'd1',
              label: '1',
              outcome: 'spoke',
              at: Date.UTC(2026, 4, 1, 10),
              tries: 1,
              history: [{ at: Date.UTC(2026, 4, 1, 10), outcome: 'spoke' }],
            },
          ],
        },
      ],
      doNotCalls: [],
      createdAt: 1,
      checkedOutAt: 1,
    }
    const t2: Territory = {
      ...t1,
      id: 't2',
      number: '2',
      name: 'South',
      streets: [
        {
          ...t1.streets[0],
          id: 's2',
          doors: [{ ...t1.streets[0].doors[0], id: 'd2' }],
        },
      ],
    }
    const base = tallyDoors(EMPTY_TALLY, [t1, t2], {
      now: 1000,
      title: (t) => t.name ?? '',
      keepGone: true,
    })
    const t2Updated: Territory = {
      ...t2,
      streets: [
        {
          ...t2.streets[0],
          doors: [
            {
              ...t2.streets[0].doors[0],
              at: Date.UTC(2026, 4, 2, 11),
              tries: 2,
              history: [
                ...(t2.streets[0].doors[0].history ?? []),
                { at: Date.UTC(2026, 4, 2, 11), outcome: 'notHome' },
              ],
            },
          ],
        },
      ],
    }
    const full = tallyDoors(base, [t1, t2Updated], {
      now: 2000,
      title: (t) => t.name ?? '',
      keepGone: true,
    })
    const incremental = tallyDoors(base, [t1, t2Updated], {
      now: 2000,
      title: (t) => t.name ?? '',
      keepGone: true,
      unchangedTerritoryIds: new Set(['t1']),
    })
    expect(incremental).toEqual(full)
  })
})
