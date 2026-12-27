import moment from 'moment'
import { entryMinutes } from '@/lib/entryMinutes'
import { momentStoredDate, storedDayKey } from '@/lib/normalizeDate'
import {
  getEffectiveMinutesForRecurringPlan,
  getPlansIntersectingDay,
  plannedMinutesForDay,
  RecurringPlanFrequencies,
  recurringPlansOverlapping,
  type RecurringPlan,
} from '@/lib/recurrence'
import { getPeriodTense, type PeriodTense } from '@/lib/projectedTotalCopy'
import { isCountableEntry } from '@/lib/serviceReport'
import type { DayPlan, TimeEntry } from '@/types/timeEntry'
import type { BuddyDayMarker } from '@/features/buddies/lib/calendarMarkers'
import type { Buddy } from '@/features/buddies/lib/state'
import { dayStatus } from '@/features/plans/lib/dayStatus'
import { dayKeyOf } from '@/features/plans/lib/scheduleRows'

export type MonthFollowThroughStats = {
  tense: PeriodTense
  completed: number
  partial: number
  missed: number
  upcoming: number
  pastPlanned: number
  totalPlannedDays: number
}

export type LeftToPlanStats = {
  tense: PeriodTense
  gapMinutes: number
  openDaysRemaining: number
  perOpenDayMinutes: number | null
  state: 'covered' | 'gap' | 'past' | 'noOpenDays'
}

export type MonthPlannedSummary = {
  tense: PeriodTense
  totalPlannedMinutes: number
  plannedDays: number
  upcomingPlannedMinutes: number
  upcomingDays: number
  loggedMinutes: number
}

export type UpcomingPlannedDay = {
  dateKey: string
  date: Date
  minutes: number
  titles: string[]
  isToday: boolean
}

export type RecurringPlanSummaryItem = {
  id: string
  title?: string
  frequency: RecurringPlanFrequencies
  weekday: number
  monthlyMinutes: number
  occurrences: number
  typicalMinutes: number
}

export type MonthRecurringSummary = {
  plans: RecurringPlanSummaryItem[]
  totalMonthlyMinutes: number
}

export type MonthAvailabilityStats = {
  tense: PeriodTense
  openDaysRemaining: number
  totalOpenDays: number
  offDays: number[]
  meetingDays: number[]
}

export type MonthBuddyPlanDay = {
  dateKey: string
  date: Date
  names: string[]
  isTogether: boolean
}

export type MonthBuddyPlansSummary = {
  totalDays: number
  togetherDays: number
  upcoming: MonthBuddyPlanDay[]
}

type MonthScheduleInputs = {
  month: number
  year: number
  today: Date | string
  reports: TimeEntry[]
  dayPlans: DayPlan[]
  recurringPlans: RecurringPlan[]
}

function resolveToday(today: Date | string): { date: Date; key: string } {
  if (typeof today === 'string') {
    const parsed = moment(today, 'YYYY-MM-DD', true)
    return { date: parsed.toDate(), key: today }
  }
  return { date: today, key: moment(today).format('YYYY-MM-DD') }
}

function indexDayPlansForMonth(dayPlans: DayPlan[], monthPrefix: string) {
  const map = new Map<string, DayPlan[]>()
  for (const plan of dayPlans) {
    const key = storedDayKey(plan.date)
    if (!key.startsWith(monthPrefix)) continue
    const list = map.get(key)
    if (list) list.push(plan)
    else map.set(key, [plan])
  }
  return map
}

function indexReportsForMonth(reports: TimeEntry[]) {
  const map = new Map<string, TimeEntry[]>()
  for (const report of reports) {
    const key = storedDayKey(report.date)
    const list = map.get(key)
    if (list) list.push(report)
    else map.set(key, [report])
  }
  return map
}

function monthPrefixOf(year: number, month: number) {
  return `${year}-${String(month + 1).padStart(2, '0')}-`
}

export function computeMonthFollowThrough({
  month,
  year,
  today,
  reports,
  dayPlans,
  recurringPlans,
}: MonthScheduleInputs): MonthFollowThroughStats {
  const { date: todayDate, key: todayKey } = resolveToday(today)
  const tense = getPeriodTense({ kind: 'month', month, year }, todayDate)
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const prefix = monthPrefixOf(year, month)
  const plansByDay = indexDayPlansForMonth(dayPlans, prefix)
  const reportsByDay = indexReportsForMonth(reports)
  const overlapping = recurringPlansOverlapping(
    recurringPlans,
    new Date(year, month, 1),
    new Date(year, month, daysInMonth)
  )

  let completed = 0
  let partial = 0
  let missed = 0
  let upcoming = 0

  for (let day = 1; day <= daysInMonth; day++) {
    const key = dayKeyOf(year, month, day)
    const localDay = new Date(year, month, day)
    const dp = plansByDay.get(key) ?? []
    const rp = overlapping.length
      ? getPlansIntersectingDay(localDay, overlapping)
      : []
    const hasPlan = dp.length > 0 || rp.length > 0
    if (!hasPlan) continue

    const plannedMinutes = plannedMinutesForDay(localDay, dp, rp)
    const countableReports = (reportsByDay.get(key) ?? []).filter(
      isCountableEntry
    )
    const hasEntries = countableReports.length > 0
    const loggedMinutes = countableReports.reduce(
      (sum, r) => sum + entryMinutes(r),
      0
    )
    const isPast = key < todayKey

    const status = dayStatus({
      hasPlan,
      plannedMinutes,
      hasEntries,
      loggedMinutes,
      isPast,
    })

    if (status === 'met') completed++
    else if (status === 'partial') partial++
    else if (status === 'missed') missed++
    else if (status === 'planned') upcoming++
  }

  const pastPlanned = completed + partial + missed
  return {
    tense,
    completed,
    partial,
    missed,
    upcoming,
    pastPlanned,
    totalPlannedDays: pastPlanned + upcoming,
  }
}

export function computeLeftToPlan({
  month,
  year,
  today,
  standardGapMinutes,
  dayPlans,
  recurringPlans,
  offDays,
}: {
  month: number
  year: number
  today: Date | string
  standardGapMinutes: number
  dayPlans: DayPlan[]
  recurringPlans: RecurringPlan[]
  offDays: number[]
}): LeftToPlanStats {
  const { date: todayDate, key: todayKey } = resolveToday(today)
  const tense = getPeriodTense({ kind: 'month', month, year }, todayDate)
  if (tense === 'past') {
    return {
      tense,
      gapMinutes: standardGapMinutes,
      openDaysRemaining: 0,
      perOpenDayMinutes: null,
      state: 'past',
    }
  }

  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const prefix = monthPrefixOf(year, month)
  const plansByDay = indexDayPlansForMonth(dayPlans, prefix)
  const overlapping = recurringPlansOverlapping(
    recurringPlans,
    new Date(year, month, 1),
    new Date(year, month, daysInMonth)
  )

  let openDaysRemaining = 0
  for (let day = 1; day <= daysInMonth; day++) {
    const key = dayKeyOf(year, month, day)
    if (key < todayKey) continue
    const localDay = new Date(year, month, day)
    if (offDays.includes(localDay.getDay())) continue
    const dp = plansByDay.get(key) ?? []
    const rp = overlapping.length
      ? getPlansIntersectingDay(localDay, overlapping)
      : []
    if (dp.length === 0 && rp.length === 0) openDaysRemaining++
  }

  if (standardGapMinutes <= 0) {
    return {
      tense,
      gapMinutes: 0,
      openDaysRemaining,
      perOpenDayMinutes: 0,
      state: 'covered',
    }
  }

  if (openDaysRemaining === 0) {
    return {
      tense,
      gapMinutes: standardGapMinutes,
      openDaysRemaining: 0,
      perOpenDayMinutes: null,
      state: 'noOpenDays',
    }
  }

  return {
    tense,
    gapMinutes: standardGapMinutes,
    openDaysRemaining,
    perOpenDayMinutes: standardGapMinutes / openDaysRemaining,
    state: 'gap',
  }
}

export function computeMonthPlannedSummary({
  month,
  year,
  today,
  reports,
  dayPlans,
  recurringPlans,
}: MonthScheduleInputs): MonthPlannedSummary {
  const { date: todayDate, key: todayKey } = resolveToday(today)
  const tense = getPeriodTense({ kind: 'month', month, year }, todayDate)
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const prefix = monthPrefixOf(year, month)
  const plansByDay = indexDayPlansForMonth(dayPlans, prefix)
  const reportsByDay = indexReportsForMonth(reports)
  const overlapping = recurringPlansOverlapping(
    recurringPlans,
    new Date(year, month, 1),
    new Date(year, month, daysInMonth)
  )

  let totalPlannedMinutes = 0
  let plannedDays = 0
  let upcomingPlannedMinutes = 0
  let upcomingDays = 0
  let loggedMinutes = 0

  for (const r of reports) {
    loggedMinutes += entryMinutes(r)
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const key = dayKeyOf(year, month, day)
    const localDay = new Date(year, month, day)
    const dp = plansByDay.get(key) ?? []
    const rp = overlapping.length
      ? getPlansIntersectingDay(localDay, overlapping)
      : []
    if (dp.length === 0 && rp.length === 0) continue

    const mins = plannedMinutesForDay(localDay, dp, rp)
    totalPlannedMinutes += mins
    plannedDays++

    const dayReports = reportsByDay.get(key) ?? []
    const hasLogged = dayReports.some(isCountableEntry)
    if (key >= todayKey && !hasLogged) {
      upcomingPlannedMinutes += mins
      upcomingDays++
    }
  }

  return {
    tense,
    totalPlannedMinutes,
    plannedDays,
    upcomingPlannedMinutes,
    upcomingDays,
    loggedMinutes,
  }
}

export function computeUpcomingMonthPlans({
  month,
  year,
  today,
  dayPlans,
  recurringPlans,
  limit = 3,
}: {
  month: number
  year: number
  today: Date | string
  dayPlans: DayPlan[]
  recurringPlans: RecurringPlan[]
  limit?: number
}): UpcomingPlannedDay[] {
  const { date: todayDate, key: todayKey } = resolveToday(today)
  const tense = getPeriodTense({ kind: 'month', month, year }, todayDate)
  if (tense === 'past') return []

  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const prefix = monthPrefixOf(year, month)
  const plansByDay = indexDayPlansForMonth(dayPlans, prefix)
  const overlapping = recurringPlansOverlapping(
    recurringPlans,
    new Date(year, month, 1),
    new Date(year, month, daysInMonth)
  )

  const upcoming: UpcomingPlannedDay[] = []
  for (let day = 1; day <= daysInMonth; day++) {
    const key = dayKeyOf(year, month, day)
    if (key < todayKey) continue
    const localDay = new Date(year, month, day)
    const dp = plansByDay.get(key) ?? []
    const rp = overlapping.length
      ? getPlansIntersectingDay(localDay, overlapping)
      : []
    if (dp.length === 0 && rp.length === 0) continue

    const minutes = plannedMinutesForDay(localDay, dp, rp)
    const titles = [
      ...dp.map((p) => p.title?.trim()),
      ...rp.map((p) => p.title?.trim()),
    ].filter((t): t is string => Boolean(t))

    upcoming.push({
      dateKey: key,
      date: localDay,
      minutes,
      titles: [...new Set(titles)],
      isToday: key === todayKey,
    })
    if (upcoming.length >= limit) break
  }

  return upcoming
}

export function computeMonthRecurringSummary({
  month,
  year,
  recurringPlans,
}: {
  month: number
  year: number
  recurringPlans: RecurringPlan[]
}): MonthRecurringSummary {
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const overlapping = recurringPlansOverlapping(
    recurringPlans,
    new Date(year, month, 1),
    new Date(year, month, daysInMonth)
  )

  if (!overlapping.length) return { plans: [], totalMonthlyMinutes: 0 }

  const stats = new Map<
    string,
    { plan: RecurringPlan; monthlyMinutes: number; occurrences: number }
  >()

  for (let day = 1; day <= daysInMonth; day++) {
    const localDay = new Date(year, month, day)
    const intersecting = getPlansIntersectingDay(localDay, overlapping)
    for (const plan of intersecting) {
      const minutes = getEffectiveMinutesForRecurringPlan(plan, localDay)
      const current = stats.get(plan.id) ?? {
        plan,
        monthlyMinutes: 0,
        occurrences: 0,
      }
      current.monthlyMinutes += minutes
      current.occurrences++
      stats.set(plan.id, current)
    }
  }

  let totalMonthlyMinutes = 0
  const plans: RecurringPlanSummaryItem[] = []
  for (const { plan, monthlyMinutes, occurrences } of stats.values()) {
    totalMonthlyMinutes += monthlyMinutes
    plans.push({
      id: plan.id,
      title: plan.title?.trim() || undefined,
      frequency: plan.recurrence.frequency,
      weekday:
        plan.recurrence.monthlyByWeekdayConfig?.weekday ??
        momentStoredDate(plan.startDate).day(),
      monthlyMinutes,
      occurrences,
      typicalMinutes: plan.minutes,
    })
  }

  plans.sort((a, b) => b.monthlyMinutes - a.monthlyMinutes)
  return { plans, totalMonthlyMinutes }
}

export function computeMonthAvailability({
  month,
  year,
  today,
  offDays,
  meetingDays,
}: {
  month: number
  year: number
  today: Date | string
  offDays: number[]
  meetingDays: number[]
}): MonthAvailabilityStats {
  const { date: todayDate, key: todayKey } = resolveToday(today)
  const tense = getPeriodTense({ kind: 'month', month, year }, todayDate)
  const daysInMonth = new Date(year, month + 1, 0).getDate()

  let totalOpenDays = 0
  let openDaysRemaining = 0

  for (let day = 1; day <= daysInMonth; day++) {
    const localDay = new Date(year, month, day)
    const dow = localDay.getDay()
    if (offDays.includes(dow)) continue
    totalOpenDays++
    if (dayKeyOf(year, month, day) >= todayKey) openDaysRemaining++
  }

  return {
    tense,
    openDaysRemaining: tense === 'past' ? 0 : openDaysRemaining,
    totalOpenDays,
    offDays,
    meetingDays,
  }
}

export function computeMonthBuddyPlans({
  month,
  year,
  today,
  buddyMarkers,
  nameOf,
  limit = 3,
}: {
  month: number
  year: number
  today: Date | string
  buddyMarkers: Record<string, BuddyDayMarker>
  nameOf: (buddy: Buddy) => string
  limit?: number
}): MonthBuddyPlansSummary {
  const prefix = monthPrefixOf(year, month)
  const { key: todayKey } = resolveToday(today)
  const entries = Object.entries(buddyMarkers)
    .filter(([key, marker]) => {
      if (!key.startsWith(prefix)) return false
      return marker.withBuddies.length > 0 || marker.goingOut.length > 0
    })
    .sort(([a], [b]) => a.localeCompare(b))

  let togetherDays = 0
  const upcoming: MonthBuddyPlanDay[] = []

  for (const [dateKey, marker] of entries) {
    const isTogether = marker.withBuddies.length > 0
    if (isTogether) togetherDays++

    if (dateKey >= todayKey && upcoming.length < limit) {
      const buddies = isTogether ? marker.withBuddies : marker.goingOut
      upcoming.push({
        dateKey,
        date: moment(dateKey, 'YYYY-MM-DD').toDate(),
        names: buddies.map(nameOf),
        isTogether,
      })
    }
  }

  return {
    totalDays: entries.length,
    togetherDays,
    upcoming,
  }
}
