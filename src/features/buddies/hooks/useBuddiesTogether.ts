import useNow from '@/hooks/useNow'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useInvitedPlans from '@/features/buddies/hooks/useInvitedPlans'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { shareRepliesForKey } from '@/features/buddies/lib/state'
import { buildTogetherWithBuddies } from '@/features/buddies/lib/together'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function useBuddiesTogether() {
  const { now } = useNow()
  const unsentShares = useBuddies((state) => state.unsentShares)
  const registeredInboxId = useBuddies((state) => state.registeredInboxId)
  const buddies = useBuddies((state) => state.buddies)
  const incomingShares = useBuddies((state) => state.incomingShares)
  const outgoingShares = useBuddies((state) => state.outgoingShares)
  const shareReplies = useBuddies((state) => state.shareReplies)
  const dayPlans = useInvitedPlans()
  const visits = useConversations((state) => state.conversations)
  const contacts = useContacts((state) => state.contacts)

  return buildTogetherWithBuddies({
    buddies: buddies.filter((buddy) => buddy.status === 'active'),
    incomingShares,
    unsentShares,
    dayPlans,
    visits,
    contacts,

    replyFor: (inboxId, key) =>
      shareRepliesForKey(
        { registeredInboxId, outgoingShares, shareReplies },
        key,
        buddiesEngine.shareIdForKey
      )?.[inboxId],
    today: new Date(now),
  })
}
