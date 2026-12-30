import { invitedOn } from '@/lib/buddyAttendance'
export { invitedOn } from '@/lib/buddyAttendance'
import moment from 'moment'
import {
  localDayKey,
  normalizeDateForStorage,
  storedDayKey,
} from '@/lib/normalizeDate'
import {
  getEffectiveMinutesForRecurringPlan,
  getEffectiveNoteForRecurringPlan,
  getEffectiveStartTimeInMinutesForRecurringPlan,
  getPlansIntersectingDay,
  isRecurringPlanAnytimeOnDate,
} from '@/lib/recurrence'
import type { DayPlan, RecurringPlan } from '@/types/timeEntry'

type Invitations = Pick<RecurringPlan, 'seriesBuddies' | 'buddyDates'>

export const hasRecurringInvitations = (plan: Invitations) =>
  !!plan.seriesBuddies?.length ||
  Object.values(plan.buddyDates ?? {}).some((ids) => ids.length > 0)

const sameMembers = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id) => b.includes(id))

export function changeInvitations(
  plan: Invitations,
  day: string,
  selected: string[],
  scope: 'instance' | 'all'
): Invitations {
  const series = plan.seriesBuddies ?? []
  const dates = { ...plan.buddyDates }
  if (scope === 'instance') {
    if (sameMembers(series, selected)) delete dates[day]
    else dates[day] = selected
    return { buddyDates: Object.keys(dates).length ? dates : undefined }
  }
  const before = invitedOn(plan, day)
  const added = selected.filter((id) => !before.includes(id))
  const remove = new Set(before.filter((id) => !selected.includes(id)))
  const apply = (ids: string[]) => [
    ...new Set([...ids.filter((id) => !remove.has(id)), ...added]),
  ]
  const seriesBuddies = apply(series)
  for (const [key, ids] of Object.entries(dates)) {
    const next = apply(ids)
    if (sameMembers(seriesBuddies, next)) delete dates[key]
    else dates[key] = next
  }
  return {
    seriesBuddies: seriesBuddies.length ? seriesBuddies : undefined,
    buddyDates: Object.keys(dates).length ? dates : undefined,
  }
}

export function forgetRecurringBuddies(
  plan: RecurringPlan,
  removed: Set<string>
): Invitations | undefined {
  const all = [
    ...(plan.seriesBuddies ?? []),
    ...Object.values(plan.buddyDates ?? {}).flat(),
  ]
  if (!all.some((id) => removed.has(id))) return
  const keep = (ids: string[]) => ids.filter((id) => !removed.has(id))
  return {
    seriesBuddies: plan.seriesBuddies && keep(plan.seriesBuddies),
    buddyDates:
      plan.buddyDates &&
      Object.fromEntries(
        Object.entries(plan.buddyDates).map(([day, ids]) => [day, keep(ids)])
      ),
  }
}

export const occurrenceId = (plan: RecurringPlan, day: string) =>
  `recurring:${plan.buddySeriesId ?? plan.id}:${day}`

export const occurrenceKeyParts = (key: string) => {
  const match = /^plan:recurring:(.+):(\d{4}-\d{2}-\d{2})$/.exec(key)
  return match ? { seriesId: match[1], day: match[2] } : undefined
}

export function occurrencePlan(plan: RecurringPlan, date: Date): DayPlan {
  const day = localDayKey(date)
  return {
    id: occurrenceId(plan, day),
    date: normalizeDateForStorage(date),
    minutes: getEffectiveMinutesForRecurringPlan(plan, date),
    startTimeInMinutes: getEffectiveStartTimeInMinutesForRecurringPlan(
      plan,
      date
    ),
    anytime: isRecurringPlanAnytimeOnDate(plan, date),
    ...getEffectiveNoteForRecurringPlan(plan, date),
    title: plan.title,
    location: plan.location,
    buddies: invitedOn(plan, day),
    updatedAt: plan.updatedAt,
  }
}

export const INVITE_DAYS_AHEAD = 28

export function recurringInvitations(
  plans: RecurringPlan[],
  now: number,
  daysBack = 0
) {
  const shared = plans.filter(hasRecurringInvitations)
  const invitations: (DayPlan & { recurringPlanId: string })[] = []
  if (!shared.length) return invitations
  const date = moment(now).startOf('day').hour(12).subtract(daysBack, 'days')
  for (let i = -daysBack; i <= INVITE_DAYS_AHEAD; i++, date.add(1, 'day')) {
    const day = date.toDate()
    for (const plan of getPlansIntersectingDay(day, shared)) {
      if (!invitedOn(plan, localDayKey(day)).length) continue
      invitations.push({
        ...occurrencePlan(plan, day),
        recurringPlanId: plan.id,
      })
    }
  }
  return invitations
}

export function firstOccurrence(plan: RecurringPlan): Date | undefined {
  const day = moment(storedDayKey(plan.startDate), 'YYYY-MM-DD').hour(12)
  for (let i = 0; i < 93; i++, day.add(1, 'day')) {
    if (getPlansIntersectingDay(day.toDate(), [plan]).length)
      return day.toDate()
  }
}
