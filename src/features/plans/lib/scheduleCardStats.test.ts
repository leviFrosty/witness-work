import { describe, expect, it } from 'vitest'
import { RecurringPlanFrequencies } from '@/lib/recurrence'
import type { DayPlan, RecurringPlan, TimeEntry } from '@/types/timeEntry'
import type { BuddyDayMarker } from '@/features/buddies/lib/calendarMarkers'
import type { Buddy } from '@/features/buddies/lib/state'
import {
  computeLeftToPlan,
  computeMonthAvailability,
  computeMonthBuddyPlans,
  computeMonthFollowThrough,
  computeMonthPlannedSummary,
  computeMonthRecurringSummary,
  computeUpcomingMonthPlans,
} from '@/features/plans/lib/scheduleCardStats'

const storedDate = (iso: string) => new Date(`${iso}T12:00:00.000Z`)

const dayPlan = (
  id: string,
  iso: string,
  minutes: number,
  title?: string
): DayPlan => ({
  id,
  date: storedDate(iso),
  minutes,
  title,
  updatedAt: Date.now(),
})

const entry = (
  id: string,
  iso: string,
  hours: number,
  minutes = 0
): TimeEntry => ({
  id,
  date: storedDate(iso),
  hours,
  minutes,
})

const recurring = (
  overrides: Partial<RecurringPlan> & { id: string }
): RecurringPlan => ({
  startDate: storedDate('2026-12-05'),
  minutes: 120,
  recurrence: {
    frequency: RecurringPlanFrequencies.WEEKLY,
    interval: 1,
    endDate: null,
  },
  updatedAt: Date.now(),
  ...overrides,
})

describe('scheduleCardStats', () => {
  const today = new Date(2026, 11, 12)

  it('computes month follow-through across completed, partial, missed, and upcoming plans', () => {
    const result = computeMonthFollowThrough({
      month: 11,
      year: 2026,
      today,
      reports: [entry('r1', '2026-12-02', 2), entry('r2', '2026-12-04', 1)],
      dayPlans: [
        dayPlan('p1', '2026-12-02', 120),
        dayPlan('p2', '2026-12-04', 120),
        dayPlan('p3', '2026-12-08', 120),
        dayPlan('p4', '2026-12-15', 120),
      ],
      recurringPlans: [],
    })

    expect(result).toEqual({
      tense: 'present',
      completed: 1,
      partial: 1,
      missed: 1,
      upcoming: 1,
      pastPlanned: 3,
      totalPlannedDays: 4,
    })
  })

  it('ignores rollover entries when classifying follow-through days', () => {
    const result = computeMonthFollowThrough({
      month: 10,
      year: 2026,
      today: new Date(2026, 11, 5),
      reports: [
        entry('r-first', '2026-11-01', 1),
        {
          ...entry('roll-in', '2026-11-01', 1),
          rollover: true,
        },
        entry('r-last', '2026-11-30', 2),
        {
          ...entry('roll-out', '2026-11-30', 0, -30),
          rollover: true,
        },
        {
          ...entry('roll-only', '2026-11-15', 2),
          rollover: true,
        },
      ],
      dayPlans: [
        dayPlan('p-first', '2026-11-01', 120),
        dayPlan('p-mid', '2026-11-15', 120),
        dayPlan('p-last', '2026-11-30', 120),
      ],
      recurringPlans: [],
    })

    expect(result).toEqual({
      tense: 'past',
      completed: 1,
      partial: 1,
      missed: 1,
      upcoming: 0,
      pastPlanned: 3,
      totalPlannedDays: 3,
    })
  })

  it('computes left to plan dividing gap across remaining unplanned open days', () => {
    const result = computeLeftToPlan({
      month: 11,
      year: 2026,
      today,
      standardGapMinutes: 900,
      dayPlans: [
        dayPlan('p1', '2026-12-15', 120),
        dayPlan('p2', '2026-12-18', 120),
      ],
      recurringPlans: [],
      offDays: [0],
    })

    expect(result).toEqual({
      tense: 'present',
      gapMinutes: 900,
      openDaysRemaining: 15,
      perOpenDayMinutes: 60,
      state: 'gap',
    })

    expect(
      computeLeftToPlan({
        month: 11,
        year: 2026,
        today,
        standardGapMinutes: 0,
        dayPlans: [],
        recurringPlans: [],
        offDays: [],
      }).state
    ).toBe('covered')
  })

  it('computes month planned summary and upcoming planned days', () => {
    const dayPlans = [
      dayPlan('p1', '2026-12-05', 120, 'Group'),
      dayPlan('p2', '2026-12-13', 120, 'Cart witnessing'),
      dayPlan('p3', '2026-12-16', 180, 'Letter writing'),
    ]
    const summary = computeMonthPlannedSummary({
      month: 11,
      year: 2026,
      today,
      reports: [entry('r1', '2026-12-05', 2)],
      dayPlans,
      recurringPlans: [],
    })

    expect(summary).toEqual({
      tense: 'present',
      totalPlannedMinutes: 420,
      plannedDays: 3,
      upcomingPlannedMinutes: 300,
      upcomingDays: 2,
      loggedMinutes: 120,
    })

    const upcoming = computeUpcomingMonthPlans({
      month: 11,
      year: 2026,
      today,
      dayPlans,
      recurringPlans: [],
      limit: 3,
    })
    expect(
      upcoming.map((u) => ({
        dateKey: u.dateKey,
        minutes: u.minutes,
        titles: u.titles,
      }))
    ).toEqual([
      { dateKey: '2026-12-13', minutes: 120, titles: ['Cart witnessing'] },
      { dateKey: '2026-12-16', minutes: 180, titles: ['Letter writing'] },
    ])
  })

  it('computes recurring plans summary for the month', () => {
    const summary = computeMonthRecurringSummary({
      month: 11,
      year: 2026,
      recurringPlans: [recurring({ id: 'rec-sat', title: 'Saturday group' })],
    })

    expect(summary.totalMonthlyMinutes).toBe(480)
    expect(summary.plans).toHaveLength(1)
    expect(summary.plans[0]).toMatchObject({
      id: 'rec-sat',
      title: 'Saturday group',
      occurrences: 4,
      monthlyMinutes: 480,
    })
  })

  it('computes month availability respecting off days', () => {
    const availability = computeMonthAvailability({
      month: 11,
      year: 2026,
      today,
      offDays: [0],
      meetingDays: [3, 6],
    })
    expect(availability).toEqual({
      tense: 'present',
      openDaysRemaining: 17,
      totalOpenDays: 27,
      offDays: [0],
      meetingDays: [3, 6],
    })
  })

  it('computes buddy plan days in the month', () => {
    const buddy = {
      inboxId: 'b1',
      name: 'Sam',
      status: 'active',
    } as unknown as Buddy
    const markers: Record<string, BuddyDayMarker> = {
      '2026-12-13': { withBuddies: [buddy], goingOut: [] },
      '2026-12-19': { withBuddies: [], goingOut: [buddy] },
      '2027-01-02': { withBuddies: [buddy], goingOut: [] },
    }
    const result = computeMonthBuddyPlans({
      month: 11,
      year: 2026,
      today,
      buddyMarkers: markers,
      nameOf: (b) => b.name ?? 'Buddy',
    })
    expect(result.totalDays).toBe(2)
    expect(result.togetherDays).toBe(1)
    expect(
      result.upcoming.map((u) => ({
        dateKey: u.dateKey,
        isTogether: u.isTogether,
      }))
    ).toEqual([
      { dateKey: '2026-12-13', isTogether: true },
      { dateKey: '2026-12-19', isTogether: false },
    ])
  })
})
