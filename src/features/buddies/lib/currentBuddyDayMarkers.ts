import moment from 'moment'
import type { DayPlan } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import {
  buildBuddyDayMarkers,
  type BuddyDayMarker,
} from '@/features/buddies/lib/calendarMarkers'
import { followUpShareKey, planShareKey } from '@/features/buddies/lib/shares'
import type { BuddiesState } from '@/features/buddies/lib/state'

export function currentBuddyDayMarkers({
  buddies,
  sharing,
  cards,
  shareReplies,
  unsentShares,
  incomingShares,
  registeredInboxId,
  dayPlans,
  visits,
}: Pick<
  BuddiesState,
  | 'buddies'
  | 'sharing'
  | 'cards'
  | 'shareReplies'
  | 'unsentShares'
  | 'incomingShares'
  | 'registeredInboxId'
> & { dayPlans: DayPlan[]; visits?: Visit[] }): Record<string, BuddyDayMarker> {
  return buildBuddyDayMarkers({
    buddies,
    sharing,
    cards,
    dayPlans,
    visits,
    unsentShares,
    repliesFor: (plan) =>
      registeredInboxId !== null
        ? shareReplies[buddiesEngine.shareIdForKey(planShareKey(plan.id))]
        : undefined,
    followUpRepliesFor: (visit) =>
      registeredInboxId !== null
        ? shareReplies[buddiesEngine.shareIdForKey(followUpShareKey(visit.id))]
        : undefined,
    incomingShares: Object.values(incomingShares),
    now: Date.now(),
    today: moment().format('YYYY-MM-DD'),
  })
}
