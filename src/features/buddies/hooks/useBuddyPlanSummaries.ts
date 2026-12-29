import useNow from '@/hooks/useNow'
import useServiceReport from '@/stores/serviceReport'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { buildBuddyPlanSummaries } from '@/features/buddies/lib/buddyList'
import { planShareKey } from '@/features/buddies/lib/shares'
import type { Buddy } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function useBuddyPlanSummaries(buddies: readonly Buddy[]) {
  const { now } = useNow()
  const cards = useBuddies((state) => state.cards)
  const incomingShares = useBuddies((state) => state.incomingShares)
  const outgoingShares = useBuddies((state) => state.outgoingShares)
  const shareReplies = useBuddies((state) => state.shareReplies)
  const started = useBuddies((state) => state.registeredInboxId !== null)
  const dayPlans = useServiceReport((state) => state.dayPlans)

  return buildBuddyPlanSummaries({
    buddies,
    cards,
    incomingShares,
    dayPlans,
    now,
    repliesFor: (planId) => {
      if (!started) return undefined
      const key = planShareKey(planId)
      const share = outgoingShares[key]
      if (share && share.expiresAt <= now) return undefined
      return shareReplies[share?.shareId ?? buddiesEngine.shareIdForKey(key)]
    },
  })
}
