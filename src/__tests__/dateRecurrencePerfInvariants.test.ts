import moment from 'moment'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: {
    OS: 'ios',
    select: (o: Record<string, unknown>) => o.ios ?? o.default,
  },
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/locales', () => ({ default: { t: (k: string) => k } }))

import {
  calendarDaysBetween,
  combineDateAndStartTime,
  localDayKey,
  momentStoredDate,
  normalizeDateForStorage,
  storedDateParts,
  storedDateToLocalDate,
  storedDayKey,
} from '@/lib/normalizeDate'
import {
  daysInCalendarMonth,
  getPlansIntersectingDay,
  plannedMinutesForDay,
  plannedMinutesForIntersectingPlans,
  plannedMinutesThroughDayForMonth,
  plannedMinutesThroughEachDayOfMonth,
  RecurringPlanFrequencies,
  weekdayFromEpochDay,
} from '@/lib/recurrence'
import {
  adjustedMinutesFromDetailed,
  adjustedMinutesWithCreditCap,
  getTotalMinutesDetailedForSpecificMonth,
  ldcMinutesForSpecificMonth,
  otherMinutesForSpecificMonth,
  standardMinutesForSpecificMonth,
} from '@/lib/serviceReport'
import { loggedMinutesThroughEachDayOfMonth } from '@/lib/scheduleStatus'
import { serviceStreak, streakHistory } from '@/lib/serviceStreak'
import { computeProjectedTotal } from '@/lib/projectedTotal'
import { contributionGrid } from '@/lib/contributionGrid'
import { weekHasDaysAhead } from '@/lib/copyLastWeekPlans'
import { weekNeedsPlan } from '@/lib/weekPlanReminders'
import {
  buildSignData,
  nextPlannedDay,
  visitCountsForMonth,
} from '@/features/pet/lib/signData'
import type {
  DayPlan,
  RecurringPlan,
  TimeEntriesByYear,
  TimeEntry,
} from '@/types/timeEntry'
import type { Visit } from '@/types/visit'

describe('date & recurrence perf invariants', () => {
  it('normalizeDate fast paths match moment semantics on edge cases', () => {
    const samples: (Date | string)[] = [
      new Date(Date.UTC(2024, 1, 29, 12, 0, 0, 0)),
      new Date(Date.UTC(2025, 11, 31, 12, 0, 0, 0)),
      new Date(2026, 0, 1, 0, 5, 0),
      new Date(2026, 5, 15, 23, 55, 0),
      '2024-02-29T12:00:00.000Z',
      '2026-06-15',
      '2026-02-31',
    ]

    for (const sample of samples) {
      const m = moment(sample)
      const expectedNormalized = new Date(
        Date.UTC(m.year(), m.month(), m.date(), 12, 0, 0, 0)
      )
      const actualNormalized = normalizeDateForStorage(sample)
      if (Number.isNaN(expectedNormalized.getTime())) {
        expect(Number.isNaN(actualNormalized.getTime())).toBe(true)
      } else {
        expect(actualNormalized.getTime()).toBe(expectedNormalized.getTime())
      }

      const expectedStoredKey = momentStoredDate(sample).format('YYYY-MM-DD')
      expect(storedDayKey(sample)).toBe(expectedStoredKey)
      expect(localDayKey(sample)).toBe(moment(sample).format('YYYY-MM-DD'))

      const parts = storedDateParts(sample)
      const mStored = momentStoredDate(sample)
      if (mStored.isValid()) {
        expect(parts).toEqual({
          year: mStored.year(),
          month: mStored.month(),
          day: mStored.date(),
        })
        expect(storedDateToLocalDate(sample).getTime()).toBe(
          new Date(
            mStored.year(),
            mStored.month(),
            mStored.date(),
            12
          ).getTime()
        )
        expect(combineDateAndStartTime(sample, 540).getTime()).toBe(
          new Date(
            mStored.year(),
            mStored.month(),
            mStored.date(),
            9,
            0,
            0,
            0
          ).getTime()
        )
      } else {
        expect(parts).toBeNull()
      }
    }

    expect(
      Number.isNaN(normalizeDateForStorage(new Date('bad')).getTime())
    ).toBe(true)
    expect(storedDateParts(new Date('bad'))).toBeNull()
    expect(
      calendarDaysBetween(new Date(2024, 1, 28), new Date(2024, 2, 1))
    ).toBe(2)
    expect(
      calendarDaysBetween(new Date(2025, 1, 28), new Date(2025, 2, 1))
    ).toBe(1)
  })

  it('MONTHLY_BY_WEEKDAY integer math matches moment reference across leap and non-leap years', () => {
    const configs = [
      { weekday: 0, weekOfMonth: 1 },
      { weekday: 3, weekOfMonth: 2 },
      { weekday: 5, weekOfMonth: 4 },
      { weekday: 6, weekOfMonth: 5 },
      { weekday: 0, weekOfMonth: -1 },
      { weekday: 4, weekOfMonth: -1 },
    ]

    const plans: RecurringPlan[] = configs.map((cfg, idx) => ({
      id: `p-${idx}`,
      startDate: new Date(Date.UTC(2024, 0, 1, 12)),
      minutes: 60,
      recurrence: {
        frequency: RecurringPlanFrequencies.MONTHLY_BY_WEEKDAY,
        interval: 1,
        endDate: null,
        monthlyByWeekdayConfig: cfg,
      },
    }))

    for (let year = 2024; year <= 2025; year++) {
      for (let month = 0; month < 12; month++) {
        const days = daysInCalendarMonth(year, month)
        for (let day = 1; day <= days; day++) {
          const d = new Date(year, month, day, 12)
          const matched = getPlansIntersectingDay(d, plans)
          const m = moment.utc(Date.UTC(year, month, day, 12))

          const expected = plans.filter((p) => {
            const cfg = p.recurrence.monthlyByWeekdayConfig!
            if (m.day() !== cfg.weekday) return false
            if (cfg.weekOfMonth === -1) {
              return m.clone().endOf('month').date() - m.date() < 7
            }
            const first = m.clone().startOf('month')
            while (first.day() !== cfg.weekday) first.add(1, 'day')
            return m.diff(first, 'weeks') + 1 === cfg.weekOfMonth
          })

          expect(matched.map((p) => p.id)).toEqual(expected.map((p) => p.id))
        }
      }
    }
  })

  it('plannedMinutesForIntersectingPlans and month cumulative helpers match plannedMinutesForDay', () => {
    const dayPlans: DayPlan[] = [
      { id: 'd1', date: new Date(Date.UTC(2026, 5, 3, 12)), minutes: 45 },
      { id: 'd2', date: new Date(Date.UTC(2026, 5, 10, 12)), minutes: 90 },
    ]
    const recurringPlans: RecurringPlan[] = [
      {
        id: 'r1',
        startDate: new Date(Date.UTC(2026, 5, 1, 12)),
        minutes: 120,
        recurrence: {
          frequency: RecurringPlanFrequencies.WEEKLY,
          interval: 1,
          endDate: null,
        },
        deletedDates: [new Date(Date.UTC(2026, 5, 15, 12))],
        overrides: [
          { date: new Date(Date.UTC(2026, 5, 8, 12)), minutes: 60 },
          { date: new Date(Date.UTC(2026, 5, 22, 12)), minutes: -10 },
        ],
      },
    ]

    const cumulative = plannedMinutesThroughEachDayOfMonth(
      5,
      2026,
      dayPlans,
      recurringPlans
    )
    expect(cumulative).toHaveLength(30)

    let running = 0
    for (let day = 1; day <= 30; day++) {
      const date = new Date(2026, 5, day, 12)
      const matchingDayPlans = dayPlans.filter(
        (p) => storedDateParts(p.date)?.day === day
      )
      const intersecting = getPlansIntersectingDay(date, recurringPlans)
      const viaAll = plannedMinutesForDay(
        date,
        matchingDayPlans,
        recurringPlans
      )
      const viaIntersecting = plannedMinutesForIntersectingPlans(
        date,
        matchingDayPlans,
        intersecting
      )
      expect(viaIntersecting).toBe(viaAll)
      running += viaAll
      expect(cumulative[day - 1]).toBe(running)
      expect(
        plannedMinutesThroughDayForMonth(5, 2026, day, dayPlans, recurringPlans)
      ).toBe(running)
    }
  })

  it('single-pass month report math and prefix-sum loggedMinutesThroughEachDayOfMonth respect caps', () => {
    const entries: TimeEntry[] = [
      {
        id: '1',
        hours: 20,
        minutes: 0,
        date: new Date(Date.UTC(2026, 5, 2, 12)),
      },
      {
        id: '2',
        hours: 10,
        minutes: 30,
        date: new Date(Date.UTC(2026, 5, 5, 12)),
        categoryId: 'ldc',
        credit: true,
      },
      {
        id: '3',
        hours: 25,
        minutes: 0,
        date: new Date(Date.UTC(2026, 5, 12, 12)),
        categoryId: 'school',
        tag: 'School',
        credit: true,
      },
      {
        id: '4',
        hours: 5,
        minutes: 15,
        date: new Date(Date.UTC(2026, 5, 15, 12)),
        categoryId: 'other-nc',
        tag: 'OtherNC',
        credit: false,
      },
      {
        id: '5',
        hours: 40,
        minutes: 0,
        date: new Date(Date.UTC(2026, 5, 20, 12)),
      },
      {
        id: '6',
        hours: 9,
        minutes: 0,
        date: new Date(Date.UTC(2026, 4, 29, 12)),
      },
    ]

    const detailed = getTotalMinutesDetailedForSpecificMonth(entries, 5, 2026)
    expect(detailed.standardWithoutOtherMinutes).toBe(
      standardMinutesForSpecificMonth(entries, 5, 2026)
    )
    expect(detailed.ldc).toBe(ldcMinutesForSpecificMonth(entries, 5, 2026))
    expect(detailed.other.reports).toEqual(
      otherMinutesForSpecificMonth(entries, 5, 2026)
    )
    expect(adjustedMinutesFromDetailed(detailed, 55 * 60)).toEqual(
      adjustedMinutesWithCreditCap(entries, 5, 2026, 55 * 60)
    )

    const reportsByYear: TimeEntriesByYear = { 2026: { 5: entries } }
    const series = loggedMinutesThroughEachDayOfMonth({
      month: 5,
      year: 2026,
      serviceReports: reportsByYear,
      publisher: 'regularPioneer',
      creditLimit: { enabled: false, customLimitHours: 55 },
    })
    expect(series).toHaveLength(30)
    expect(series[1]).toBe(1200)
    expect(series[4]).toBe(1830)
    expect(series[11]).toBe(3300)
    expect(series[14]).toBe(3300)
    expect(series[19]).toBe(3915)
  })

  it('serviceStreak caches multiple dates per record set and updates when records change', () => {
    const reports: TimeEntriesByYear = {
      2026: {
        5: [
          {
            id: 'r1',
            hours: 2,
            minutes: 0,
            date: new Date(Date.UTC(2026, 5, 1, 12)),
          },
          {
            id: 'r2',
            hours: 2,
            minutes: 0,
            date: new Date(Date.UTC(2026, 5, 8, 12)),
          },
          {
            id: 'r3',
            hours: 2,
            minutes: 0,
            date: new Date(Date.UTC(2026, 5, 15, 12)),
          },
        ],
      },
    }
    const dayPlans: DayPlan[] = []
    const recurringPlans: RecurringPlan[] = [
      {
        id: 'rp1',
        startDate: new Date(Date.UTC(2026, 5, 1, 12)),
        minutes: 120,
        recurrence: {
          frequency: RecurringPlanFrequencies.WEEKLY,
          interval: 1,
          endDate: null,
        },
      },
    ]

    const records = { serviceReports: reports, dayPlans, recurringPlans }
    const d1 = new Date(2026, 5, 15, 12)
    const d2 = new Date(2026, 5, 22, 12)
    const s1 = serviceStreak('plans', records, d1)
    const s2 = serviceStreak('plans', records, d2)
    expect(s1.count).toBe(3)
    expect(s1.due?.period).toBe('2026-06-22')
    expect(s1.due?.endsAt.getTime()).toBe(
      new Date(2026, 5, 24, 0, 0, 0, 0).getTime()
    )
    expect(s2.count).toBe(3)
    expect(serviceStreak('plans', records, d1)).toBe(s1)
    expect(serviceStreak('plans', records, d2)).toBe(s2)

    const hist = streakHistory('plans', records, d1)
    expect(hist.kept).toEqual(['2026-06-01', '2026-06-08', '2026-06-15'])
    expect(hist.best).toBe(3)
  })

  it('projectedTotal offDays math, contributionGrid, weekHasDaysAhead, weekNeedsPlan, and signData stay exact', () => {
    const proj = computeProjectedTotal({
      scope: { kind: 'month', year: 2024, month: 1 },
      today: new Date(2024, 1, 1, 12),
      goalMinutes: 200 * 60,
      loggedMonths: [{ year: 2024, month: 1, standard: 60, credit: 0 }],
      dayPlans: [],
      recurringPlans: [],
      categories: [],
      creditCapMinutes: null,
      offDays: [0, 6, 0],
    })
    expect(proj.state).toBe('unreachable_gap')

    const projReachable = computeProjectedTotal({
      scope: { kind: 'month', year: 2024, month: 1 },
      today: new Date(2024, 1, 1, 12),
      goalMinutes: 127 * 60,
      loggedMonths: [{ year: 2024, month: 1, standard: 60, credit: 0 }],
      dayPlans: [],
      recurringPlans: [],
      categories: [],
      creditCapMinutes: null,
      offDays: [0, 6],
    })
    expect(projReachable.state).toBe('reachable_gap')

    const gridNow = new Date(2026, 2, 11, 15, 30)
    const daily = new Map<string, number>([
      ['2026-03-09', 60],
      ['2026-03-11', 240],
      ['2026-03-12', 300],
    ])
    const grid = contributionGrid(daily, 4, gridNow)
    expect(grid).toHaveLength(4)
    expect(grid[3][0].minutes).toBe(60)
    expect(grid[3][0].future).toBe(false)
    expect(grid[3][0].level).toBe(1)
    expect(grid[3][2].minutes).toBe(240)
    expect(grid[3][2].future).toBe(false)
    expect(grid[3][2].level).toBe(4)
    expect(grid[3][3].future).toBe(true)

    const wed = new Date(2026, 5, 10, 12)
    for (let sow = 0; sow < 7; sow++) {
      expect(weekHasDaysAhead(wed, sow, new Date(2026, 5, 13, 12))).toBe(
        weekHasDaysAhead(wed, sow, '2026-06-13')
      )
      expect(weekHasDaysAhead(wed, sow, new Date(2026, 5, 18, 12))).toBe(
        weekHasDaysAhead(wed, sow, '2026-06-18')
      )
    }

    expect(
      weekNeedsPlan('invalid', {
        dayPlans: [],
        recurringPlans: [],
        offDays: [],
      })
    ).toBe(false)
    expect(
      weekNeedsPlan('2026-06-14', {
        dayPlans: [
          { id: 'dp', date: new Date(Date.UTC(2026, 5, 18, 12)), minutes: 60 },
        ],
        recurringPlans: [],
        offDays: [],
      })
    ).toBe(false)
    expect(
      weekNeedsPlan('2026-06-14', {
        dayPlans: [],
        recurringPlans: [],
        offDays: [],
      })
    ).toBe(true)

    const visits: Visit[] = [
      {
        id: 'v1',
        contact: { id: 'c1' },
        date: new Date(2026, 4, 10, 10),
        isBibleStudy: false,
      },
      {
        id: 'v2',
        contact: { id: 'c1' },
        date: new Date(2026, 5, 2, 10),
        isBibleStudy: false,
      },
      {
        id: 'v3',
        contact: { id: 'c2' },
        date: new Date(2026, 5, 3, 10),
        isBibleStudy: false,
        notAtHome: true,
      },
      {
        id: 'v4',
        contact: { id: 'c1' },
        date: new Date(2026, 5, 4, 10),
        isBibleStudy: false,
        receivedAt: Date.now(),
      },
    ]
    expect(visitCountsForMonth(visits, new Date(2026, 5, 15, 12))).toEqual({
      conversations: 1,
      returnVisits: 1,
    })
    expect(
      nextPlannedDay(
        new Date(2025, 11, 30, 12),
        [{ id: 'ny', date: new Date(Date.UTC(2026, 0, 2, 12)), minutes: 90 }],
        []
      )
    ).toEqual({ day: 2, minutes: 90 })

    const sign = buildSignData({
      today: new Date(2026, 5, 15, 12),
      serviceReports: {
        2026: {
          5: [
            {
              id: 'm1',
              hours: 3,
              minutes: 30,
              date: new Date(Date.UTC(2026, 5, 10, 12)),
            },
          ],
        },
      },
      dayPlans: [],
      recurringPlans: [],
      visits,
      publisher: 'regularPioneer',
      creditLimit: { enabled: false, customLimitHours: 55 },
      monthGoalHours: 50,
      digits: 'latn',
    })
    expect(sign.monthMinutes).toBe(210)
    expect(sign.yearBars[sign.currentMonthIndex]).toBe(3.5)
    expect(weekdayFromEpochDay(0)).toBe(4)
    expect(weekdayFromEpochDay(-1)).toBe(3)
  })
})
