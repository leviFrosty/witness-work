import { useNavigation } from '@react-navigation/native'
import useNow from '@/hooks/useNow'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import {
  useSharedContactsStore,
  type IncomingContactInvite,
  type SharedContactActivityNotif,
} from '@/stores/sharedContactsStore'
import type { NotificationItem } from '@/types/notifications'
import type { RootStackNavigation } from '@/types/rootStack'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import SharedContactNotificationRow, {
  type ContactInviteAnswer,
} from '@/app/sharedContacts/SharedContactNotificationRow'

function contactInviteAnswer(
  invite: IncomingContactInvite,
  { alreadyLocal, now }: { alreadyLocal: boolean; now: number }
): ContactInviteAnswer | null {
  if (invite.dismissed || invite.status === 'cancelled') return null
  if (alreadyLocal || invite.status === 'joined') return 'joined'
  if (invite.status === 'declined') return 'declined'
  return invite.expiresAt > now ? 'open' : null
}

function summarizeContactPreview(input: {
  contactName: string
  visitCount: number
  hasUpcomingFollowUp: boolean
}): string {
  const parts: string[] = []
  if (input.contactName) parts.push(input.contactName)
  if (input.visitCount > 0) {
    parts.push(
      i18n.t('sharedContacts.notifVisitsCount', { count: input.visitCount })
    )
  }
  if (input.hasUpcomingFollowUp) {
    parts.push(i18n.t('sharedContacts.notifFollowUpCount'))
  }
  return parts.join(' · ')
}

function activityHeadline(
  notif: SharedContactActivityNotif,
  fromName: string
): string {
  switch (notif.kind) {
    case 'contact.joined':
      return i18n.t('sharedContacts.notifContactJoined', { name: fromName })
    case 'transfer.accepted':
      return i18n.t('sharedContacts.notifContactTransferAccepted', {
        name: fromName,
        contact: notif.contactName,
      })
    case 'transfer.declined':
      return i18n.t('sharedContacts.notifContactTransferDeclined', {
        name: fromName,
        contact: notif.contactName,
      })
    case 'transfer.completed_disposition':
      return i18n.t('sharedContacts.dispositionBannerTitle', {
        owner: fromName,
        name: notif.contactName,
      })
    case 'followup.proposed':
      return i18n.t('followUpProposals.notifProposed', { name: fromName })
    case 'followup.accepted':
      return i18n.t('followUpProposals.notifAccepted', { name: fromName })
    case 'followup.declined':
      return i18n.t('followUpProposals.notifDeclined', { name: fromName })
    case 'followup.canceled':
      return i18n.t('followUpProposals.notifCanceled', { name: fromName })
  }
}

export default function useSharedContactNotifications(): NotificationItem[] {
  const navigation = useNavigation<RootStackNavigation>()
  const enabled = useLab('sharedContacts')
  const buddiesEnabled = useBuddiesEnabled()
  const started = useBuddies((state) => state.registeredInboxId !== null)
  const buddies = useBuddies((state) => state.buddies)
  const contacts = useContacts((state) => state.contacts)
  const conversations = useConversations((state) => state.conversations)
  const incomingInvites = useSharedContactsStore(
    (state) => state.incomingInvites
  )
  const incomingTransfers = useSharedContactsStore(
    (state) => state.incomingTransfers
  )
  const activityNotifications = useSharedContactsStore(
    (state) => state.activityNotifications
  )
  const { now } = useNow()

  if (!enabled || !buddiesEnabled || !started) return []

  const buddyNameFor = (inboxId: string, fallback: string) => {
    const buddy = buddies.find((b) => b.inboxId === inboxId)
    return buddy ? buddyDisplayName(buddy) : fallback
  }

  const contactBySpaceId = (spaceId: string | undefined) =>
    spaceId ? contacts.find((c) => c.shared?.spaceId === spaceId) : undefined

  const contactByIdOrSpace = (
    contactId: string | undefined,
    spaceId: string | undefined
  ) =>
    (contactId ? contacts.find((c) => c.id === contactId) : undefined) ??
    contactBySpaceId(spaceId)

  const items: NotificationItem[] = []

  for (const invite of Object.values(incomingInvites)) {
    const localContact = contactBySpaceId(invite.spaceId)
    const answer = contactInviteAnswer(invite, {
      alreadyLocal: localContact !== undefined,
      now,
    })
    if (!answer) continue

    const name = buddyNameFor(invite.fromInboxId, invite.fromName)
    const awaitsAnswer = answer === 'open'
    const isFollowUpInvite = invite.scope === 'followUp'
    const title = isFollowUpInvite
      ? i18n.t('sharedContacts.notifFollowUpInvite', { name })
      : i18n.t('sharedContacts.notifContactInvite', { name })
    const subtitle = isFollowUpInvite
      ? [invite.contactName, invite.topic].filter(Boolean).join(' · ')
      : summarizeContactPreview({
          contactName: invite.contactName,
          visitCount: invite.visitCount,
          hasUpcomingFollowUp: invite.hasUpcomingFollowUp,
        })

    items.push({
      id: `shared-contact-invite:${invite.key}`,
      kind: 'buddies',
      at: invite.receivedAt,
      title,
      sticky: awaitsAnswer,
      onView: () =>
        useSharedContactsStore.getState().markInviteRead(invite.key),
      onDismiss: () =>
        useSharedContactsStore.getState().dismissInvite(invite.key),
      render: ({ unread, dismiss, closeThen }) => (
        <SharedContactNotificationRow
          fromInboxId={invite.fromInboxId}
          fromName={name}
          title={title}
          subtitle={subtitle}
          at={invite.receivedAt}
          unread={unread || !invite.read}
          inviteKey={invite.key}
          inviteAnswer={answer}
          onDismiss={awaitsAnswer ? undefined : dismiss}
          onPress={
            localContact
              ? () =>
                  closeThen(() =>
                    navigation.navigate('Contact Details', {
                      id: localContact.id,
                    })
                  )
              : undefined
          }
          onJoined={(contactId) =>
            closeThen(() =>
              navigation.navigate('Contact Details', { id: contactId })
            )
          }
        />
      ),
    })
  }

  for (const transfer of Object.values(incomingTransfers)) {
    if (
      transfer.dismissed ||
      transfer.status !== 'pending' ||
      transfer.expiresAt <= now
    ) {
      continue
    }

    const name = buddyNameFor(transfer.fromInboxId, transfer.fromName)
    const title = i18n.t('sharedContacts.notifContactTransfer', { name })
    const subtitle = summarizeContactPreview({
      contactName: transfer.contactName,
      visitCount: transfer.visitCount,
      hasUpcomingFollowUp: transfer.hasUpcomingFollowUp,
    })
    const openOffer = () =>
      navigation.navigate('ContactTransferOffer', {
        spaceId: transfer.spaceId,
        fromInboxId: transfer.fromInboxId,
      })

    items.push({
      id: `shared-contact-transfer:${transfer.key}`,
      kind: 'buddies',
      at: transfer.receivedAt,
      title,
      sticky: true,
      onView: () =>
        useSharedContactsStore.getState().markTransferRead(transfer.key),
      onDismiss: () =>
        useSharedContactsStore.getState().dismissTransfer(transfer.key),
      render: ({ unread, closeThen }) => (
        <SharedContactNotificationRow
          fromInboxId={transfer.fromInboxId}
          fromName={name}
          title={title}
          subtitle={subtitle}
          at={transfer.receivedAt}
          unread={unread || !transfer.read}
          primaryActionLabel={i18n.t('sharedContacts.notifReview')}
          onPrimaryAction={() => closeThen(openOffer)}
          onPress={() => closeThen(openOffer)}
        />
      ),
    })
  }

  for (const notif of activityNotifications) {
    const name = buddyNameFor(notif.fromInboxId, notif.fromName)
    const contact = contactByIdOrSpace(notif.contactId, notif.spaceId)
    const localVisit = notif.visitId
      ? conversations.find((v) => v.id === notif.visitId)
      : undefined
    const title = activityHeadline(notif, name)

    if (notif.kind === 'transfer.completed_disposition') {
      const targetContactId = contact?.id ?? notif.contactId
      const openDisposition = targetContactId
        ? () =>
            navigation.navigate('PostTransferDisposition', {
              contactId: targetContactId,
            })
        : undefined
      items.push({
        id: `shared-contact-activity:${notif.id}`,
        kind: 'buddies',
        at: notif.at,
        title,
        sticky: true,
        onView: () =>
          useSharedContactsStore.getState().markNotificationRead(notif.id),
        onDismiss: () =>
          useSharedContactsStore.getState().dismissNotification(notif.id),
        render: ({ unread, closeThen }) => (
          <SharedContactNotificationRow
            fromInboxId={notif.fromInboxId}
            fromName={name}
            title={title}
            subtitle={i18n.t('sharedContacts.dispositionBannerSub')}
            at={notif.at}
            unread={unread || !notif.read}
            primaryActionLabel={
              openDisposition
                ? i18n.t('sharedContacts.dispositionChooseAction')
                : undefined
            }
            onPrimaryAction={
              openDisposition ? () => closeThen(openDisposition) : undefined
            }
            onPress={
              openDisposition ? () => closeThen(openDisposition) : undefined
            }
          />
        ),
      })
      continue
    }

    const subtitle =
      notif.kind === 'followup.canceled' && notif.reason
        ? notif.contactName
          ? `${notif.contactName} · ${notif.reason}`
          : notif.reason
        : notif.contactName || undefined

    const openTarget = (): (() => void) | undefined => {
      const isFollowUp =
        notif.kind === 'followup.proposed' ||
        notif.kind === 'followup.accepted' ||
        notif.kind === 'followup.declined' ||
        notif.kind === 'followup.canceled'

      if (isFollowUp) {
        if (localVisit) {
          return () =>
            navigation.navigate('Visit Details', { visitId: localVisit.id })
        }
        if (contact) {
          return () =>
            navigation.navigate('Contact Details', {
              id: contact.id,
              ...(notif.visitId ? { highlightedVisitId: notif.visitId } : {}),
            })
        }
        if (notif.shareId && notif.fromInboxId) {
          const shareId = notif.shareId
          const from = notif.fromInboxId
          return () =>
            navigation.navigate('Follow-Up Invitation', { from, shareId })
        }
        return undefined
      }

      if (contact) {
        return () => navigation.navigate('Contact Details', { id: contact.id })
      }
      return undefined
    }

    const onOpen = openTarget()

    items.push({
      id: `shared-contact-activity:${notif.id}`,
      kind: 'buddies',
      at: notif.at,
      title,
      onView: () =>
        useSharedContactsStore.getState().markNotificationRead(notif.id),
      onDismiss: () =>
        useSharedContactsStore.getState().dismissNotification(notif.id),
      render: ({ unread, dismiss, closeThen }) => (
        <SharedContactNotificationRow
          fromInboxId={notif.fromInboxId}
          fromName={name}
          title={title}
          subtitle={subtitle}
          at={notif.at}
          unread={unread || !notif.read}
          onDismiss={dismiss}
          onPress={onOpen ? () => closeThen(onOpen) : undefined}
        />
      ),
    })
  }

  return items
}
