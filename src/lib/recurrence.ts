import moment from 'moment'
import {
  DayPlan,
  MonthlyByWeekdayConfig,
  RecurringPlan,
  RecurringPlanFrequencies,
  RecurringPlanOverride,
} from '@/types/timeEntry'
import { dayPlansByDayKey } from '@/lib/dayPlansByDay'
import { logger } from '@/lib/logger'
import { hasNote } from '@/lib/richText/notes'
import type { NoteFields } from '@/types/richText'
import {
  DEFAULT_START_TIME_IN_MINUTES,
  isStoredDateAnchored,
  momentStoredDate,
  normalizeDateForStorage,
  storedDateParts,
  storedDayKey,
} from '@/lib/normalizeDate'

export { RecurringPlanFrequencies }
export type { MonthlyByWeekdayConfig, RecurringPlan, RecurringPlanOverride }

const MS_PER_DAY = 86_400_000
const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

export const daysInCalendarMonth = (year: number, month: number): number => {
  if (month === 1 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0))
    return 29
  return MONTH_LENGTHS[month]
}

export const weekdayFromEpochDay = (epochDay: number): number =>
  (((epochDay + 4) % 7) + 7) % 7

const storedEpochDay = (date: Date | string): number => {
  const parts = storedDateParts(date)
  if (parts) return Date.UTC(parts.year, parts.month, parts.day) / MS_PER_DAY
  return Math.floor(momentStoredDate(date).valueOf() / MS_PER_DAY)
}

type CompiledRecurringPlan = {
  start: number

  end: number | null
  startDayOfMonth: number
  skipped: Set<number>
  overrides: Map<number, RecurringPlanOverride>
}

const compiledPlans = new WeakMap<RecurringPlan, CompiledRecurringPlan>()

const compileRecurringPlan = (plan: RecurringPlan): CompiledRecurringPlan => {
  const cached = compiledPlans.get(plan)
  if (cached) return cached

  const { startDate, recurrence } = plan
  const { endDate } = recurrence
  const deletedDates = plan.deletedDates ?? []
  const overrides = plan.overrides ?? []
  const startParts = storedDateParts(startDate)
  const compiled: CompiledRecurringPlan = {
    start: startParts
      ? Date.UTC(startParts.year, startParts.month, startParts.day) / MS_PER_DAY
      : storedEpochDay(startDate),
    end: endDate ? storedEpochDay(endDate) : null,
    startDayOfMonth: startParts
      ? startParts.day
      : momentStoredDate(startDate).date(),

    skipped: new Set(
      deletedDates.map(storedEpochDay).filter((day) => !Number.isNaN(day))
    ),
    overrides: new Map(),
  }

  for (let i = overrides.length - 1; i >= 0; i--) {
    const override = overrides[i]
    const day = storedEpochDay(override.date)
    if (!Number.isNaN(day)) compiled.overrides.set(day, override)
  }

  const anchored =
    isStoredDateAnchored(startDate) &&
    (!endDate || isStoredDateAnchored(endDate)) &&
    deletedDates.every(isStoredDateAnchored) &&
    overrides.every((o) => isStoredDateAnchored(o.date))
  if (anchored) compiledPlans.set(plan, compiled)
  return compiled
}

const epochDayOf = (day: Date): number => {
  if (Number.isNaN(day.getTime())) return NaN
  return Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / MS_PER_DAY
}

const findOverrideForDay = (
  plan: RecurringPlan,
  date: Date
): RecurringPlanOverride | undefined =>
  compileRecurringPlan(plan).overrides.get(epochDayOf(date))

const doesDayMatchMonthlyByWeekdayParts = (
  year: number,
  month: number,
  dayOfMonth: number,
  weekday: number,
  config: MonthlyByWeekdayConfig
): boolean => {
  if (weekday !== config.weekday) return false
  if (config.weekOfMonth === -1) {
    return daysInCalendarMonth(year, month) - dayOfMonth < 7
  }
  const occurrence = Math.floor((dayOfMonth - 1) / 7) + 1
  return occurrence === config.weekOfMonth
}

const planMatchesDayParts = (
  plan: RecurringPlan,
  compiled: CompiledRecurringPlan,
  dayNumber: number,
  year: number,
  month: number,
  dayOfMonth: number,
  weekday: number
): boolean => {
  const { start, end, startDayOfMonth, skipped } = compiled
  if (dayNumber < start || (end !== null && dayNumber > end)) return false
  if (skipped.has(dayNumber)) return false

  const { recurrence } = plan
  const { frequency, interval } = recurrence
  const daysDiff = dayNumber - start

  switch (frequency) {
    case RecurringPlanFrequencies.WEEKLY:
      return daysDiff % (interval * 7) === 0
    case RecurringPlanFrequencies.BI_WEEKLY:
      return daysDiff % (interval * 14) === 0
    case RecurringPlanFrequencies.MONTHLY:
      return dayOfMonth === startDayOfMonth
    case RecurringPlanFrequencies.MONTHLY_BY_WEEKDAY:
      return (
        !!recurrence.monthlyByWeekdayConfig &&
        doesDayMatchMonthlyByWeekdayParts(
          year,
          month,
          dayOfMonth,
          weekday,
          recurrence.monthlyByWeekdayConfig
        )
      )
    default:
      return false
  }
}

export const getPlansIntersectingDay = (
  day: Date,
  plans: RecurringPlan[]
): RecurringPlan[] => {
  if (plans.length === 0 || Number.isNaN(day.getTime())) return []
  const year = day.getFullYear()
  const month = day.getMonth()
  const dayOfMonth = day.getDate()
  const dayNumber = Date.UTC(year, month, dayOfMonth) / MS_PER_DAY
  const weekday = weekdayFromEpochDay(dayNumber)

  return plans.filter((plan) =>
    planMatchesDayParts(
      plan,
      compileRecurringPlan(plan),
      dayNumber,
      year,
      month,
      dayOfMonth,
      weekday
    )
  )
}

export const forEachMatchingRecurringPlan = (
  year: number,
  month: number,
  dayOfMonth: number,
  epochDay: number,
  weekday: number,
  plans: readonly RecurringPlan[],
  visitor: (plan: RecurringPlan, effectiveMinutes: number) => void
): void => {
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i]
    const compiled = compileRecurringPlan(plan)
    if (
      !planMatchesDayParts(
        plan,
        compiled,
        epochDay,
        year,
        month,
        dayOfMonth,
        weekday
      )
    ) {
      continue
    }
    const override = compiled.overrides.get(epochDay)
    const minutes = override ? override.minutes : plan.minutes
    if (minutes >= 0) visitor(plan, minutes)
  }
}

export const hasPositivePlannedMinutesForDayParts = (
  year: number,
  month: number,
  dayOfMonth: number,
  epochDay: number,
  weekday: number,
  dayPlansForDay: readonly DayPlan[] | undefined,
  recurringPlans: readonly RecurringPlan[]
): boolean => {
  if (dayPlansForDay) {
    for (let i = 0; i < dayPlansForDay.length; i++) {
      if (dayPlansForDay[i].minutes > 0) return true
    }
  }
  for (let i = 0; i < recurringPlans.length; i++) {
    const plan = recurringPlans[i]
    const compiled = compileRecurringPlan(plan)
    if (
      !planMatchesDayParts(
        plan,
        compiled,
        epochDay,
        year,
        month,
        dayOfMonth,
        weekday
      )
    ) {
      continue
    }
    const override = compiled.overrides.get(epochDay)
    const minutes = override ? override.minutes : plan.minutes
    if (minutes > 0) return true
  }
  return false
}

export const plannedMinutesForDayParts = (
  year: number,
  month: number,
  dayOfMonth: number,
  epochDay: number,
  weekday: number,
  dayPlansForDay: readonly DayPlan[] | undefined,
  recurringPlans: readonly RecurringPlan[]
): number => {
  let total = 0
  if (dayPlansForDay) {
    for (let i = 0; i < dayPlansForDay.length; i++) {
      total += dayPlansForDay[i].minutes
    }
  }
  for (let i = 0; i < recurringPlans.length; i++) {
    const plan = recurringPlans[i]
    const compiled = compileRecurringPlan(plan)
    if (
      !planMatchesDayParts(
        plan,
        compiled,
        epochDay,
        year,
        month,
        dayOfMonth,
        weekday
      )
    ) {
      continue
    }
    const override = compiled.overrides.get(epochDay)
    const minutes = override ? override.minutes : plan.minutes
    if (minutes >= 0) total += minutes
  }
  return total
}

export const recurringPlansOverlapping = (
  plans: RecurringPlan[],
  first: Date,
  last: Date
): RecurringPlan[] => {
  const from = epochDayOf(first)
  const to = epochDayOf(last)
  return plans.filter((plan) => {
    const { start, end } = compileRecurringPlan(plan)
    return start <= to && (end === null || end >= from)
  })
}

export const getEffectiveMinutesForRecurringPlan = (
  plan: RecurringPlan,
  date: Date
): number => {
  const override = findOverrideForDay(plan, date)
  return override ? override.minutes : plan.minutes
}

export const getEffectiveNoteForRecurringPlan = (
  plan: RecurringPlan,
  date: Date
): NoteFields => {
  const override = findOverrideForDay(plan, date)
  const source = override && hasNote(override) ? override : plan
  return { note: source.note, noteDoc: source.noteDoc }
}

export const getSetStartTimeInMinutesForRecurringPlan = (
  plan: RecurringPlan,
  date: Date
): number | undefined =>
  findOverrideForDay(plan, date)?.startTimeInMinutes ?? plan.startTimeInMinutes

export const isRecurringPlanAnytimeOnDate = (
  plan: RecurringPlan,
  date: Date
): boolean => findOverrideForDay(plan, date)?.anytime ?? !!plan.anytime

export const getEffectiveStartTimeInMinutesForRecurringPlan = (
  plan: RecurringPlan,
  date: Date
): number => {
  const override = findOverrideForDay(plan, date)
  return (
    override?.startTimeInMinutes ??
    plan.startTimeInMinutes ??
    DEFAULT_START_TIME_IN_MINUTES
  )
}

type PlannedDayContributionFields = {
  minutes: number
  isCredit: boolean
}

export type PlannedDayContribution =
  | (PlannedDayContributionFields & {
      source: 'day'
      plan: DayPlan
    })
  | (PlannedDayContributionFields & {
      source: 'recurring'
      plan: RecurringPlan
    })

type PlannedDayResolutionOptions = {
  dayPlanIsCredit?: (plan: DayPlan) => boolean

  recurringIsCredit?: (plan: RecurringPlan) => boolean
}

export const resolvePlannedContributionsForDay = (
  day: Date,

  dayPlansForDay: DayPlan[],
  recurringPlans: RecurringPlan[],
  opts?: PlannedDayResolutionOptions
): PlannedDayContribution[] => {
  const contributions: PlannedDayContribution[] = []
  for (let i = 0; i < dayPlansForDay.length; i++) {
    const plan = dayPlansForDay[i]
    contributions.push({
      source: 'day',
      plan,
      minutes: plan.minutes,
      isCredit: opts?.dayPlanIsCredit?.(plan) ?? false,
    })
  }
  if (recurringPlans.length > 0 && !Number.isNaN(day.getTime())) {
    const year = day.getFullYear()
    const month = day.getMonth()
    const dayOfMonth = day.getDate()
    const dayNumber = Date.UTC(year, month, dayOfMonth) / MS_PER_DAY
    const weekday = weekdayFromEpochDay(dayNumber)
    for (let i = 0; i < recurringPlans.length; i++) {
      const plan = recurringPlans[i]
      const compiled = compileRecurringPlan(plan)
      if (
        !planMatchesDayParts(
          plan,
          compiled,
          dayNumber,
          year,
          month,
          dayOfMonth,
          weekday
        )
      ) {
        continue
      }
      const override = compiled.overrides.get(dayNumber)
      const minutes = override ? override.minutes : plan.minutes
      if (minutes >= 0) {
        contributions.push({
          source: 'recurring',
          plan,
          minutes,
          isCredit: opts?.recurringIsCredit?.(plan) ?? false,
        })
      }
    }
  }
  return contributions
}

export const plannedMinutesForDay = (
  day: Date,
  dayPlansForDay: DayPlan[],
  recurringPlans: RecurringPlan[]
): number => {
  if (Number.isNaN(day.getTime())) {
    let total = 0
    for (let i = 0; i < dayPlansForDay.length; i++) {
      total += dayPlansForDay[i].minutes
    }
    return total
  }
  const year = day.getFullYear()
  const month = day.getMonth()
  const dayOfMonth = day.getDate()
  const dayNumber = Date.UTC(year, month, dayOfMonth) / MS_PER_DAY
  return plannedMinutesForDayParts(
    year,
    month,
    dayOfMonth,
    dayNumber,
    weekdayFromEpochDay(dayNumber),
    dayPlansForDay,
    recurringPlans
  )
}

export const plannedMinutesForIntersectingPlans = (
  day: Date,
  dayPlansForDay: readonly DayPlan[],
  intersectingRecurringPlans: readonly RecurringPlan[]
): number => {
  let total = 0
  for (let i = 0; i < dayPlansForDay.length; i++) {
    total += dayPlansForDay[i].minutes
  }
  if (intersectingRecurringPlans.length > 0 && !Number.isNaN(day.getTime())) {
    const dayNumber = epochDayOf(day)
    for (let i = 0; i < intersectingRecurringPlans.length; i++) {
      const plan = intersectingRecurringPlans[i]
      const override = compileRecurringPlan(plan).overrides.get(dayNumber)
      const minutes = override ? override.minutes : plan.minutes
      if (minutes >= 0) total += minutes
    }
  }
  return total
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))

export const plannedMinutesThroughEachDayOfMonth = (
  month: number,
  year: number,
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[]
): number[] => {
  const days = daysInCalendarMonth(year, month)
  const byDay = dayPlansByDayKey(dayPlans)
  const prefix = `${year}-${pad2(month + 1)}-`
  const firstEpochDay = Date.UTC(year, month, 1) / MS_PER_DAY
  const totals: number[] = []
  let count = 0
  for (let day = 1; day <= days; day++) {
    const epochDay = firstEpochDay + day - 1
    count += plannedMinutesForDayParts(
      year,
      month,
      day,
      epochDay,
      weekdayFromEpochDay(epochDay),
      byDay.get(`${prefix}${pad2(day)}`),
      recurringPlans
    )
    totals.push(count)
  }
  return totals
}

const monthTotals = new WeakMap<
  ReadonlyMap<string, DayPlan[]>,
  WeakMap<RecurringPlan[], Map<string, number>>
>()

export const plannedMinutesThroughDayForMonth = (
  month: number,
  year: number,
  throughDay: number,
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[]
) => {
  const byDay = dayPlansByDayKey(dayPlans)
  let byPlans = monthTotals.get(byDay)
  if (!byPlans) {
    byPlans = new WeakMap()
    monthTotals.set(byDay, byPlans)
  }
  let totals = byPlans.get(recurringPlans)
  if (!totals) {
    totals = new Map()
    byPlans.set(recurringPlans, totals)
  }

  const key = `${year}-${month}-${throughDay}@${new Date().getTimezoneOffset()}`
  const cached = totals.get(key)
  if (cached !== undefined) return cached

  const dayOfMonth = Math.max(
    0,
    Math.min(throughDay, daysInCalendarMonth(year, month))
  )
  const prefix = `${year}-${pad2(month + 1)}-`
  const firstEpochDay = Date.UTC(year, month, 1) / MS_PER_DAY

  let count = 0
  for (let day = 1; day <= dayOfMonth; day++) {
    const epochDay = firstEpochDay + day - 1
    count += plannedMinutesForDayParts(
      year,
      month,
      day,
      epochDay,
      weekdayFromEpochDay(epochDay),
      byDay.get(`${prefix}${pad2(day)}`),
      recurringPlans
    )
  }

  totals.set(key, count)
  return count
}

export const precomputeRecurringPlansForRange = (
  recurringPlans: RecurringPlan[],
  minDate: moment.Moment,
  maxDate: moment.Moment
): Map<string, { plan: RecurringPlan; effectiveMinutes: number }[]> => {
  const perfStart = performance.now()
  const cache = new Map<
    string,
    { plan: RecurringPlan; effectiveMinutes: number }[]
  >()

  logger.log(
    `[precomputeRecurringPlans] Starting pre-computation for ${recurringPlans.length} plans from ${minDate.format('YYYY-MM-DD')} to ${maxDate.format('YYYY-MM-DD')}`
  )

  recurringPlans.forEach((plan) => {
    const current = minDate.clone()

    while (current.isSameOrBefore(maxDate)) {
      const currentDate = current.toDate()
      const plansForDay = getPlansIntersectingDay(currentDate, [plan])

      if (plansForDay.length > 0) {
        const key = current.format('YYYY-MM-DD')
        const existing = cache.get(key) || []
        existing.push({
          plan,
          effectiveMinutes: getEffectiveMinutesForRecurringPlan(
            plan,
            currentDate
          ),
        })
        cache.set(key, existing)
      }

      current.add(1, 'd')
    }
  })

  logger.log(
    `[precomputeRecurringPlans] Completed in ${(performance.now() - perfStart).toFixed(2)}ms - cached ${cache.size} unique dates`
  )

  return cache
}

export const calculateMonthlyPlannedMinutesOptimized = (
  month: number,
  year: number,
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[]
): number => {
  const perfStart = performance.now()
  const selectedMonth = moment().month(month).year(year)
  const dayOfMonth = selectedMonth.daysInMonth()

  logger.log(
    `[calculateMonthlyOptimized] Calculating for ${selectedMonth.format('MMMM YYYY')} with ${dayPlans.length} day plans and ${recurringPlans.length} recurring plans`
  )

  const dayPlanMap = new Map<string, DayPlan[]>()
  dayPlans.forEach((p) => {
    const key = momentStoredDate(p.date).format('YYYY-MM-DD')
    const existing = dayPlanMap.get(key)
    if (existing) existing.push(p)
    else dayPlanMap.set(key, [p])
  })
  logger.log(
    `[calculateMonthlyOptimized] Created day plan map with ${dayPlanMap.size} entries`
  )

  const minDate = selectedMonth.clone().startOf('month')
  const maxDate = selectedMonth.clone().endOf('month')
  const recurringPlanCache = precomputeRecurringPlansForRange(
    recurringPlans,
    minDate,
    maxDate
  )

  let count = 0

  for (let i = 0; i < dayOfMonth; i++) {
    const day = selectedMonth.clone().date(i + 1)
    const dayKey = day.format('YYYY-MM-DD')

    const dayPlansForDay = dayPlanMap.get(dayKey) ?? []
    const recurringPlansForDay = recurringPlanCache.get(dayKey) ?? []

    count += dayPlansForDay.reduce((acc, p) => acc + p.minutes, 0)
    count += recurringPlansForDay.reduce(
      (acc, p) => acc + Math.max(0, p.effectiveMinutes),
      0
    )
  }

  logger.log(
    `[calculateMonthlyOptimized] Completed in ${(performance.now() - perfStart).toFixed(2)}ms - total minutes: ${count}`
  )

  return count
}

export const skipRecurringInstancesOnDayPlanDates = (
  dayPlans: Pick<DayPlan, 'date'>[],
  recurringPlans: RecurringPlan[],
  stamp?: (previous?: number) => number
): RecurringPlan[] => {
  const days = [
    ...new Set(dayPlans.map((plan) => storedDayKey(plan.date))),
  ].map((key) => {
    const [year, month, date] = key.split('-').map(Number)
    return new Date(year, month - 1, date, 12)
  })
  return recurringPlans.map((plan) => {
    const skipped = days.filter(
      (day) => getPlansIntersectingDay(day, [plan]).length > 0
    )
    if (!skipped.length) return plan
    return {
      ...plan,
      deletedDates: [
        ...(plan.deletedDates ?? []),
        ...skipped.map(normalizeDateForStorage),
      ],
      ...(stamp ? { updatedAt: stamp(plan.updatedAt) } : {}),
    }
  })
}
