import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

import {
  applyDayEdits,
  collectExistingMonthPlans,
  collectPastDays,
  monthWeeks,
  orderedWeekdays,
  otherWeekdays,
  planDayMaxMinutes,
  planTargetMonth,
  summarizeProposedPlans,
} from '@/lib/monthPlanner'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import {
  RecurringPlanFrequencies,
  type DayPlan,
  type RecurringPlan,
} from '@/types/timeEntry'

describe('planTargetMonth', () => {
  it('plans this month while a week or more is left', () => {
    expect(planTargetMonth(new Date(2026, 9, 5))).toEqual({
      year: 2026,
      month: 9,
    })

    expect(planTargetMonth(new Date(2026, 9, 25))).toEqual({
      year: 2026,
      month: 9,
    })
  })

  it('plans next month in the last few days', () => {
    expect(planTargetMonth(new Date(2026, 9, 26))).toEqual({
      year: 2026,
      month: 10,
    })
  })

  it('rolls over into the next year', () => {
    expect(planTargetMonth(new Date(2026, 11, 30))).toEqual({
      year: 2027,
      month: 0,
    })
  })
})

describe('otherWeekdays', () => {
  it('returns every weekday not given', () => {
    expect(otherWeekdays([1, 3, 6])).toEqual([0, 2, 4, 5])
  })

  it('returns nothing when every day is given', () => {
    expect(otherWeekdays([0, 1, 2, 3, 4, 5, 6])).toEqual([])
  })
})

describe('orderedWeekdays', () => {
  it('starts on the Start of Week', () => {
    expect(orderedWeekdays(0)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(orderedWeekdays(1)).toEqual([1, 2, 3, 4, 5, 6, 0])
  })
})

describe('monthWeeks', () => {
  it('pads the first and last weeks to seven cells', () => {
    const weeks = monthWeeks({ year: 2026, month: 9 }, 0)
    expect(weeks.every((week) => week.length === 7)).toBe(true)
    expect(weeks[0].slice(0, 4)).toEqual([null, null, null, null])
    expect(weeks[0][4]).toEqual({ day: 1, weekday: 4 })
    const cells = weeks.flat().filter((cell) => cell !== null)
    expect(cells).toHaveLength(31)
  })

  it('aligns to a Monday Start of Week', () => {
    const weeks = monthWeeks({ year: 2026, month: 9 }, 1)
    expect(weeks[0].slice(0, 3)).toEqual([null, null, null])
    expect(weeks[0][3]?.day).toBe(1)
  })
})

describe('applyDayEdits', () => {
  const proposed = [
    { day: 9, minutes: 360 },
    { day: 3, minutes: 360 },
    { day: 10, minutes: 120 },
  ]

  it('returns the proposal sorted by day when nothing is edited', () => {
    expect(applyDayEdits(proposed, new Map())).toEqual([
      { day: 3, minutes: 360, fromAssistant: true },
      { day: 9, minutes: 360, fromAssistant: true },
      { day: 10, minutes: 120, fromAssistant: true },
    ])
  })

  it('replaces, clears and adds days, marking hand-planned ones', () => {
    const edits = new Map([
      [3, 90],
      [9, 0],
      [14, 120],
    ])
    expect(applyDayEdits(proposed, edits)).toEqual([
      { day: 3, minutes: 90, fromAssistant: true },
      { day: 10, minutes: 120, fromAssistant: true },
      { day: 14, minutes: 120, fromAssistant: false },
    ])
  })
})

describe('planDayMaxMinutes', () => {
  it('covers a long day and stretches for longer plans', () => {
    expect(planDayMaxMinutes(120)).toBe(480)
    expect(planDayMaxMinutes(570)).toBe(600)
  })
})

describe('collectPastDays', () => {
  it('marks days before today in the current month and leaves today and future open', () => {
    const past = collectPastDays(
      { year: 2026, month: 11 },
      new Date(2026, 11, 13)
    )
    expect(past.has(1)).toBe(true)
    expect(past.has(12)).toBe(true)
    expect(past.has(13)).toBe(false)
    expect(past.has(31)).toBe(false)
  })

  it('returns empty for future months', () => {
    const past = collectPastDays(
      { year: 2027, month: 0 },
      new Date(2026, 11, 13)
    )
    expect(past.size).toBe(0)
  })
})

describe('collectExistingMonthPlans', () => {
  it('includes both one-time and recurring plans while skipping past and logged days', () => {
    const target = { year: 2026, month: 11 }
    const dayPlans: DayPlan[] = [
      {
        id: 'past-plan',
        date: normalizeDateForStorage('2026-12-10'),
        minutes: 120,
      },
      {
        id: 'logged-plan',
        date: normalizeDateForStorage('2026-12-14'),
        minutes: 120,
      },
      {
        id: 'future-plan',
        date: normalizeDateForStorage('2026-12-16'),
        minutes: 180,
      },
    ]
    const recurringPlans: RecurringPlan[] = [
      {
        id: 'weekly-tue',
        startDate: normalizeDateForStorage('2026-12-01'),
        minutes: 120,
        recurrence: {
          frequency: RecurringPlanFrequencies.WEEKLY,
          interval: 1,
          endDate: null,
        },
      },
    ]
    const pastDays = collectPastDays(target, new Date(2026, 11, 13))
    const loggedDays = new Set([14])

    const existing = collectExistingMonthPlans({
      target,
      dayPlans,
      recurringPlans,
      pastDays,
      loggedDays,
    })

    expect(existing.has(10)).toBe(false)
    expect(existing.has(14)).toBe(false)
    expect(existing.get(16)).toBe(180)
    expect(existing.get(15)).toBe(120)
    expect(existing.get(22)).toBe(120)
    expect(existing.get(29)).toBe(120)
    expect(existing.has(8)).toBe(false)
  })
})

describe('summarizeProposedPlans', () => {
  const target = { year: 2026, month: 11 }

  it('summarizes empty proposals', () => {
    expect(summarizeProposedPlans([], target)).toEqual({
      count: 0,
      totalMinutes: 0,
      uniformMinutes: null,
      singleDate: null,
    })
  })

  it('identifies single-day proposals with date', () => {
    const summary = summarizeProposedPlans(
      [{ day: 19, minutes: 180, fromAssistant: true }],
      target
    )
    expect(summary.count).toBe(1)
    expect(summary.totalMinutes).toBe(180)
    expect(summary.uniformMinutes).toBe(180)
    expect(summary.singleDate?.getDate()).toBe(19)
  })

  it('identifies uniform vs varied multi-day proposals', () => {
    const uniform = summarizeProposedPlans(
      [
        { day: 15, minutes: 120, fromAssistant: true },
        { day: 17, minutes: 120, fromAssistant: true },
      ],
      target
    )
    expect(uniform.uniformMinutes).toBe(120)
    expect(uniform.totalMinutes).toBe(240)
    expect(uniform.singleDate).toBeNull()

    const varied = summarizeProposedPlans(
      [
        { day: 15, minutes: 180, fromAssistant: true },
        { day: 17, minutes: 240, fromAssistant: true },
      ],
      target
    )
    expect(varied.uniformMinutes).toBeNull()
    expect(varied.totalMinutes).toBe(420)
  })
})
