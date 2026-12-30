import useNow from '@/hooks/useNow'
import useInvitedPlans from '@/features/buddies/hooks/useInvitedPlans'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { buildBuddyPlanSummaries } from '@/features/buddies/lib/buddyList'
import { planShareKey } from '@/features/buddies/lib/shares'
import { shareRepliesForKey, type Buddy } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function useBuddyPlanSummaries(buddies: readonly Buddy[]) {
  const { now } = useNow()
  const cards = useBuddies((state) => state.cards)
  const incomingShares = useBuddies((state) => state.incomingShares)
  const outgoingShares = useBuddies((state) => state.outgoingShares)
  const unsentShares = useBuddies((state) => state.unsentShares)
  const shareReplies = useBuddies((state) => state.shareReplies)
  const registeredInboxId = useBuddies((state) => state.registeredInboxId)
  const dayPlans = useInvitedPlans()

  return buildBuddyPlanSummaries({
    buddies,
    cards,
    incomingShares,
    dayPlans,
    unsentShares,
    now,
    repliesFor: (planId) => {
      const key = planShareKey(planId)
      const share = outgoingShares[key]
      if (share && share.expiresAt <= now) return undefined
      return shareRepliesForKey(
        { registeredInboxId, outgoingShares, shareReplies },
        key,
        buddiesEngine.shareIdForKey
      )
    },
  })
}
