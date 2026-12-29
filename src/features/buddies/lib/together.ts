import type { PlanChange } from './planChanges'
import type { Contact } from '@/types/contact'
import type { DayPlan } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import {
  attendanceStatus,
  formerInvitees,
  type Attendance,
} from '@/lib/buddyAttendance'
import { effectiveShareStatus } from '@/features/buddies/lib/linkedPlans'
import type { ShareDetails, ShareType } from '@/features/buddies/lib/schemas'
import { hasSharedEventEnded } from '@/features/buddies/lib/shareTiming'
import {
  followUpShareDetails,
  followUpShareKey,
  planShareDetails,
  planShareKey,
} from '@/features/buddies/lib/shares'
import type { BuddiesState, ReceivedReply } from '@/features/buddies/lib/state'

type Attendee = { inboxId: string; status: Attendance; formerName?: string }

export type TogetherItem = {
  key: string
  type: ShareType
  details: ShareDetails
  planId?: string
  planChange?: PlanChange
} & (
  | {
      direction: 'incoming'
      inboxId: string
      shareKey: string
      status: 'pending' | 'going' | 'declined'
    }
  | {
      direction: 'outgoing'
      attendees: Attendee[]
      recurringPlanId?: string
      visitId?: string
    }
)

export const isTogether = (item: TogetherItem) =>
  item.direction === 'incoming'
    ? item.status === 'going'
    : item.attendees.some(({ status }) => status === 'going')

const byWhen = (a: TogetherItem, b: TogetherItem) =>
  a.details.d === b.details.d
    ? (a.details.s ?? -1) - (b.details.s ?? -1)
    : a.details.d < b.details.d
      ? -1
      : 1

type TogetherInput = {
  incomingShares: BuddiesState['incomingShares']
  unsentShares?: BuddiesState['unsentShares']
  dayPlans: (DayPlan & { recurringPlanId?: string })[]
  visits: Visit[]
  contacts: Pick<Contact, 'id' | 'name' | 'address' | 'coordinate'>[]
  today: Date
}

export function buildTogether(
  input: TogetherInput & {
    inboxId: string
    replyFor: (shareKey: string) => ReceivedReply | undefined
  }
) {
  return collectTogether(
    {
      ...input,
      buddies: [{ inboxId: input.inboxId }],
      replyFor: (_, key) => input.replyFor(key),
    },
    false
  )
}

type GroupInput = TogetherInput & {
  buddies: { inboxId: string }[]
  replyFor: (inboxId: string, shareKey: string) => ReceivedReply | undefined
}

export function buildTogetherWithBuddies(input: GroupInput) {
  return collectTogether(input, true)
}

function collectTogether(input: GroupInput, includeFormer: boolean) {
  const now = input.today.getTime()
  const ids = new Set(input.buddies.map((buddy) => buddy.inboxId))
  const needsAnswer: TogetherItem[] = []
  const together: TogetherItem[] = []
  for (const [shareKey, share] of Object.entries(input.incomingShares)) {
    if (
      !ids.has(share.from) ||
      share.expiresAt <= now ||
      hasSharedEventEnded(share, now)
    )
      continue
    const status = effectiveShareStatus(share, input.dayPlans)
    if (status === 'cancelled') continue
    const linked = input.dayPlans.find(
      (plan) =>
        plan.buddyShare?.from === share.from &&
        plan.buddyShare.shareId === share.shareId
    )
    const item: TogetherItem = {
      key: `in:${shareKey}`,
      inboxId: share.from,
      type: share.type,
      details: share.details,
      direction: 'incoming',
      shareKey,
      status,
      planId: linked?.id,
      planChange: share.planChange,
    }
    if (status === 'pending') needsAnswer.push(item)
    else together.push(item)
  }

  const addInvitation = (
    event: {
      key: string
      type: ShareType
      details: ShareDetails
      planId?: string
      recurringPlanId?: string
      visitId?: string
    },
    invited: string[]
  ) => {
    if (hasSharedEventEnded(event, now)) return
    const unsent = input.unsentShares?.[event.key]
    const attendees: Attendee[] = [...new Set(invited)]
      .filter((id) => ids.has(id))
      .map((inboxId) => ({
        inboxId,
        status: attendanceStatus(
          input.replyFor(inboxId, event.key),
          unsent?.[inboxId]
        ),
      }))
    if (includeFormer && unsent)
      attendees.push(...formerInvitees(unsent, input.buddies))
    if (attendees.length)
      together.push({ ...event, direction: 'outgoing', attendees })
  }

  for (const plan of input.dayPlans) {
    if (
      plan.buddyShare ||
      (!plan.buddies?.length && !input.unsentShares?.[planShareKey(plan.id)])
    )
      continue
    addInvitation(
      {
        key: planShareKey(plan.id),
        type: 'plan',
        details: planShareDetails(plan),
        ...(plan.recurringPlanId
          ? { recurringPlanId: plan.recurringPlanId }
          : { planId: plan.id }),
      },
      plan.buddies ?? []
    )
  }

  const contacts = new Map(input.contacts.map((c) => [c.id, c]))
  for (const visit of input.visits) {
    const followUp = visit.followUp
    if (
      !followUp ||
      followUp.dismissed ||
      (!followUp.buddies?.length &&
        !input.unsentShares?.[followUpShareKey(visit.id)])
    )
      continue
    addInvitation(
      {
        key: followUpShareKey(visit.id),
        type: 'followUp',
        details: followUpShareDetails(followUp, contacts.get(visit.contact.id)),
        visitId: visit.id,
      },
      followUp.buddies ?? []
    )
  }

  return {
    needsAnswer: needsAnswer.sort(byWhen),
    together: together.sort(byWhen),
  }
}
