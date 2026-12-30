import SharingPill from '@/components/SharingPill'
import type { FollowUpPerson } from '@/lib/followUpPeople'
import i18n from '@/lib/locales'
import useConversations from '@/stores/conversationStore'
import type { Visit } from '@/types/visit'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function FollowUpDetailsBuddies({
  visit,
  now,
  onInvited,
  people,
  hasSharedSpace,
  onManage,
}: {
  visit: Visit
  now: number
  onInvited: () => void
  people: FollowUpPerson[]
  hasSharedSpace: boolean
  onManage?: () => void
}) {
  const enabled = useBuddiesEnabled()
  const buddies = useBuddies((state) => state.buddies)
  const followUp = visit.followUp
  if (!followUp || followUp.dismissed || (!enabled && !hasSharedSpace))
    return null

  const coveredIds = new Set(people.map((p) => p.id))
  const uninvited =
    !onManage && new Date(followUp.date).getTime() > now
      ? buddies.filter(
          (buddy) => buddy.status === 'active' && !coveredIds.has(buddy.inboxId)
        )
      : []
  if (!onManage && !uninvited.length) return null

  const invite = (inboxId: string) => {
    const { conversations, updateConversation } = useConversations.getState()
    const latest = conversations.find((c) => c.id === visit.id)
    if (
      !latest?.followUp ||
      latest.followUp.dismissed ||
      latest.followUp.buddies?.includes(inboxId)
    )
      return
    updateConversation({
      ...latest,
      followUp: {
        ...latest.followUp,
        buddies: [...(latest.followUp.buddies ?? []), inboxId],
      },
    })
    onInvited()
  }

  const pill = {
    testID: 'visit-details-invite-buddy',
    label: i18n.t('sharedContacts.inviteToVisitShort'),
  }
  return onManage ? (
    <SharingPill {...pill} onPress={onManage} />
  ) : (
    <SharingPill
      {...pill}
      accessibilityLabel={i18n.t('buddies_inviteBuddies')}
      actions={uninvited.map((buddy) => ({
        id: buddy.inboxId,
        title: buddyDisplayName(buddy),
        systemImage: 'person.crop.circle',
        onPress: () => invite(buddy.inboxId),
      }))}
    />
  )
}
