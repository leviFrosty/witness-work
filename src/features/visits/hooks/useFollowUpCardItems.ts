import useNow from '@/hooks/useNow'
import { followUpCardItems, type FollowUpCardItem } from '@/lib/conversations'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'

export default function useFollowUpCardItems(): FollowUpCardItem[] {
  const conversations = useConversations((s) => s.conversations)
  const contacts = useContacts((s) => s.contacts)
  const { now } = useNow()

  const activeContactsById = new Map(contacts.map((c) => [c.id, c]))

  const sharedFollowUpItems: FollowUpCardItem[] = contacts
    .filter(
      (c) =>
        c.shared?.scope === 'followUp' &&
        c.shared.role !== 'owner' &&
        !c.shared.guestDismissedAt
    )
    .flatMap((c): FollowUpCardItem[] => {
      const contactVisits = conversations.filter((v) => v.contact.id === c.id)
      const anchor =
        (c.shared?.anchorVisitId
          ? contactVisits.find((v) => v.id === c.shared!.anchorVisitId)
          : undefined) ??
        contactVisits.find((v) => Boolean(v.followUp)) ??
        contactVisits[0]
      if (!anchor) return []
      const visitWithFollowUp = anchor.followUp
        ? anchor
        : {
            ...anchor,
            followUp: {
              date: anchor.date,
              notifyMe: false,
            },
          }
      const owner = c.shared?.members.find((m) => m.role === 'owner')
      return [
        {
          visit: visitWithFollowUp,
          sharedFollowUp: {
            ownerName: owner?.name ?? c.shared?.completedByName ?? 'Buddy',
            ...(owner?.color ? { ownerColor: owner.color } : {}),
            ...(owner?.inboxId ? { ownerInboxId: owner.inboxId } : {}),
            completionState: c.shared?.completionState ?? 'open',
            ...(c.shared?.completedByName
              ? { completedByName: c.shared.completedByName }
              : {}),
            ...(c.shared?.completedNotAtHome !== undefined
              ? { completedNotAtHome: c.shared.completedNotAtHome }
              : {}),
          },
        },
      ]
    })
    .sort((a, b) => {
      const aDone = a.sharedFollowUp?.completionState !== 'open' ? 1 : 0
      const bDone = b.sharedFollowUp?.completionState !== 'open' ? 1 : 0
      if (aDone !== bDone) return aDone - bDone
      const aTime = new Date(a.visit.followUp?.date ?? a.visit.date).getTime()
      const bTime = new Date(b.visit.followUp?.date ?? b.visit.date).getTime()
      return aTime - bTime
    })

  const sharedContactIds = new Set(
    sharedFollowUpItems.map((item) => item.visit.contact.id)
  )

  const regularItems = followUpCardItems({
    currentTime: new Date(now),
    conversations,
  }).filter(
    (item) =>
      activeContactsById.has(item.visit.contact.id) &&
      !sharedContactIds.has(item.visit.contact.id)
  )

  return [...sharedFollowUpItems, ...regularItems]
}
