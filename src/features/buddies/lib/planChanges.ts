import type { DayPlan } from '@/types/timeEntry'
import type { ShareDetails } from './schemas'
import type { IncomingShare } from './state'

export type PersonalPlanSettings = Pick<
  DayPlan,
  'categoryId' | 'notifyMe' | 'reminderOffsetMinutes'
> & { minutes?: number }

export function personalSettings(
  share: IncomingShare,
  plans: DayPlan[]
): PersonalPlanSettings | undefined {
  const linked = plans.find(
    ({ buddyShare }) =>
      buddyShare?.from === share.from && buddyShare.shareId === share.shareId
  )
  if (!linked) return share.personal
  const { categoryId, notifyMe, reminderOffsetMinutes } = linked
  return {
    categoryId,
    notifyMe,
    reminderOffsetMinutes,
    ...(linked.buddyShare?.ownMinutes ? { minutes: linked.minutes } : {}),
  }
}

export type PlanChange = {
  before: Pick<ShareDetails, 'd' | 's' | 'm' | 'title' | 'location'>
  noteChanged: boolean
  reconfirm: boolean
}

export function planChange(
  previous: IncomingShare,
  next: ShareDetails,
  reset: boolean
): PlanChange {
  const { d, s, m, title, location, note, noteDoc } = previous.details
  const pending = previous.planChange?.reconfirm
    ? previous.planChange
    : undefined
  return {
    before: pending?.before ?? { d, s, m, title, location },
    noteChanged:
      !!pending?.noteChanged || note !== next.note || noteDoc !== next.noteDoc,
    reconfirm: !!pending || (reset && previous.status === 'going'),
  }
}
