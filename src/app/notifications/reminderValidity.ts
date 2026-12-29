import moment from 'moment'
import type { Visit } from '@/types/visit'
import type { LocalReminder } from '@/lib/reminderSchedule'
import { UNLOGGED_DAY_LISTED_MS } from '@/lib/unloggedDayReminders'
import { localDayKey } from '@/lib/dayKeys'

const HOUR = 60 * 60_000

export const visitReminderEndsAt = (reminder: LocalReminder) =>
  reminder.anchor.getTime() + 4 * HOUR
const RETURNED_CONTACT_DAYS = 7

export const reminderTrayId = (reminder: LocalReminder) =>
  `reminder:${reminder.kind}:${reminder.targetId}:${reminder.date.getTime()}`

export type TrayReminder = LocalReminder & {
  kind: Exclude<LocalReminder['kind'], 'monthReport' | 'routine'>
}

const planEndsAt = (plan: LocalReminder) =>
  plan.anchor.getTime() + Math.max(plan.minutes ?? 0, 60) * 60_000

export function listedUntil(reminder: TrayReminder): number {
  const anchor = reminder.anchor.getTime()
  switch (reminder.kind) {
    case 'visit':
      return visitReminderEndsAt(reminder)
    case 'plan':
      return planEndsAt(reminder)
    case 'contact':
      return anchor + RETURNED_CONTACT_DAYS * 24 * HOUR
    case 'unloggedDay':
      return reminder.date.getTime() + UNLOGGED_DAY_LISTED_MS
    case 'streak':
      return anchor
    case 'weekPlan':
      return moment(reminder.anchor).add(1, 'week').valueOf()
  }
}

export function visitedSince(reminder: LocalReminder, visits: Visit[]) {
  return visits.some(
    (visit) =>
      visit.id !== reminder.targetId &&
      visit.contact.id === reminder.contactId &&
      new Date(visit.date).getTime() >= reminder.date.getTime()
  )
}

export function planStillRelevant(plan: LocalReminder, at: number) {
  return plan.anytime
    ? localDayKey(at) <= localDayKey(plan.anchor)
    : at < planEndsAt(plan)
}
