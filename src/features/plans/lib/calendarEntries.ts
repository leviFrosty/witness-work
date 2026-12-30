import moment from 'moment'
import {
  isAppointment,
  followUpAnswer,
  visitsByContact,
} from '@/lib/conversations'
import { entryMinutes } from '@/lib/entryMinutes'
import { DEFAULT_START_TIME_IN_MINUTES, localDayKey } from '@/lib/normalizeDate'
import {
  resolvePlannedContributionsForDay,
  type RecurringPlan,
} from '@/lib/recurrence'
import type { Contact } from '@/types/contact'
import type { TimeEntry } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import { contributionStart } from '@/features/buddies/lib/planOccurrences'
import {
  isOpenInvitation,
  organizerMinutes,
} from '@/features/buddies/lib/linkedPlans'
import {
  incomingShareKey,
  type IncomingShare,
} from '@/features/buddies/lib/state'
import {
  DAY_MINUTES,
  minutesOfDay,
  layoutTimeBlocks,
} from '@/lib/layoutTimeBlocks'
import type { ScheduleDayIndex } from './scheduleDayIndex'

type Target =
  | { kind: 'day'; id: string }
  | { kind: 'recurring'; id: string; date: Date }
  | { kind: 'report'; report: TimeEntry }
  | { kind: 'followUp'; visit: Visit; contact: Contact }
  | { kind: 'share'; share: IncomingShare }

export type CalendarEntry = {
  key: string
  target: Target
  title?: string
  categoryId?: string
  start?: number
  minutes?: number
}

type Source = {
  index: ScheduleDayIndex
  recurringPlans: RecurringPlan[]
  contacts: Contact[]
  visits: Visit[]
  shares: IncomingShare[]
  now: number
}

export function calendarEntries(
  date: Date,
  { index, recurringPlans, contacts, visits, shares, now }: Source
) {
  const day = localDayKey(date)
  const entries: CalendarEntry[] = []
  const linked = new Set<string>()
  const previous = moment(date).subtract(1, 'day').toDate()
  for (const occurrence of [previous, date]) {
    const key = localDayKey(occurrence)
    const plans = resolvePlannedContributionsForDay(
      occurrence,
      index.dayPlansByDay.get(key) ?? [],
      recurringPlans
    )
    for (const item of plans) {
      const { plan, minutes } = item
      const start = contributionStart(
        item,
        occurrence,
        DEFAULT_START_TIME_IN_MINUTES
      )
      if (
        occurrence === previous &&
        (start === undefined || start + minutes <= DAY_MINUTES)
      )
        continue
      const ref = item.source === 'day' && item.plan.buddyShare
      if (ref) linked.add(incomingShareKey(ref.from, ref.shareId))
      entries.push({
        key: `${item.source}-${plan.id}-${key}`,
        target: { kind: item.source, id: plan.id, date: occurrence },
        title: plan.title,
        categoryId: plan.categoryId,
        start: occurrence === previous ? start! - DAY_MINUTES : start,
        minutes,
      })
    }
  }
  for (const report of index.reportsByDay.get(day) ?? []) {
    entries.push({
      key: 'report-' + report.id,
      target: { kind: 'report', report },
      categoryId: report.categoryId,
      minutes: entryMinutes(report),
    })
  }

  const due = visits.filter(
    (v) => isAppointment(v) && localDayKey(v.followUp!.date) === day
  )
  const byContact = visitsByContact(
    due.length ? visits : [],
    new Set(due.map((v) => v.contact.id))
  )
  const active = new Map(contacts.map((c) => [c.id, c]))
  for (const { shared } of contacts) {
    if (shared?.scope !== 'followUp') continue
    const owner = shared.members.find((m) => m.role === 'owner')
    if (owner?.inboxId)
      linked.add(incomingShareKey(owner.inboxId, shared.spaceId))
  }
  for (const visit of due) {
    const contact = active.get(visit.contact.id)
    if (
      !contact ||
      contact.shared?.myEffectiveAccess?.followUps === false ||
      followUpAnswer(visit, byContact.get(contact.id) ?? [])
    )
      continue
    const shared = contact.shared
    if (shared?.scope === 'followUp') {
      if (
        shared.guestDismissedAt ||
        (shared.completionState && shared.completionState !== 'open')
      )
        continue
    }
    entries.push({
      key: 'visit-' + visit.id,
      target: { kind: 'followUp', visit, contact },
      start: minutesOfDay(new Date(visit.followUp!.date)),
    })
  }
  for (const share of shares) {
    const { d, s, title } = share.details
    if (d !== day || (share.type === 'followUp' && share.status !== 'going'))
      continue
    const key = incomingShareKey(share.from, share.shareId)
    if (
      linked.has(key) ||
      share.status === 'declined' ||
      !isOpenInvitation(share, now)
    )
      continue
    entries.push({
      key: 'share-' + key,
      target: { kind: 'share', share },
      start: s,
      title,
      minutes: share.type === 'plan' ? organizerMinutes(share) : undefined,
    })
  }
  return entries
}

export function layoutDay(entries: CalendarEntry[], minimumMinutes: number) {
  const anytime = entries.filter((item) => item.start === undefined)
  const blocks = layoutTimeBlocks(
    entries.flatMap((entry) => {
      if (entry.start === undefined) return []
      const s = Math.max(0, entry.start)
      const end = Math.min(DAY_MINUTES, entry.start + (entry.minutes ?? 0))
      return [{ entry, s, m: Math.max(minimumMinutes, end - s) }]
    })
  )
  return { anytime, blocks }
}
