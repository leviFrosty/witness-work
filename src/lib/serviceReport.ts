import round from 'lodash/round'
import { Publisher } from '@/types/publisher'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import {
  TimeEntry,
  TimeEntriesByYear,
  TimeEntriesByMonth,
} from '@/types/timeEntry'
import { hasCategory, isLdcEntry } from '@/lib/serviceReportCategory'
import moment from 'moment'
import { monthCreditMaxMinutes } from '@/constants/serviceReports'
import { creditCapMinutesFor } from '@/lib/publisherCapabilities'
import {
  momentStoredDate,
  storedDateParts,
  storedDayKey,
} from '@/lib/normalizeDate'
import { getServiceYearFromDate, serviceYearOf } from '@/lib/serviceYear'
import { entryMinutes } from '@/lib/entryMinutes'

export { RecurringPlanFrequencies } from '@/types/timeEntry'
export type {
  MonthlyByWeekdayConfig,
  RecurringPlan,
  RecurringPlanOverride,
} from '@/types/timeEntry'

export const isCountableEntry = (entry: TimeEntry) =>
  entry.rollover !== true && entryMinutes(entry) >= 0

export const timeEntryMode = (
  entry: Pick<TimeEntry, 'hours' | 'minutes'>
): 'hours' | 'checkbox' => (entry.hours || entry.minutes ? 'hours' : 'checkbox')

const isReportInMonth = (
  report: TimeEntry,
  month: number,
  year: number
): boolean => {
  const parts = storedDateParts(report.date)
  return parts !== null && parts.month === month && parts.year === year
}

export const getTotalMinutesDetailedForSpecificMonth = (
  monthsReports: TimeEntry[],
  month: number,
  year: number
) => {
  let standard = 0
  let ldc = 0
  let otherWithNonCreditMinutes = 0
  let otherWithCreditMinutes = 0
  let totalOtherMinutes = 0
  const other: OtherReports = []

  for (let i = 0; i < monthsReports.length; i++) {
    const report = monthsReports[i]
    if (!isReportInMonth(report, month, year)) continue
    const mins = entryMinutes(report)

    if (isLdcEntry(report)) {
      ldc += mins
    } else if (hasCategory(report)) {
      if (report.credit) otherWithCreditMinutes += mins
      else otherWithNonCreditMinutes += mins

      const groupKey = report.categoryId ?? report.tag
      if (groupKey) {
        totalOtherMinutes += mins
        const existingTag = other.find((item) =>
          report.categoryId
            ? item.categoryId === report.categoryId
            : item.tag === report.tag
        )
        if (existingTag) {
          existingTag.minutes += mins
        } else {
          other.push({
            categoryId: report.categoryId,
            tag: report.tag ?? report.categoryId ?? '',
            minutes: mins,
            credit: report.credit,
          })
        }
      }
    } else {
      standard += mins
    }
  }

  return {
    standard: standard + otherWithNonCreditMinutes,
    credit: ldc + otherWithCreditMinutes,
    standardWithoutOtherMinutes: standard,
    ldc,
    other: {
      totalMinutes: totalOtherMinutes,
      minutesWithCredits: otherWithCreditMinutes,
      minutesWithoutCredit: otherWithNonCreditMinutes,
      reports: other,
    },
  }
}

export const applyMonthCreditCap = (
  standardMinutes: number,
  creditMinutes: number,
  creditCapMinutes: number | null
): number =>
  creditCapMinutes === null
    ? standardMinutes + creditMinutes
    : standardMinutes > creditCapMinutes
      ? standardMinutes
      : Math.min(standardMinutes + creditMinutes, creditCapMinutes)

export const monthCreditCapMinutes = (
  publisher?: Publisher,
  creditLimitOverride?: { enabled: boolean; customLimitHours: number }
): number | null =>
  publisher
    ? creditCapMinutesFor(publisher, creditLimitOverride)
    : monthCreditMaxMinutes

export type AdjustedMinutes = {
  value: number

  standard: number

  credit: number
  creditOverage: number
}

export const adjustedMinutesForSpecificMonth = (
  monthsReports: TimeEntry[],
  targetMonth: number,
  targetYear: number,
  publisher?: Publisher,
  creditLimitOverride?: { enabled: boolean; customLimitHours: number }
): AdjustedMinutes =>
  adjustedMinutesWithCreditCap(
    monthsReports,
    targetMonth,
    targetYear,
    monthCreditCapMinutes(publisher, creditLimitOverride)
  )

export const adjustedMinutesFromDetailed = (
  detailed: { standard: number; credit: number },
  creditCapMinutes: number | null
): AdjustedMinutes => {
  const { standard, credit } = detailed
  const value = applyMonthCreditCap(standard, credit, creditCapMinutes)

  return {
    value,
    standard,

    credit: value - standard,
    creditOverage: standard + credit - value,
  }
}

export const adjustedMinutesWithCreditCap = (
  monthsReports: TimeEntry[],
  targetMonth: number,
  targetYear: number,
  creditCapMinutes: number | null
): AdjustedMinutes =>
  adjustedMinutesFromDetailed(
    getTotalMinutesDetailedForSpecificMonth(
      monthsReports,
      targetMonth,
      targetYear
    ),
    creditCapMinutes
  )

export const ldcMinutesForSpecificMonth = (
  monthsReports: TimeEntry[],
  targetMonth: number,
  targetYear: number
): number => {
  let totalMinutesForMonth = 0
  for (let i = 0; i < monthsReports.length; i++) {
    const report = monthsReports[i]
    if (
      isLdcEntry(report) &&
      isReportInMonth(report, targetMonth, targetYear)
    ) {
      totalMinutesForMonth += entryMinutes(report)
    }
  }
  return totalMinutesForMonth
}

export type OtherReports = {
  categoryId?: string

  tag: string
  minutes: number
  credit?: boolean
}[]

export const otherMinutesForSpecificMonth = (
  monthsReports: TimeEntry[],
  targetMonth: number,
  targetYear: number
): OtherReports => {
  const otherReportsTotalMinutes: OtherReports = []
  for (let i = 0; i < monthsReports.length; i++) {
    const report = monthsReports[i]
    if (
      !hasCategory(report) ||
      isLdcEntry(report) ||
      !isReportInMonth(report, targetMonth, targetYear)
    ) {
      continue
    }
    const groupKey = report.categoryId ?? report.tag
    if (!groupKey) continue

    const existingTag = otherReportsTotalMinutes.find((item) =>
      report.categoryId
        ? item.categoryId === report.categoryId
        : item.tag === report.tag
    )
    const minutes = entryMinutes(report)
    if (existingTag) {
      existingTag.minutes += minutes
    } else {
      otherReportsTotalMinutes.push({
        categoryId: report.categoryId,
        tag: report.tag ?? report.categoryId ?? '',
        minutes,
        credit: report.credit,
      })
    }
  }

  return otherReportsTotalMinutes
}

export const standardMinutesForSpecificMonth = (
  monthsReports: TimeEntry[],
  targetMonth: number,
  targetYear: number
): number => {
  let totalMinutesForMonth = 0
  for (let i = 0; i < monthsReports.length; i++) {
    const report = monthsReports[i]
    if (
      !isLdcEntry(report) &&
      !hasCategory(report) &&
      isReportInMonth(report, targetMonth, targetYear)
    ) {
      totalMinutesForMonth += entryMinutes(report)
    }
  }
  return totalMinutesForMonth
}

export type MonthlyLoggedBreakdown = {
  year: number

  month: number
  standard: number
  credit: number
}

export const getServiceYearMonthlyBreakdowns = (
  serviceYearReports: TimeEntriesByYear
): MonthlyLoggedBreakdown[] => {
  const breakdowns: MonthlyLoggedBreakdown[] = []

  for (const year in serviceYearReports) {
    for (const month in serviceYearReports[year]) {
      const monthReports = getMonthsReports(
        serviceYearReports,
        parseInt(month),
        parseInt(year)
      )

      let standardOnly = 0
      let ldc = 0
      let otherWithCredit = 0
      let otherWithoutCredit = 0
      for (const report of monthReports) {
        const m = entryMinutes(report)
        if (isLdcEntry(report)) {
          ldc += m
        } else if (hasCategory(report)) {
          if (report.credit) otherWithCredit += m
          else otherWithoutCredit += m
        } else {
          standardOnly += m
        }
      }

      breakdowns.push({
        year: parseInt(year),
        month: parseInt(month),
        standard: standardOnly + otherWithoutCredit,
        credit: ldc + otherWithCredit,
      })
    }
  }

  return breakdowns
}

export const getLoggedDayKeys = (reports: TimeEntry[]): Set<string> => {
  const keys = new Set<string>()
  for (let i = 0; i < reports.length; i++) {
    const report = reports[i]
    if (isCountableEntry(report)) keys.add(storedDayKey(report.date))
  }
  return keys
}

export const getTotalMinutesForServiceYear = (
  serviceYearReports: TimeEntriesByYear,
  _serviceYear: number,

  publisher?: Publisher | ((target: CalendarMonth) => Publisher),
  creditLimitOverride?: { enabled: boolean; customLimitHours: number }
) => {
  const capFor = (target: CalendarMonth): number | null =>
    monthCreditCapMinutes(
      typeof publisher === 'function' ? publisher(target) : publisher,
      creditLimitOverride
    )

  return getServiceYearMonthlyBreakdowns(serviceYearReports).reduce(
    (minutes, m) =>
      minutes + applyMonthCreditCap(m.standard, m.credit, capFor(m)),
    0
  )
}

export type ServiceYearCategoryBreakdown = {
  standard: number

  ldc: number

  other: OtherReports
}

export const getCategoryBreakdownForServiceYear = (
  serviceYearReports: TimeEntriesByYear
): ServiceYearCategoryBreakdown => {
  let standard = 0
  let ldc = 0
  const other: OtherReports = []

  for (const year in serviceYearReports) {
    for (const month in serviceYearReports[year]) {
      const monthReports = getMonthsReports(
        serviceYearReports,
        parseInt(month),
        parseInt(year)
      )

      for (const report of monthReports) {
        const minutes = entryMinutes(report)
        if (isLdcEntry(report)) {
          ldc += minutes
        } else if (hasCategory(report)) {
          const existing = other.find((item) =>
            report.categoryId
              ? item.categoryId === report.categoryId
              : item.tag === report.tag
          )
          if (existing) {
            existing.minutes += minutes
          } else {
            other.push({
              categoryId: report.categoryId,
              tag: report.tag ?? report.categoryId ?? '',
              minutes,
              credit: report.credit,
            })
          }
        } else {
          standard += minutes
        }
      }
    }
  }

  return { standard, ldc, other }
}

export const getLifetimeHours = (serviceReports: TimeEntry[]): number => {
  return round(getLifetimeMinutes(serviceReports) / 60, 1)
}

export const getLifetimeMinutes = (serviceReports: TimeEntry[]): number => {
  return serviceReports.reduce((sum, report) => sum + entryMinutes(report), 0)
}

export const getEarliestReportDate = (
  serviceReports: TimeEntry[]
): Date | null => {
  if (serviceReports.length === 0) return null
  let earliestMs = Infinity
  for (const report of serviceReports) {
    const ms = new Date(report.date).getTime()
    if (ms < earliestMs) earliestMs = ms
  }
  return earliestMs === Infinity ? null : new Date(earliestMs)
}

export const getServiceYearEndYearsSpan = (
  serviceReports: TimeEntry[],
  nowMoment?: moment.Moment
): number[] => {
  const earliest = getEarliestReportDate(serviceReports)
  if (!earliest) return []

  const earliestMoment = momentStoredDate(earliest)
  const earliestStart = getServiceYearFromDate(earliestMoment)
  const now = nowMoment ?? moment()
  const currentStart = getServiceYearFromDate(now)

  const firstEnd = earliestStart + 1
  const lastEnd = currentStart + 1
  if (lastEnd < firstEnd) return []

  const endYears: number[] = []
  for (let y = firstEnd; y <= lastEnd; y++) endYears.push(y)
  return endYears
}

const storedYearMonth = (date: Date | string) => {
  const m = momentStoredDate(date)
  return { year: m.year(), month: m.month() }
}

export type ServiceYearTotal = {
  minutes: number

  reportCount: number
}

export const getServiceYearTotalsByEndYear = (
  serviceReports: TimeEntry[]
): Map<number, ServiceYearTotal> => {
  const totals = new Map<number, ServiceYearTotal>()
  for (const report of serviceReports) {
    const stored = storedDateParts(report.date) ?? storedYearMonth(report.date)
    const endYear = serviceYearOf(stored) + 1
    const total = totals.get(endYear)
    if (total) {
      total.minutes += entryMinutes(report)
      total.reportCount += 1
    } else {
      totals.set(endYear, { minutes: entryMinutes(report), reportCount: 1 })
    }
  }
  return totals
}

export const getAvailableEarlierEndYears = (
  endYears: number[],
  currentEndYear: number,
  floorYearsBack: number
): number[] => {
  if (endYears.length === 0) return []
  const earliest = Math.min(...endYears)
  const floor = currentEndYear - floorYearsBack
  const upper = earliest - 1
  if (upper < floor) return []
  const present = new Set(endYears)
  const out: number[] = []
  for (let y = upper; y >= floor; y--) {
    if (!present.has(y)) out.push(y)
  }
  return out
}

type ReportQueryResult = {
  month: number
  year: number
  report: TimeEntry
}

export const getReport = (
  years: TimeEntriesByYear,
  report: TimeEntry | undefined
): ReportQueryResult | undefined => {
  if (!report) {
    return
  }
  for (const [year, months] of Object.entries(years)) {
    for (const [month, entries] of Object.entries(months)) {
      const found = entries.find((entry) => entry.id === report.id)
      if (found)
        return { year: Number(year), month: Number(month), report: found }
    }
  }
}

export const getYearsReports = (
  serviceReports: TimeEntriesByYear,
  year: number
): TimeEntriesByMonth => {
  if (!serviceReports[year]) {
    return {}
  }
  return serviceReports[year]
}

export const getMonthsReports = (
  serviceReports: TimeEntriesByYear,
  month: number | undefined,
  _year: number | undefined
): TimeEntry[] => {
  if (_year === undefined || month === undefined) {
    return []
  }

  const year = getYearsReports(serviceReports, _year)
  if (!year || !year[month]) {
    return []
  }
  return [...year[month]]
}
