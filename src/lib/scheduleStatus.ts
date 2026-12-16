import {
  adjustedMinutesForSpecificMonth,
  applyMonthCreditCap,
  getMonthsReports,
  monthCreditCapMinutes,
} from '@/lib/serviceReport'
import {
  daysInCalendarMonth,
  plannedMinutesThroughDayForMonth,
} from '@/lib/recurrence'
import { storedDateParts } from '@/lib/normalizeDate'
import { entryMinutes } from '@/lib/entryMinutes'
import { hasCategory, isLdcEntry } from '@/lib/serviceReportCategory'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import { serviceYearMonths } from '@/lib/roleHistory'
import type { Publisher } from '@/types/publisher'
import type {
  DayPlan,
  RecurringPlan,
  TimeEntriesByYear,
} from '@/types/timeEntry'

export type ScheduleStatusState =
  | 'ahead'
  | 'behind'
  | 'onTrack'
  | 'noPlan'
  | 'notStarted'

export type ScheduleStatus = {
  state: ScheduleStatusState
  actualMinutes: number
  plannedMinutes: number
  differenceMinutes: number
  throughDay: number
}

type ScheduleStatusInput = {
  month: number
  year: number
  today?: Date
  serviceReports: TimeEntriesByYear
  dayPlans: DayPlan[]
  recurringPlans: RecurringPlan[]
  publisher: Publisher
  creditLimit: {
    enabled: boolean
    customLimitHours: number
  }
}

export const getScheduleStatusForMonth = ({
  month,
  year,
  today = new Date(),
  serviceReports,
  dayPlans,
  recurringPlans,
  publisher,
  creditLimit,
}: ScheduleStatusInput): ScheduleStatus => {
  const todayYear = today.getFullYear()
  const todayMonth = today.getMonth()
  const isFutureMonth =
    year > todayYear || (year === todayYear && month > todayMonth)
  const isCurrentMonth = year === todayYear && month === todayMonth
  const throughDay = isCurrentMonth
    ? today.getDate()
    : daysInCalendarMonth(year, month)

  const plannedMinutes = plannedMinutesThroughDayForMonth(
    month,
    year,
    throughDay,
    dayPlans,
    recurringPlans
  )

  const reportsThroughDay = isFutureMonth
    ? []
    : getMonthsReports(serviceReports, month, year).filter((report) => {
        const parts = storedDateParts(report.date)
        return (
          parts !== null &&
          (parts.year < year ||
            (parts.year === year &&
              (parts.month < month ||
                (parts.month === month && parts.day <= throughDay))))
        )
      })

  const actualMinutes = isFutureMonth
    ? 0
    : adjustedMinutesForSpecificMonth(
        reportsThroughDay,
        month,
        year,
        publisher,
        {
          enabled: creditLimit.enabled,
          customLimitHours: creditLimit.customLimitHours,
        }
      ).value

  const differenceMinutes = actualMinutes - plannedMinutes

  const state: ScheduleStatusState = (() => {
    if (isFutureMonth) return 'notStarted'
    if (plannedMinutes === 0 && actualMinutes === 0) return 'noPlan'
    if (differenceMinutes > 0) return 'ahead'
    if (differenceMinutes < 0) return 'behind'
    return 'onTrack'
  })()

  return {
    state,
    actualMinutes,
    plannedMinutes,
    differenceMinutes,
    throughDay,
  }
}

export const loggedMinutesThroughEachDayOfMonth = ({
  month,
  year,
  serviceReports,
  publisher,
  creditLimit,
}: Omit<
  ScheduleStatusInput,
  'today' | 'dayPlans' | 'recurringPlans'
>): number[] => {
  const daysInMonth = daysInCalendarMonth(year, month)
  const creditCap = monthCreditCapMinutes(publisher, creditLimit)
  const dailyStandard = new Float64Array(daysInMonth + 1)
  const dailyCredit = new Float64Array(daysInMonth + 1)
  const hasEntry = new Uint8Array(daysInMonth + 1)

  const reports = getMonthsReports(serviceReports, month, year)
  for (let i = 0; i < reports.length; i++) {
    const report = reports[i]
    const parts = storedDateParts(report.date)
    if (!parts || parts.month !== month || parts.year !== year) continue
    const day = parts.day
    if (day < 1 || day > daysInMonth) continue
    hasEntry[day] = 1
    const mins = entryMinutes(report)
    if (isLdcEntry(report) || (hasCategory(report) && report.credit)) {
      dailyCredit[day] += mins
    } else {
      dailyStandard[day] += mins
    }
  }

  const logged: number[] = []
  let cumStandard = 0
  let cumCredit = 0
  let minutes = 0
  for (let day = 1; day <= daysInMonth; day++) {
    cumStandard += dailyStandard[day]
    cumCredit += dailyCredit[day]
    if (hasEntry[day]) {
      minutes = applyMonthCreditCap(cumStandard, cumCredit, creditCap)
    }
    logged.push(minutes)
  }
  return logged
}

export const getScheduleStatusForServiceYear = ({
  serviceYear,
  publisherForMonth,
  today = new Date(),
  ...input
}: Omit<ScheduleStatusInput, 'month' | 'year' | 'publisher'> & {
  serviceYear: number
  publisherForMonth: (month: CalendarMonth) => Publisher
}): ScheduleStatus => {
  const started = serviceYearMonths(serviceYear)
    .map((target) =>
      getScheduleStatusForMonth({
        ...input,
        ...target,
        today,
        publisher: publisherForMonth(target),
      })
    )
    .filter((status) => status.state !== 'notStarted')
  const actualMinutes = started.reduce((sum, s) => sum + s.actualMinutes, 0)
  const plannedMinutes = started.reduce((sum, s) => sum + s.plannedMinutes, 0)
  const differenceMinutes = actualMinutes - plannedMinutes

  const state: ScheduleStatusState = (() => {
    if (!started.length) return 'notStarted'
    if (plannedMinutes === 0 && actualMinutes === 0) return 'noPlan'
    if (differenceMinutes > 0) return 'ahead'
    if (differenceMinutes < 0) return 'behind'
    return 'onTrack'
  })()

  return {
    state,
    actualMinutes,
    plannedMinutes,
    differenceMinutes,
    throughDay: started.at(-1)?.throughDay ?? 0,
  }
}
