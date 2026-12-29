import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)
vi.mock('react-native-mmkv', () => ({ MMKV: class {} }))

import { routineCoinsOf, routineEarned } from '@/lib/routine/coins'
import { entriesById, isChecked } from '@/lib/routine/habits'
import { routineNoteId } from '@/lib/routine/notes'
import useRoutine from '@/stores/routine'

beforeEach(() => {
  useRoutine.getState()._WARNING_forceDeleteRoutine()
})

describe('useRoutine notes', () => {
  it('saves, updates, deduplicates no-op writes, and tombstones on clear', () => {
    const store = useRoutine.getState()
    expect(
      store.setNote('worship', '2026-12-23', {
        note: 'Watch creation video',
        noteDoc: undefined,
      })
    ).toBe(true)

    const created = useRoutine.getState().routineNotes
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      id: routineNoteId('worship', '2026-12-23'),
      habit: 'worship',
      on: '2026-12-23',
      note: 'Watch creation video',
    })

    expect(
      store.setNote('worship', '2026-12-23', {
        note: 'Watch creation video',
        noteDoc: undefined,
      })
    ).toBe(false)
    expect(useRoutine.getState().routineNotes[0].updatedAt).toBe(
      created[0].updatedAt
    )

    expect(
      store.setNote('worship', '2026-12-24', {
        note: 'Watch creation video & review Proverbs 3',
        noteDoc: undefined,
      })
    ).toBe(true)
    expect(useRoutine.getState().routineNotes).toHaveLength(1)
    expect(useRoutine.getState().routineNotes[0].note).toBe(
      'Watch creation video & review Proverbs 3'
    )

    expect(
      store.setNote('worship', '2026-12-23', {
        note: undefined,
        noteDoc: undefined,
      })
    ).toBe(true)
    expect(useRoutine.getState().routineNotes).toEqual([])
    expect(useRoutine.getState().deletedRoutineRecords).toHaveLength(1)
    expect(useRoutine.getState().deletedRoutineRecords[0].id).toBe(
      'note:worship:2026-12-21'
    )
  })

  it('recreates a cleared weekly note after its deletion even on a different weekday', () => {
    const store = useRoutine.getState()
    store.setNote('worship', '2026-12-29', { note: 'Old', noteDoc: undefined })
    store.setNote('worship', '2026-12-30', {
      note: undefined,
      noteDoc: undefined,
    })
    const deleted = useRoutine.getState().deletedRoutineRecords[0]
    store.setNote('worship', '2027-01-01', { note: 'New', noteDoc: undefined })
    const restored = useRoutine.getState().routineNotes[0]
    expect(restored.id).toBe(deleted.id)
    expect(restored.updatedAt).toBeGreaterThan(deleted.deletedAt)
  })

  it('keeps notes independent of check-offs and pet coins', () => {
    const store = useRoutine.getState()
    store.setNote('worship', '2026-12-09', {
      note: 'Read Psalm 23 together',
      noteDoc: undefined,
    })

    expect(
      isChecked(
        entriesById(useRoutine.getState().routineEntries),
        'worship',
        '2026-12-09'
      )
    ).toBe(false)
    expect(
      routineCoinsOf(
        routineEarned({
          entries: useRoutine.getState().routineEntries,
          plans: [],
          adoptedOn: '2026-12-01',
          today: '2026-12-12',
        })
      )
    ).toBe(0)

    expect(store.check('worship', '2026-12-09')).toBe(true)
    expect(store.uncheck('worship', '2026-12-09')).toBe(true)
    expect(useRoutine.getState().routineEntries).toEqual([])
    expect(useRoutine.getState().routineNotes).toHaveLength(1)
    expect(useRoutine.getState().routineNotes[0].note).toBe(
      'Read Psalm 23 together'
    )

    expect(store.check('worship', '2026-12-09')).toBe(true)
    expect(
      store.setNote('worship', '2026-12-09', {
        note: undefined,
        noteDoc: undefined,
      })
    ).toBe(true)
    expect(useRoutine.getState().routineNotes).toEqual([])
    expect(useRoutine.getState().routineEntries).toHaveLength(1)
  })
})
