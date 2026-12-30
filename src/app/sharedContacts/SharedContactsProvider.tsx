import { attendanceStatus, formerInvitees } from '@/lib/buddyAttendance'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { followUpShareKey } from '@/features/buddies/lib/shares'
import { useMemo, type ReactNode } from 'react'
import {
  SharedContactsContext,
  type SharedContactsActions,
  type SharedContactsBuddy,
  type SharedContactsContextValue,
} from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import { useProfile } from '@/stores/profile'
import useBuddiesCardName from '@/features/buddies/hooks/useBuddiesCardName'
import useInviteAction from '@/features/buddies/hooks/useInviteAction'
import { buddyColor } from '@/features/buddies/lib/buddyColors'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddiesSession } from '@/features/buddies/stores/buddiesSession'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { sharedContactsEngine } from '@/app/sharedContacts/sharedContactsService'

const actions: SharedContactsActions = {
  shareContact: (contactId, buddyInboxIds, options) =>
    sharedContactsEngine.shareContact(contactId, buddyInboxIds, options),
  joinContactInvite: (inviteKey) =>
    sharedContactsEngine.joinContactInvite(inviteKey),
  declineContactInvite: (inviteKey) =>
    sharedContactsEngine.declineContactInvite(inviteKey),
  syncSpace: (spaceId) => sharedContactsEngine.syncSpace(spaceId),
  syncAll: () => sharedContactsEngine.syncAll(),
  offerTransfer: (contactId, targetInboxId) =>
    sharedContactsEngine.offerTransfer(contactId, targetInboxId),
  cancelTransfer: (contactId) => sharedContactsEngine.cancelTransfer(contactId),
  acceptTransfer: (transferKey) =>
    sharedContactsEngine.acceptTransfer(transferKey),
  declineTransfer: (transferKey) =>
    sharedContactsEngine.declineTransfer(transferKey),
  resolveTransferDisposition: (contactId, choice) =>
    sharedContactsEngine.resolveTransferDisposition(contactId, choice),
  stopSharingWith: (contactId, target) =>
    sharedContactsEngine.stopSharingWith(contactId, target),
  endContactSharing: (contactId) =>
    sharedContactsEngine.endContactSharing(contactId),
  leaveSharedContact: (contactId) =>
    sharedContactsEngine.leaveSharedContact(contactId),
  dismissSharedFollowUp: (contactId) =>
    sharedContactsEngine.dismissSharedFollowUp(contactId),
  completeSharedFollowUp: (contactId, options) =>
    sharedContactsEngine.completeSharedFollowUp(contactId, options),
  addSharedVisitNote: (input) => sharedContactsEngine.addSharedVisitNote(input),
  editSharedVisitNote: (input) =>
    sharedContactsEngine.editSharedVisitNote(input),
  deleteSharedVisitNote: (input) =>
    sharedContactsEngine.deleteSharedVisitNote(input),
  addPrivateNote: (input) => sharedContactsEngine.addPrivateNote(input),
  editPrivateNote: (input) => sharedContactsEngine.editPrivateNote(input),
  deletePrivateNote: (input) => sharedContactsEngine.deletePrivateNote(input),
  setNoteVisibility: (input) => sharedContactsEngine.setNoteVisibility(input),
  updateContactAccess: (input) =>
    sharedContactsEngine.updateContactAccess(input),
  updateContactAlerts: (contactId, patch) =>
    sharedContactsEngine.updateContactAlerts(contactId, patch),
  proposeFollowUpChanges: (input) =>
    sharedContactsEngine.proposeFollowUpChanges(input),
  answerFollowUpProposal: (input) =>
    sharedContactsEngine.answerFollowUpProposal(input),
  cancelAcceptedFollowUp: (input) =>
    sharedContactsEngine.cancelAcceptedFollowUp(input),
  joinRecentVisit: (contactId, visitId) =>
    sharedContactsEngine.joinRecentVisit(contactId, visitId),
}

export default function SharedContactsProvider({
  children,
}: {
  children: ReactNode
}) {
  const theme = useTheme()
  const rawBuddies = useBuddies((state) => state.buddies)
  const shareReplies = useBuddies((state) => state.shareReplies)
  const unsentShares = useBuddies((state) => state.unsentShares)
  const myInboxId = useBuddies((state) => state.registeredInboxId)
  const buddiesOnboarded = useBuddies((state) => state.onboardingComplete)
  const buddiesRunning = useBuddiesSession((state) => state.running)
  const ownCardName = useBuddiesCardName()
  const profileName = useProfile((state) => state.name)
  const { invite: inviteBuddyLink } = useInviteAction()

  const buddies = useMemo<SharedContactsBuddy[]>(
    () =>
      rawBuddies
        .filter((buddy) => buddiesRunning && buddy.status === 'active')
        .map((buddy) => ({
          inboxId: buddy.inboxId,
          name: buddyDisplayName(buddy),
          color: buddyColor(theme, buddy),
          status: buddy.status,
          ...(buddy.avatar?.t === 'image'
            ? { avatar: `data:image/jpeg;base64,${buddy.avatar.v}` }
            : {}),
          ...(buddy.avatar?.t === 'emoji' ? { emoji: buddy.avatar.v } : {}),
        })),
    [buddiesRunning, rawBuddies, theme]
  )

  const myName = ownCardName || profileName.trim()

  const value = useMemo<SharedContactsContextValue>(
    () => ({
      buddies,
      buddiesRunning,
      buddiesOnboarded,
      myInboxId,
      myName,
      inviteBuddyLink,
      followUpAttendance: (visitId) => {
        const key = followUpShareKey(visitId)
        const replies = myInboxId
          ? shareReplies[buddiesEngine.shareIdForKey(key)]
          : undefined
        return {
          statusFor: (inboxId) =>
            attendanceStatus(replies?.[inboxId], unsentShares[key]?.[inboxId]),
          former: formerInvitees(unsentShares[key], buddies),
        }
      },
      ...actions,
    }),
    [
      shareReplies,
      unsentShares,
      buddies,
      buddiesRunning,
      buddiesOnboarded,
      myInboxId,
      myName,
      inviteBuddyLink,
    ]
  )

  return (
    <SharedContactsContext.Provider value={value}>
      {children}
    </SharedContactsContext.Provider>
  )
}
