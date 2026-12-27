import type { DigitSystem } from '@/lib/digits'
import { dayPlansByDayKey } from '@/lib/dayPlansByDay'
import { localDayKey } from '@/lib/normalizeDate'
import {
  daysInCalendarMonth,
  plannedMinutesForDayParts,
  weekdayFromEpochDay,
  type RecurringPlan,
} from '@/lib/recurrence'
import {
  adjustedMinutesForSpecificMonth,
  getMonthsReports,
  isCountableEntry,
} from '@/lib/serviceReport'
import { getServiceYearFromDate } from '@/lib/serviceYear'
import type { Publisher } from '@/types/publisher'
import type { DayPlan, TimeEntriesByYear } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import type { SignData } from '@/features/pet/art'

const MS_PER_DAY = 86_400_000
const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))

export const NEXT_PLAN_LOOKAHEAD_DAYS = 60

export type SignDataInput = {
  today: Date
  serviceReports: TimeEntriesByYear
  dayPlans: readonly DayPlan[]
  recurringPlans: readonly RecurringPlan[]
  visits: readonly Visit[]

  publisher: Publisher
  creditLimit: { enabled: boolean; customLimitHours: number }

  monthGoalHours: number
  digits: DigitSystem
}

export function serviceYearMonths(
  today: Date
): { month: number; year: number }[] {
  const serviceYear = getServiceYearFromDate(today)
  return Array.from({ length: 12 }, (_, i) => {
    const month = (8 + i) % 12
    return { month, year: month >= 8 ? serviceYear : serviceYear + 1 }
  })
}

export function nextPlannedDay(
  today: Date,
  dayPlans: readonly DayPlan[],
  recurringPlans: readonly RecurringPlan[]
): { day: number; minutes: number } | null {
  const byDay = dayPlansByDayKey(dayPlans)
  let year = today.getFullYear()
  let month = today.getMonth()
  let day = today.getDate()
  let monthDays = daysInCalendarMonth(year, month)
  let epochDay = Date.UTC(year, month, day) / MS_PER_DAY
  let weekday = weekdayFromEpochDay(epochDay)

  for (let d = 0; d <= NEXT_PLAN_LOOKAHEAD_DAYS; d++) {
    const key = `${year}-${pad2(month + 1)}-${pad2(day)}`
    const minutes = plannedMinutesForDayParts(
      year,
      month,
      day,
      epochDay,
      weekday,
      byDay.get(key),
      recurringPlans
    )
    if (minutes > 0) return { day, minutes }
    day++
    epochDay++
    weekday = weekday === 6 ? 0 : weekday + 1
    if (day > monthDays) {
      day = 1
      month++
      if (month === 12) {
        month = 0
        year++
      }
      monthDays = daysInCalendarMonth(year, month)
    }
  }
  return null
}

type VisitMonthSummaryCache = {
  tzOffset: number
  byMonth: Map<string, { conversations: number; returnVisits: number }>
}

const visitMonthSummaryCache = new WeakMap<
  readonly Visit[],
  VisitMonthSummaryCache
>()

function getVisitMonthSummaries(
  visits: readonly Visit[],
  tzOffset: number
): Map<string, { conversations: number; returnVisits: number }> {
  const cached = visitMonthSummaryCache.get(visits)
  if (cached && cached.tzOffset === tzOffset) return cached.byMonth

  const firstDay = new Map<string, string>()
  const days = new Array<string>(visits.length)
  for (let i = 0; i < visits.length; i++) {
    const visit = visits[i]
    const day = localDayKey(visit.date)
    days[i] = day
    const first = firstDay.get(visit.contact.id)
    if (!first || day < first) firstDay.set(visit.contact.id, day)
  }

  const byMonth = new Map<
    string,
    { conversations: number; returnVisits: number }
  >()
  for (let i = 0; i < visits.length; i++) {
    const visit = visits[i]
    if (visit.receivedAt !== undefined) continue
    const day = days[i]
    const month = day.slice(0, 7)
    let bucket = byMonth.get(month)
    if (!bucket) {
      bucket = { conversations: 0, returnVisits: 0 }
      byMonth.set(month, bucket)
    }
    if (visit.notAtHome !== true) bucket.conversations++
    if (day > (firstDay.get(visit.contact.id) ?? day)) bucket.returnVisits++
  }

  visitMonthSummaryCache.set(visits, { tzOffset, byMonth })
  return byMonth
}

export function visitCountsForMonth(
  visits: readonly Visit[],
  today: Date
): { conversations: number; returnVisits: number } {
  const month = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}`
  const bucket = getVisitMonthSummaries(visits, today.getTimezoneOffset()).get(
    month
  )
  return bucket
    ? { conversations: bucket.conversations, returnVisits: bucket.returnVisits }
    : { conversations: 0, returnVisits: 0 }
}

export function buildSignData(input: SignDataInput): SignData {
  const { serviceReports, publisher, creditLimit } = input
  const minutesIn = ({ month, year }: { month: number; year: number }) =>
    adjustedMinutesForSpecificMonth(
      getMonthsReports(serviceReports, month, year),
      month,
      year,
      publisher,
      creditLimit
    ).value

  const months = serviceYearMonths(input.today)
  const minutesByMonth = months.map(minutesIn)
  const sharedMonths = months.map((m) =>
    getMonthsReports(serviceReports, m.month, m.year).some(isCountableEntry)
  )
  const currentMonthIndex = (input.today.getMonth() - 8 + 12) % 12
  const plan = nextPlannedDay(input.today, input.dayPlans, input.recurringPlans)
  const { conversations, returnVisits } = visitCountsForMonth(
    input.visits,
    input.today
  )

  return {
    monthMinutes: minutesByMonth[currentMonthIndex],
    monthGoal: Math.max(0, input.monthGoalHours),
    yearBars: minutesByMonth.map((minutes) => minutes / 60),
    currentMonthIndex,
    yearMinutes: minutesByMonth.reduce((sum, minutes) => sum + minutes, 0),
    sharedMonths,
    planDay: plan?.day ?? null,
    planMinutes: plan?.minutes ?? null,
    conversations,
    returnVisits,
    digits: input.digits,
  }
}
