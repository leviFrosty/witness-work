import moment from 'moment'
import { dayPlansByDayKey } from '@/lib/dayPlansByDay'
import {
  isAnchoredIsoString,
  isStoredDateAnchored,
  localDayKey,
  storedDateParts,
  storedDayKey,
} from '@/lib/normalizeDate'
import {
  daysInCalendarMonth,
  hasPositivePlannedMinutesForDayParts,
  weekdayFromEpochDay,
} from '@/lib/recurrence'
import { entryMinutes } from '@/lib/entryMinutes'
import type {
  DayPlan,
  RecurringPlan,
  TimeEntriesByYear,
} from '@/types/timeEntry'

const MS_PER_DAY = 86_400_000
const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))
const formatDayKey = (year: number, month: number, day: number) =>
  `${year}-${pad2(month + 1)}-${pad2(day)}`

export type StreakKind = 'plans' | 'months'

export const STREAK_MIN = 3

const DAY = 'YYYY-MM-DD'

const MAX_LOOKBACK_DAYS = 3650

const PLANS_AHEAD_DAYS = 56

const REMINDER_HOUR = 18

export type ServiceStreak = {
  kind: StreakKind
  count: number

  latest: string | null

  since: string | null

  due: { period: string; endsAt: Date } | null
}

export type StreakRecords = {
  serviceReports: TimeEntriesByYear
  dayPlans: DayPlan[]
  recurringPlans: RecurringPlan[]
}

type ServiceDaysCacheEntry = {
  days: Map<string, number>
  hasNonAnchored: boolean
  tzOffset: number
}

const serviceDaysCache = new WeakMap<TimeEntriesByYear, ServiceDaysCacheEntry>()

function cachedServiceDays(reports: TimeEntriesByYear): Map<string, number> {
  const cached = serviceDaysCache.get(reports)
  const tzOffset = new Date().getTimezoneOffset()
  if (cached && (!cached.hasNonAnchored || cached.tzOffset === tzOffset)) {
    return cached.days
  }
  const days = new Map<string, number>()
  let hasNonAnchored = false
  for (const year of Object.values(reports)) {
    for (const month of Object.values(year)) {
      for (const entry of month) {
        if (entry.rollover) continue
        if (
          !hasNonAnchored &&
          !isAnchoredIsoString(entry.date) &&
          !isStoredDateAnchored(entry.date)
        ) {
          hasNonAnchored = true
        }
        const key = storedDayKey(entry.date)
        const minutes = entryMinutes(entry)
        days.set(key, (days.get(key) ?? 0) + minutes)
      }
    }
  }
  serviceDaysCache.set(reports, { days, hasNonAnchored, tzOffset })
  return days
}

export function serviceDays(reports: TimeEntriesByYear): Map<string, number> {
  return new Map(cachedServiceDays(reports))
}

function findEarliestPlanKey(
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[]
): string | null {
  let earliest: string | null = null
  for (let i = 0; i < dayPlans.length; i++) {
    const key = storedDayKey(dayPlans[i].date)
    if (!earliest || key < earliest) earliest = key
  }
  for (let i = 0; i < recurringPlans.length; i++) {
    const key = storedDayKey(recurringPlans[i].startDate)
    if (!earliest || key < earliest) earliest = key
  }
  return earliest
}

function plansStreak(records: StreakRecords, now: Date): ServiceStreak {
  const days = cachedServiceDays(records.serviceReports)
  const earliest = findEarliestPlanKey(records.dayPlans, records.recurringPlans)
  if (!earliest)
    return { kind: 'plans', count: 0, latest: null, since: null, due: null }

  const dayPlansByDay = dayPlansByDayKey(records.dayPlans)
  const isKept = (key: string) => (days.get(key) ?? 0) > 0

  const todayYear = now.getFullYear()
  const todayMonth = now.getMonth()
  const todayDay = now.getDate()
  const todayEpoch = Date.UTC(todayYear, todayMonth, todayDay) / MS_PER_DAY
  const todayWeekday = weekdayFromEpochDay(todayEpoch)

  let count = 0
  let latest: string | null = null
  let since: string | null = null
  let year = todayYear
  let month = todayMonth
  let day = todayDay
  let epochDay = todayEpoch
  let weekday = todayWeekday

  for (let i = 0; i < MAX_LOOKBACK_DAYS; i++) {
    const key = formatDayKey(year, month, day)
    if (key < earliest) break
    if (
      hasPositivePlannedMinutesForDayParts(
        year,
        month,
        day,
        epochDay,
        weekday,
        dayPlansByDay.get(key),
        records.recurringPlans
      )
    ) {
      if (isKept(key)) {
        count++
        latest ??= key
        since = key
      } else if (i > 1) {
        break
      }
    }
    day--
    epochDay--
    weekday = weekday === 0 ? 6 : weekday - 1
    if (day === 0) {
      month--
      if (month < 0) {
        month = 11
        year--
      }
      day = daysInCalendarMonth(year, month)
    }
  }

  let due: ServiceStreak['due'] = null
  let aYear = todayYear
  let aMonth = todayMonth
  let aDay = todayDay - 1
  if (aDay === 0) {
    aMonth--
    if (aMonth < 0) {
      aMonth = 11
      aYear--
    }
    aDay = daysInCalendarMonth(aYear, aMonth)
  }
  let aMonthDays = daysInCalendarMonth(aYear, aMonth)
  let aEpoch = todayEpoch - 1
  let aWeekday = todayWeekday === 0 ? 6 : todayWeekday - 1

  for (let i = -1; i <= PLANS_AHEAD_DAYS; i++) {
    const key = formatDayKey(aYear, aMonth, aDay)
    if (
      hasPositivePlannedMinutesForDayParts(
        aYear,
        aMonth,
        aDay,
        aEpoch,
        aWeekday,
        dayPlansByDay.get(key),
        records.recurringPlans
      ) &&
      !(i <= 0 && isKept(key))
    ) {
      due = {
        period: key,
        endsAt: new Date(aYear, aMonth, aDay + 2, 0, 0, 0, 0),
      }
      break
    }
    aDay++
    aEpoch++
    aWeekday = aWeekday === 6 ? 0 : aWeekday + 1
    if (aDay > aMonthDays) {
      aDay = 1
      aMonth++
      if (aMonth === 12) {
        aMonth = 0
        aYear++
      }
      aMonthDays = daysInCalendarMonth(aYear, aMonth)
    }
  }
  return { kind: 'plans', count, latest, since, due }
}

function monthsStreak(records: StreakRecords, now: Date): ServiceStreak {
  const months = new Set<string>()
  for (const day of cachedServiceDays(records.serviceReports).keys())
    months.add(`${day.slice(0, 7)}-01`)
  const has = (month: moment.Moment) => months.has(month.format(DAY))

  const current = moment(now).startOf('month')
  let count = 0
  let latest: string | null = null
  let since: string | null = null
  const cursor = current.clone()
  for (
    let i = 0;
    i < MAX_LOOKBACK_DAYS / 30;
    i++, cursor.subtract(1, 'month')
  ) {
    if (has(cursor)) {
      count++
      latest ??= cursor.format(DAY)
      since = cursor.format(DAY)
    } else if (i > 1) break
  }

  let due: ServiceStreak['due'] = null
  const ahead = current.clone().subtract(1, 'month')
  for (let i = -1; i <= 1; i++, ahead.add(1, 'month')) {
    if (i <= 0 && has(ahead)) continue
    due = {
      period: ahead.format(DAY),
      endsAt: ahead.clone().add(2, 'months').toDate(),
    }
    break
  }
  return { kind: 'months', count, latest, since, due }
}

const MAX_CACHED_DAYS_PER_RECORDS = 64

type StreakCacheTree<T> = WeakMap<
  TimeEntriesByYear,
  WeakMap<DayPlan[], WeakMap<RecurringPlan[], Map<string, T>>>
>

function getRecordCacheMap<T>(
  root: StreakCacheTree<T>,
  records: StreakRecords
): Map<string, T> {
  let byDayPlans = root.get(records.serviceReports)
  if (!byDayPlans) {
    byDayPlans = new WeakMap()
    root.set(records.serviceReports, byDayPlans)
  }
  let byRecurring = byDayPlans.get(records.dayPlans)
  if (!byRecurring) {
    byRecurring = new WeakMap()
    byDayPlans.set(records.dayPlans, byRecurring)
  }
  let byKey = byRecurring.get(records.recurringPlans)
  if (!byKey) {
    byKey = new Map()
    byRecurring.set(records.recurringPlans, byKey)
  }
  return byKey
}

const streakCache: StreakCacheTree<ServiceStreak> = new WeakMap()

export function serviceStreak(
  kind: StreakKind,
  records: StreakRecords,
  now: Date = new Date()
): ServiceStreak {
  const key = `${kind}:${localDayKey(now)}@${now.getTimezoneOffset()}`
  const byKey = getRecordCacheMap(streakCache, records)
  const hit = byKey.get(key)
  if (hit) return hit
  const streak =
    kind === 'plans' ? plansStreak(records, now) : monthsStreak(records, now)
  if (byKey.size >= MAX_CACHED_DAYS_PER_RECORDS) {
    const oldest = byKey.keys().next().value
    if (oldest !== undefined) byKey.delete(oldest)
  }
  byKey.set(key, streak)
  return streak
}

export const shownStreak = (streak: ServiceStreak): number =>
  Math.max(0, streak.count)

export const streakRemindersOn = (prefs: {
  streakReminders: boolean
  showStreaks: boolean
}): boolean => prefs.streakReminders && prefs.showStreaks

export function streakEndsSoon(streak: ServiceStreak, now: Date): boolean {
  if (!shownStreak(streak) || !streak.due) return false
  const { endsAt } = streak.due

  const from = moment(endsAt)
    .subtract(streak.kind === 'plans' ? 1 : 7, 'days')
    .startOf('day')
  return now.getTime() >= from.valueOf() && now < endsAt
}

export function streakReminderAt(streak: ServiceStreak): Date | null {
  if (streak.count < STREAK_MIN || !streak.due) return null
  return moment(streak.due.endsAt)
    .subtract(streak.kind === 'plans' ? 1 : 3, 'days')
    .hour(REMINDER_HOUR)
    .toDate()
}

export function streakLastsThrough(streak: ServiceStreak, now: Date): string {
  return streak.due
    ? moment(streak.due.endsAt).subtract(1, 'day').format(DAY)
    : moment(now).add(PLANS_AHEAD_DAYS, 'days').format(DAY)
}

const PLAN_MILESTONES = [3, 5, 10, 15, 20, 25, 30, 40, 50]

export function isStreakMilestone(kind: StreakKind, count: number): boolean {
  if (count < STREAK_MIN) return false
  if (kind === 'months') return true
  return PLAN_MILESTONES.includes(count) || (count > 50 && count % 25 === 0)
}

export type SeenStreak = { kind: StreakKind; latest: string | null }

export function nextSeenStreak(
  seen: SeenStreak | null,
  current: Pick<ServiceStreak, 'kind' | 'count' | 'latest'>,
  now: Date = new Date()
): { seen: SeenStreak; grew: boolean } {
  if (!seen || seen.kind !== current.kind)
    return {
      seen: { kind: current.kind, latest: current.latest },
      grew: false,
    }
  if (
    current.latest === null ||
    (seen.latest !== null && current.latest <= seen.latest)
  )
    return { seen, grew: false }
  const unit = current.kind === 'plans' ? 'day' : 'month'
  const recent =
    current.latest >= moment(now).subtract(1, unit).startOf(unit).format(DAY)
  return {
    seen: { kind: current.kind, latest: current.latest },
    grew: seen.latest !== null && recent && current.count >= STREAK_MIN,
  }
}

export type StreakMilestone = {
  count: number

  on: string
}

export type StreakHistory = {
  kept: readonly string[]

  milestones: readonly StreakMilestone[]

  best: number
}

const NO_HISTORY: StreakHistory = { kept: [], milestones: [], best: 0 }

const dayKeyOf = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

function streakCounter() {
  const kept: string[] = []
  const missed: string[] = []
  let breaks = 0
  let start = 0
  return {
    miss: (period: string) => missed.push(period),

    keep: (period: string, before: string): number => {
      while (breaks < missed.length && missed[breaks] < before) breaks++
      const ended = breaks ? missed[breaks - 1] : null
      while (ended && start < kept.length && kept[start] < ended) start++
      kept.push(period)
      return kept.length - start
    },
    kept,
  }
}

function plansHistory(
  records: StreakRecords,
  now: Date,
  milestones: boolean
): StreakHistory {
  const days = cachedServiceDays(records.serviceReports)
  const earliest = findEarliestPlanKey(records.dayPlans, records.recurringPlans)
  if (!earliest) return NO_HISTORY

  const dayPlansByDay = dayPlansByDayKey(records.dayPlans)
  const today = dayKeyOf(now)
  const startParts = storedDateParts(`${earliest}T12:00:00.000Z`)
  let year: number
  let month: number
  let day: number
  if (startParts) {
    year = startParts.year
    month = startParts.month
    day = startParts.day
  } else {
    const from = moment(earliest, DAY)
    year = from.year()
    month = from.month()
    day = from.date()
  }
  let monthDays = daysInCalendarMonth(year, month)
  let epochDay = Date.UTC(year, month, day) / MS_PER_DAY
  let weekday = weekdayFromEpochDay(epochDay)

  const streak = streakCounter()
  const reached: StreakMilestone[] = []
  let best = 0
  let before = ''
  for (let i = 0; i < MAX_LOOKBACK_DAYS; i++) {
    const key = formatDayKey(year, month, day)
    if (key > today) break
    const planned = hasPositivePlannedMinutesForDayParts(
      year,
      month,
      day,
      epochDay,
      weekday,
      dayPlansByDay.get(key),
      records.recurringPlans
    )
    if (planned && (days.get(key) ?? 0) > 0) {
      const count = streak.keep(key, before)
      best = Math.max(best, count)
      if (milestones && isStreakMilestone('plans', count))
        reached.push({ count, on: key })
    } else if (planned) streak.miss(key)
    before = key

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
  return { kept: streak.kept, milestones: reached, best }
}

function monthsHistory(
  records: StreakRecords,
  now: Date
): Omit<StreakHistory, 'kept'> {
  const firstDays = new Map<string, string>()
  for (const day of cachedServiceDays(records.serviceReports).keys()) {
    const month = `${day.slice(0, 7)}-01`
    const first = firstDays.get(month)
    if (!first || day < first) firstDays.set(month, day)
  }
  if (!firstDays.size) return { milestones: [], best: 0 }
  const current = moment(now).startOf('month')
  const cursor = moment([...firstDays.keys()].sort()[0], DAY)
  const streak = streakCounter()
  const reached: StreakMilestone[] = []
  let best = 0
  let before = ''
  for (
    let i = 0;
    i < MAX_LOOKBACK_DAYS / 30 && !cursor.isAfter(current);
    i++, cursor.add(1, 'month')
  ) {
    const month = cursor.format(DAY)
    const first = firstDays.get(month)
    if (first) {
      const count = streak.keep(month, before)
      best = Math.max(best, count)
      if (isStreakMilestone('months', count)) reached.push({ count, on: first })
    } else streak.miss(month)
    before = month
  }
  return { milestones: reached, best }
}

const historyCache: StreakCacheTree<StreakHistory> = new WeakMap()

export function streakHistory(
  kind: StreakKind,
  records: StreakRecords,
  now: Date = new Date()
): StreakHistory {
  const key = `${kind}:${localDayKey(now)}@${now.getTimezoneOffset()}`
  const byKey = getRecordCacheMap(historyCache, records)
  const hit = byKey.get(key)
  if (hit) return hit
  const plans = plansHistory(records, now, kind === 'plans')
  const history =
    kind === 'plans'
      ? plans
      : { kept: plans.kept, ...monthsHistory(records, now) }
  if (byKey.size >= MAX_CACHED_DAYS_PER_RECORDS) {
    const oldest = byKey.keys().next().value
    if (oldest !== undefined) byKey.delete(oldest)
  }
  byKey.set(key, history)
  return history
}
