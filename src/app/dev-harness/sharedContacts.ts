import useContacts from '@/stores/contactsStore'
import { useSharedContactsStore } from '@/stores/sharedContactsStore'
import type { ContactAccessSettings, ContactShareScope } from '@/types/contact'
import type { RichText } from '@/types/richText'
import type { NoteVisibility } from '@/types/visit'
import { sharedContactsEngine } from '@/app/sharedContacts/sharedContactsService'

let last: unknown = null

function tracked<T>(work: () => Promise<T>): Promise<T> {
  last = { pending: true }
  const run = work()
  run.then(
    (value) => {
      last = value ?? { done: true }
    },
    (error: unknown) => {
      const code = (error as { code?: unknown } | null)?.code
      last = { error: typeof code === 'string' ? code : String(error) }
    }
  )
  return run
}

export const sharedContactsHarness = {
  state: () => {
    const store = useSharedContactsStore.getState()
    const sharedContacts = useContacts
      .getState()
      .contacts.filter((c) => Boolean(c.shared))
      .map((c) => ({
        id: c.id,
        name: c.name,
        spaceId: c.shared!.spaceId,
        role: c.shared!.role,
        scope: c.shared!.scope ?? 'contact',
        completionState: c.shared!.completionState ?? 'open',
        completedByName: c.shared!.completedByName ?? null,
        guestDismissedAt: c.shared!.guestDismissedAt ?? null,
        childFollowUpSpaceId: c.shared!.childFollowUpSpaceId ?? null,
        accessDefaults: c.shared!.accessDefaults ?? null,
        accessOverrides: c.shared!.accessOverrides ?? null,
        myEffectiveAccess: c.shared!.myEffectiveAccess ?? null,
        ownerMemberId: c.shared!.ownerMemberId,
        myMemberId: c.shared!.myMemberId,
        members: c.shared!.members.map((m) => ({
          memberId: m.memberId,
          inboxId: m.inboxId ?? null,
          name: m.name,
          role: m.role,
          formerOwner: m.formerOwner ?? false,
        })),
        pendingInvites: c.shared!.pendingInvites.length,
        pendingTransfer: c.shared!.pendingTransfer ?? null,
        needsTransferDisposition: c.shared!.needsTransferDisposition ?? false,
        lastSyncedAt: c.shared!.lastSyncedAt ?? null,
      }))

    return {
      running: store.running,
      contacts: sharedContacts,
      followUpChildSpaces: store.followUpChildSpaces,
      privateNotes: store.privateNotes,
      contactAccessDefaults: store.contactAccessDefaults,
      buddyContactAccessOverrides: store.buddyContactAccessOverrides,
      incomingInvites: Object.values(store.incomingInvites),
      incomingTransfers: Object.values(store.incomingTransfers),
      incomingFollowUpProposals: Object.values(store.incomingFollowUpProposals),
      activityNotifications: store.activityNotifications,
      spaceSync: store.spaceSync,
    }
  },

  syncAll: () => tracked(() => sharedContactsEngine.syncAll()),

  syncSpace: (spaceId: string) =>
    tracked(() => sharedContactsEngine.syncSpace(spaceId)),

  shareContact: (
    contactId: string,
    buddyInboxIds: string[],
    options?: { scope?: ContactShareScope; visitId?: string }
  ) =>
    tracked(() =>
      sharedContactsEngine.shareContact(contactId, buddyInboxIds, options)
    ),

  joinContactInvite: (inviteKey: string) =>
    tracked(() => sharedContactsEngine.joinContactInvite(inviteKey)),

  offerTransfer: (contactId: string, targetInboxId: string) =>
    tracked(() => sharedContactsEngine.offerTransfer(contactId, targetInboxId)),

  acceptTransfer: (transferKey: string) =>
    tracked(() => sharedContactsEngine.acceptTransfer(transferKey)),

  resolveTransferDisposition: (
    contactId: string,
    choice: 'guest' | 'archive' | 'delete'
  ) =>
    tracked(() =>
      sharedContactsEngine.resolveTransferDisposition(contactId, choice)
    ),

  stopSharingWith: (
    contactId: string,
    target: {
      memberId?: string
      inviteId?: string
      inboxId?: string
      scope?: ContactShareScope
    }
  ) => tracked(() => sharedContactsEngine.stopSharingWith(contactId, target)),

  leaveSharedContact: (contactId: string) =>
    tracked(() => sharedContactsEngine.leaveSharedContact(contactId)),

  dismissSharedFollowUp: (contactId: string) =>
    tracked(() => sharedContactsEngine.dismissSharedFollowUp(contactId)),

  completeSharedFollowUp: (
    contactId: string,
    options?: { notAtHome?: boolean; note?: string; noteDoc?: RichText }
  ) =>
    tracked(() =>
      sharedContactsEngine.completeSharedFollowUp(contactId, options)
    ),

  addSharedVisitNote: (input: {
    contactId: string
    visitId: string
    note: string
    noteDoc: RichText
  }) => tracked(() => sharedContactsEngine.addSharedVisitNote(input)),

  editSharedVisitNote: (input: {
    contactId: string
    visitId: string
    entryId: string
    note: string
    noteDoc: RichText
  }) => tracked(() => sharedContactsEngine.editSharedVisitNote(input)),

  deleteSharedVisitNote: (input: {
    contactId: string
    visitId: string
    entryId: string
  }) => tracked(() => sharedContactsEngine.deleteSharedVisitNote(input)),

  addPrivateNote: (input: {
    contactId: string
    visitId?: string
    note: string
    noteDoc: RichText
  }) => sharedContactsEngine.addPrivateNote(input),

  editPrivateNote: (input: {
    contactId: string
    entryId: string
    note: string
    noteDoc: RichText
  }) => sharedContactsEngine.editPrivateNote(input),

  deletePrivateNote: (input: { contactId: string; entryId: string }) =>
    sharedContactsEngine.deletePrivateNote(input),

  setNoteVisibility: (input: {
    contactId: string
    visitId?: string
    entryId: string
    visibility: NoteVisibility
  }) => tracked(() => sharedContactsEngine.setNoteVisibility(input)),

  updateContactAccess: (input: {
    contactId: string
    memberId?: string | null
    patch: Partial<ContactAccessSettings>
    resetKeys?: (keyof ContactAccessSettings)[]
  }) => tracked(() => sharedContactsEngine.updateContactAccess(input)),

  proposeFollowUpChanges: (input: {
    fromInboxId: string
    shareId: string
    contactId?: string
    visitId?: string
    proposedDate: Date | string
    proposedTopic?: string
    note?: string
  }) =>
    tracked(() =>
      sharedContactsEngine.proposeFollowUpChanges({
        ...input,
        proposedDate:
          input.proposedDate instanceof Date
            ? input.proposedDate
            : new Date(input.proposedDate),
      })
    ),

  answerFollowUpProposal: (input: {
    contactId: string
    visitId: string
    proposalId: string
    decision: 'accepted' | 'declined'
  }) => tracked(() => sharedContactsEngine.answerFollowUpProposal(input)),

  last: () => last,
}
