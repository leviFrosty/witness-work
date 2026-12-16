import type { Category } from '@/types/category'
import type { DayPlan, RecurringPlan } from '@/types/timeEntry'
import { dayPlansByDayKey } from '@/lib/dayPlansByDay'
import {
  applyMonthCreditCap,
  type MonthlyLoggedBreakdown,
} from '@/lib/serviceReport'
import {
  daysInCalendarMonth,
  forEachMatchingRecurringPlan,
  weekdayFromEpochDay,
} from '@/lib/recurrence'
import { isPlanCreditTime } from '@/lib/serviceReportCategory'
import type { CalendarMonth } from '@/lib/monthlyGoals'

const MS_PER_DAY = 86_400_000
const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))

export type ProjectedTotalScope =
  | { kind: 'month'; year: number; month: number }
  | { kind: 'serviceYear'; serviceYear: number }

export type ProjectedTotalState =
  | 'empty'
  | 'logged_over_goal'
  | 'projected_over_goal'
  | 'reachable_gap'
  | 'unreachable_gap'

export type ProjectedTotalInput = {
  scope: ProjectedTotalScope
  today: Date
  goalMinutes: number

  loggedMonths: MonthlyLoggedBreakdown[]

  loggedDayKeys?: Set<string>
  dayPlans: DayPlan[]
  recurringPlans: RecurringPlan[]

  categories: Category[]

  creditCapMinutes: number | null | ((target: CalendarMonth) => number | null)

  offDays?: number[]
  params?: {
    stretchMaxHoursPerDay?: number
  }
}

export type ProjectedTotalResult = {
  loggedMinutes: number
  plannedMinutes: number
  projectedMinutes: number
  goalMinutes: number
  state: ProjectedTotalState
  gapMinutes: number
  overMinutes: number

  standardGapMinutes: number

  months: ProjectedTotalMonth[]

  month?: {
    standard: number
    credit: number
    creditCapMinutes: number | null
  }
}

export type ProjectedTotalMonth = CalendarMonth & {
  loggedMinutes: number

  projectedMinutes: number
}

export const projectStandardAddition = (
  projection: ProjectedTotalResult,
  additionalStandardMinutes: number
): number => {
  if (!projection.month) {
    return projection.projectedMinutes + additionalStandardMinutes
  }
  const { standard, credit, creditCapMinutes } = projection.month
  return applyMonthCreditCap(
    standard + additionalStandardMinutes,
    credit,
    creditCapMinutes
  )
}

const monthKey = (year: number, month: number) => `${year}-${month}`

type PlannedMonthBuckets = { standard: number; credit: number }

type ScopeDayBounds = {
  startYear: number
  startMonth: number
  startDay: number
  startEpoch: number
  endYear: number
  endMonth: number
  endDay: number
  endEpoch: number
}

const scopeBounds = (scope: ProjectedTotalScope): ScopeDayBounds => {
  if (scope.kind === 'month') {
    const endDay = daysInCalendarMonth(scope.year, scope.month)
    return {
      startYear: scope.year,
      startMonth: scope.month,
      startDay: 1,
      startEpoch: Date.UTC(scope.year, scope.month, 1) / MS_PER_DAY,
      endYear: scope.year,
      endMonth: scope.month,
      endDay,
      endEpoch: Date.UTC(scope.year, scope.month, endDay) / MS_PER_DAY,
    }
  }
  return {
    startYear: scope.serviceYear,
    startMonth: 8,
    startDay: 1,
    startEpoch: Date.UTC(scope.serviceYear, 8, 1) / MS_PER_DAY,
    endYear: scope.serviceYear + 1,
    endMonth: 7,
    endDay: 31,
    endEpoch: Date.UTC(scope.serviceYear + 1, 7, 31) / MS_PER_DAY,
  }
}

const futurePlannedMinutesByMonth = (
  bounds: ScopeDayBounds,
  today: Date,
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[],
  categories: Category[],
  loggedDayKeys: Set<string>
): Map<string, PlannedMonthBuckets> => {
  const todayYear = today.getFullYear()
  const todayMonth = today.getMonth()
  const todayDay = today.getDate()
  const todayEpoch = Date.UTC(todayYear, todayMonth, todayDay) / MS_PER_DAY

  let year: number
  let month: number
  let day: number
  let epochDay: number
  if (todayEpoch > bounds.startEpoch) {
    year = todayYear
    month = todayMonth
    day = todayDay
    epochDay = todayEpoch
  } else {
    year = bounds.startYear
    month = bounds.startMonth
    day = bounds.startDay
    epochDay = bounds.startEpoch
  }

  const plannedByMonth = new Map<string, PlannedMonthBuckets>()
  if (epochDay > bounds.endEpoch) return plannedByMonth

  const byDay = dayPlansByDayKey(dayPlans)
  const recurringCreditSet = new Set<RecurringPlan>()
  for (let i = 0; i < recurringPlans.length; i++) {
    const plan = recurringPlans[i]
    if (isPlanCreditTime(plan, categories)) recurringCreditSet.add(plan)
  }

  let monthDays = daysInCalendarMonth(year, month)
  let weekday = weekdayFromEpochDay(epochDay)
  let currentMonthKey = monthKey(year, month)
  let currentBucket = plannedByMonth.get(currentMonthKey)
  let monthPrefix = `${year}-${pad2(month + 1)}-`

  const addMinutes = (minutes: number, isCredit: boolean) => {
    if (minutes <= 0) return
    if (!currentBucket) {
      currentBucket = { standard: 0, credit: 0 }
      plannedByMonth.set(currentMonthKey, currentBucket)
    }
    if (isCredit) currentBucket.credit += minutes
    else currentBucket.standard += minutes
  }

  while (epochDay <= bounds.endEpoch) {
    const key = `${monthPrefix}${pad2(day)}`
    if (!loggedDayKeys.has(key)) {
      const plansForDay = byDay.get(key)
      if (plansForDay) {
        for (let i = 0; i < plansForDay.length; i++) {
          const plan = plansForDay[i]
          if (plan.minutes > 0) {
            addMinutes(plan.minutes, isPlanCreditTime(plan, categories))
          }
        }
      }
      if (recurringPlans.length > 0) {
        forEachMatchingRecurringPlan(
          year,
          month,
          day,
          epochDay,
          weekday,
          recurringPlans,
          (plan, effectiveMinutes) => {
            addMinutes(effectiveMinutes, recurringCreditSet.has(plan))
          }
        )
      }
    }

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
      currentMonthKey = monthKey(year, month)
      currentBucket = plannedByMonth.get(currentMonthKey)
      monthPrefix = `${year}-${pad2(month + 1)}-`
    }
  }
  return plannedByMonth
}

const DEFAULT_STRETCH_MAX_HOURS_PER_DAY = 6

const eligibleRemainingDays = (
  bounds: ScopeDayBounds,
  today: Date,
  offDays: number[] = []
): number => {
  const todayEpoch =
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) /
    MS_PER_DAY
  const fromEpoch = Math.max(bounds.startEpoch, todayEpoch)
  if (fromEpoch > bounds.endEpoch) return 0

  const totalDays = bounds.endEpoch - fromEpoch + 1
  if (offDays.length === 0) return totalDays

  let offMask = 0
  let uniqueOffCount = 0
  for (let i = 0; i < offDays.length; i++) {
    const d = offDays[i]
    if (d >= 0 && d <= 6 && (offMask & (1 << d)) === 0) {
      offMask |= 1 << d
      uniqueOffCount++
    }
  }

  const fullWeeks = Math.floor(totalDays / 7)
  const remainder = totalDays % 7
  let count = fullWeeks * (7 - uniqueOffCount)
  const startWeekday = weekdayFromEpochDay(fromEpoch)
  for (let i = 0; i < remainder; i++) {
    const wd = (startWeekday + i) % 7
    if ((offMask & (1 << wd)) === 0) count++
  }
  return count
}

export const computeProjectedTotal = (
  input: ProjectedTotalInput
): ProjectedTotalResult => {
  const bounds = scopeBounds(input.scope)
  const plannedByMonth = futurePlannedMinutesByMonth(
    bounds,
    input.today,
    input.dayPlans,
    input.recurringPlans,
    input.categories,
    input.loggedDayKeys ?? new Set()
  )
  const loggedByMonth = new Map(
    input.loggedMonths.map((m) => [monthKey(m.year, m.month), m])
  )
  const capFor = (target: CalendarMonth) =>
    typeof input.creditCapMinutes === 'function'
      ? input.creditCapMinutes(target)
      : input.creditCapMinutes

  let logged = 0
  let projected = 0
  let combinedStandard = 0
  let combinedCredit = 0
  const months: ProjectedTotalMonth[] = []
  let cursorYear = bounds.startYear
  let cursorMonth = bounds.startMonth
  while (
    cursorYear < bounds.endYear ||
    (cursorYear === bounds.endYear && cursorMonth <= bounds.endMonth)
  ) {
    const target = { year: cursorYear, month: cursorMonth }
    const cap = capFor(target)
    const key = monthKey(target.year, target.month)
    const loggedMonth = loggedByMonth.get(key)
    const loggedStandard = loggedMonth?.standard ?? 0
    const loggedCredit = loggedMonth?.credit ?? 0
    const plannedMonth = plannedByMonth.get(key)
    const plannedStandard = plannedMonth?.standard ?? 0
    const plannedCredit = plannedMonth?.credit ?? 0

    combinedStandard += loggedStandard + plannedStandard
    combinedCredit += loggedCredit + plannedCredit
    const monthLogged = applyMonthCreditCap(loggedStandard, loggedCredit, cap)
    const monthProjected = applyMonthCreditCap(
      loggedStandard + plannedStandard,
      loggedCredit + plannedCredit,
      cap
    )
    logged += monthLogged
    projected += monthProjected
    months.push({
      ...target,
      loggedMinutes: monthLogged,
      projectedMinutes: monthProjected,
    })
    cursorMonth++
    if (cursorMonth === 12) {
      cursorMonth = 0
      cursorYear++
    }
  }

  const planned = projected - logged
  const goal = input.goalMinutes
  const gap = Math.max(0, goal - projected)
  const over = Math.max(0, projected - goal)

  const month =
    input.scope.kind === 'month'
      ? {
          standard: combinedStandard,
          credit: combinedCredit,
          creditCapMinutes: capFor(input.scope),
        }
      : undefined

  const standardGap = (() => {
    if (projected >= goal) return 0
    if (
      month &&
      month.creditCapMinutes !== null &&
      goal > month.creditCapMinutes
    ) {
      return Math.max(0, goal - month.standard)
    }
    return goal - projected
  })()

  const state: ProjectedTotalState = (() => {
    if (logged >= goal) return 'logged_over_goal'
    if (projected >= goal) return 'projected_over_goal'
    if (logged === 0 && planned === 0) return 'empty'
    const stretchMinutesPerDay =
      (input.params?.stretchMaxHoursPerDay ??
        DEFAULT_STRETCH_MAX_HOURS_PER_DAY) * 60
    const daysRemaining = eligibleRemainingDays(
      bounds,
      input.today,
      input.offDays
    )
    const fillable =
      daysRemaining > 0 && gap <= daysRemaining * stretchMinutesPerDay
    return fillable ? 'reachable_gap' : 'unreachable_gap'
  })()

  return {
    loggedMinutes: logged,
    plannedMinutes: planned,
    projectedMinutes: projected,
    goalMinutes: goal,
    state,
    gapMinutes: gap,
    overMinutes: over,
    standardGapMinutes: standardGap,
    months,
    month,
  }
}
