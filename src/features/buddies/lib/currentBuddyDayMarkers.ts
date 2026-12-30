import moment from 'moment'
import type { DayPlan } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import {
  buildBuddyDayMarkers,
  type BuddyDayMarker,
} from '@/features/buddies/lib/calendarMarkers'
import { followUpShareKey, planShareKey } from '@/features/buddies/lib/shares'
import {
  shareRepliesForKey,
  type BuddiesState,
} from '@/features/buddies/lib/state'

export function currentBuddyDayMarkers({
  buddies,
  sharing,
  cards,
  shareReplies,
  outgoingShares = {},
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
> & {
  outgoingShares?: BuddiesState['outgoingShares']
  dayPlans: DayPlan[]
  visits?: Visit[]
}): Record<string, BuddyDayMarker> {
  const replyState = { registeredInboxId, outgoingShares, shareReplies }
  return buildBuddyDayMarkers({
    buddies,
    sharing,
    cards,
    dayPlans,
    visits,
    unsentShares,
    repliesFor: (plan) =>
      shareRepliesForKey(
        replyState,
        planShareKey(plan.id),
        buddiesEngine.shareIdForKey
      ),
    followUpRepliesFor: (visit) =>
      shareRepliesForKey(
        replyState,
        followUpShareKey(visit.id),
        buddiesEngine.shareIdForKey
      ),
    incomingShares: Object.values(incomingShares),
    now: Date.now(),
    today: moment().format('YYYY-MM-DD'),
  })
}
