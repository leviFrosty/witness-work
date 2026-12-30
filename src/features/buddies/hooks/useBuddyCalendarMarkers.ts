import useInvitedPlans from '@/features/buddies/hooks/useInvitedPlans'
import { usePreferences } from '@/stores/preferences'
import useConversations from '@/stores/conversationStore'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import type { BuddyDayMarker } from '@/features/buddies/lib/calendarMarkers'
import { currentBuddyDayMarkers } from '@/features/buddies/lib/currentBuddyDayMarkers'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function useBuddyCalendarMarkers(): Record<
  string,
  BuddyDayMarker
> {
  const enabled = useBuddiesEnabled()
  const buddies = useBuddies((state) => state.buddies)
  const sharing = useBuddies((state) => state.sharing)
  const cards = useBuddies((state) => state.cards)
  const protectedMode = usePreferences((state) => state.dataProtectionMode)
  const visits = useConversations((state) =>
    protectedMode ? undefined : state.conversations
  )
  const unsentShares = useBuddies((state) => state.unsentShares)
  const outgoingShares = useBuddies((state) => state.outgoingShares)
  const shareReplies = useBuddies((state) => state.shareReplies)
  const incomingShares = useBuddies((state) => state.incomingShares)
  const registeredInboxId = useBuddies((state) => state.registeredInboxId)
  const dayPlans = useInvitedPlans()
  if (!enabled) return {}

  return currentBuddyDayMarkers({
    buddies,
    sharing,
    cards,
    outgoingShares,
    shareReplies,
    incomingShares,
    registeredInboxId,
    dayPlans,
    visits,
    unsentShares,
  })
}
