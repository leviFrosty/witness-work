import { invitedOn } from './recurringInvites'
import moment from 'moment'
import {
  atMinutesOfDay,
  DEFAULT_START_TIME_IN_MINUTES,
} from '@/lib/normalizeDate'
import type { PlannedDayContribution, RecurringPlan } from '@/lib/recurrence'
import type { DayPlan } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import {
  contributionStart,
  plansOnDay,
} from '@/features/buddies/lib/planOccurrences'
import {
  isOpenInvitation,
  organizerMinutes,
} from '@/features/buddies/lib/linkedPlans'
import {
  incomingShareKey,
  type IncomingShare,
} from '@/features/buddies/lib/state'

export type ConflictChoice = 'cancel' | 'keep_both' | 'replace'

export type InvitationConflict = {
  key: string
  kind:
    | 'private'
    | 'recurring'
    | 'linked'
    | 'invited'
    | 'invitation'
    | 'followUp'
  day: string
  start?: number
  minutes?: number
  title?: string
  from?: string
  replace?: PlannedDayContribution
}

export type InvitationScheduleSource = {
  dayPlans: DayPlan[]
  recurringPlans: RecurringPlan[]
  visits: Visit[]
  incomingShares: Record<string, IncomingShare>
  now: number
  includeShared: boolean
}

function planWindow(day: string, start: number | undefined, minutes: number) {
  const date = moment(day, 'YYYY-MM-DD')
  const from = atMinutesOfDay(date, start ?? 0).valueOf()
  const until =
    start === undefined
      ? atMinutesOfDay(date, 1440).valueOf()
      : from + minutes * 60000
  return { from, until }
}

export function invitationConflicts(
  invitation: IncomingShare,
  schedule: InvitationScheduleSource
) {
  return invitationSchedule(invitation, schedule).conflicts
}

export function invitationSchedule(
  invitation: IncomingShare,
  {
    dayPlans,
    recurringPlans,
    visits,
    incomingShares,
    now,
    includeShared,
  }: InvitationScheduleSource,
  contextMinutes = 0
) {
  const { d, s } = invitation.details
  const slot = planWindow(d, s, organizerMinutes(invitation))
  const from = slot.from - contextMinutes * 60000
  const until = slot.until + contextMinutes * 60000
  const items: InvitationConflict[] = []
  const conflicts: InvitationConflict[] = []
  const linked = new Set([
    incomingShareKey(invitation.from, invitation.shareId),
  ])

  function addPlan(item: InvitationConflict & { minutes: number }) {
    if (item.minutes <= 0 || (!includeShared && !item.replace)) return
    const window = planWindow(item.day, item.start, item.minutes)
    if (!(window.from < until && window.until > Math.max(now, from))) return
    items.push(item)
    if (window.from < slot.until && window.until > slot.from)
      conflicts.push(item)
  }

  const day = moment(from).startOf('day').subtract(1, 'day')
  for (; day.valueOf() < until; day.add(1, 'day')) {
    const date = day.toDate()
    const dayKey = day.format('YYYY-MM-DD')
    for (const item of plansOnDay(dayKey, dayPlans, recurringPlans)) {
      const ref = item.source === 'day' ? item.plan.buddyShare : undefined
      if (ref) {
        const key = incomingShareKey(ref.from, ref.shareId)
        if (linked.has(key)) continue
        linked.add(key)
      }
      const kind = ref
        ? 'linked'
        : item.source === 'recurring'
          ? invitedOn(item.plan, dayKey).length
            ? 'invited'
            : 'recurring'
          : item.plan.buddies?.length
            ? 'invited'
            : 'private'
      addPlan({
        key: `${item.source}:${item.plan.id}:${dayKey}`,
        kind,
        day: dayKey,
        start: contributionStart(item, date, DEFAULT_START_TIME_IN_MINUTES),
        minutes: item.minutes,
        title: item.plan.title,
        from: ref?.from,
        replace: kind === 'private' || kind === 'recurring' ? item : undefined,
      })
    }
  }

  function addFollowUp(key: string, time: number, buddy?: string) {
    if (time <= now || time < from || time >= until || !Number.isFinite(time))
      return
    const when = moment(time)
    const item: InvitationConflict = {
      key,
      kind: 'followUp',
      day: when.format('YYYY-MM-DD'),
      start: when.hours() * 60 + when.minutes(),
      from: buddy,
    }
    items.push(item)
    if (time >= slot.from && time < slot.until) conflicts.push(item)
  }

  if (includeShared) {
    for (const { id, followUp } of visits) {
      if (followUp && !followUp.dismissed)
        addFollowUp(`visit:${id}`, new Date(followUp.date).getTime())
    }
    for (const share of Object.values(incomingShares)) {
      const key = incomingShareKey(share.from, share.shareId)
      if (
        linked.has(key) ||
        share.status === 'declined' ||
        !isOpenInvitation(share, now)
      )
        continue
      const { d: day, s: start, title } = share.details
      if (share.type === 'followUp') {
        if (share.status === 'going' && start !== undefined)
          addFollowUp(key, atMinutesOfDay(day, start).valueOf(), share.from)
      } else {
        addPlan({
          key,
          kind: share.status === 'going' ? 'linked' : 'invitation',
          day,
          start,
          minutes: organizerMinutes(share),
          title,
          from: share.from,
        })
      }
    }
  }
  const byTime = (a: InvitationConflict, b: InvitationConflict) =>
    a.day.localeCompare(b.day) || (a.start ?? -1) - (b.start ?? -1)
  return {
    slot,
    from,
    until,
    items: items.sort(byTime),
    conflicts: conflicts.sort(byTime),
  }
}
