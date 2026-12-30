import { describe, expect, it } from 'vitest'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import { RecurringPlanFrequencies, type RecurringPlan } from '@/types/timeEntry'
import { recurringFieldChanges, seriesExceptions } from './recurringEdit'

const day = new Date(2026, 8, 15, 12)
const plan: RecurringPlan = {
  id: 'plan',
  startDate: normalizeDateForStorage(new Date(2026, 8, 1)),
  minutes: 60,
  startTimeInMinutes: 540,
  note: 'Regular note',
  recurrence: {
    frequency: RecurringPlanFrequencies.WEEKLY,
    interval: 1,
    endDate: null,
  },
  overrides: [
    {
      date: normalizeDateForStorage(day),
      minutes: 45,
      note: 'For this date only',
    },
  ],
  deletedDates: [normalizeDateForStorage(new Date(2026, 8, 22))],
  seriesBuddies: ['anna'],
  buddyDates: { '2026-09-08': [], '2026-09-15': ['bob'] },
}

describe('editing a recurring Plan from an exception', () => {
  it('does not copy that date’s private note or hours across the series when inviting', () => {
    const edit = recurringFieldChanges(plan, day, {
      minutes: 45,
      startTimeInMinutes: 540,
      note: 'For this date only',
    })
    expect(edit.changed).toBe(false)
    expect(edit.series).toMatchObject({ minutes: 60, note: 'Regular note' })
  })

  it('keeps date-specific invitations, overrides and skips on the right side of a split', () => {
    const earlier = seriesExceptions(plan, day, 'before')
    const later = seriesExceptions(plan, day, 'from')
    expect(earlier).toEqual({
      buddyDates: { '2026-09-08': [] },
      overrides: [],
      deletedDates: [],
    })
    expect(later.buddyDates).toEqual({ '2026-09-15': ['bob'] })
    expect(later.overrides?.[0].date).toEqual(day)
    expect(later.deletedDates?.[0]).toEqual(new Date(2026, 8, 22, 12))
  })
})
