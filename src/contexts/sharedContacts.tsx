import type { Attendance } from '@/lib/buddyAttendance'
import { createContext, useContext } from 'react'
import type { ContactAccessSettings, ContactShareScope } from '@/types/contact'
import type { RichText } from '@/types/richText'
import type { NoteVisibility } from '@/types/visit'

export type SharedContactsBuddy = {
  inboxId: string
  name: string
  color: string
  avatar?: string
  emoji?: string
  status?: 'active' | 'awaitingConfirm'
}

export type SharedContactsActions = {
  shareContact: (
    contactId: string,
    buddyInboxIds: string[],
    options?: {
      scope?: ContactShareScope
      visitId?: string
      initialAccess?: Partial<ContactAccessSettings>
    }
  ) => Promise<boolean>
  joinContactInvite: (inviteKey: string) => Promise<string | null>
  declineContactInvite: (inviteKey: string) => Promise<boolean>
  syncSpace: (spaceId: string) => Promise<boolean>
  syncAll: () => Promise<void>
  offerTransfer: (contactId: string, targetInboxId: string) => Promise<boolean>
  cancelTransfer: (contactId: string) => Promise<boolean>
  acceptTransfer: (transferKey: string) => Promise<string | null>
  declineTransfer: (transferKey: string) => Promise<boolean>
  resolveTransferDisposition: (
    contactId: string,
    choice: 'guest' | 'archive' | 'delete'
  ) => Promise<boolean>
  stopSharingWith: (
    contactId: string,
    target: {
      memberId?: string
      inviteId?: string
      inboxId?: string
      scope?: ContactShareScope
      visitId?: string
    }
  ) => Promise<boolean>
  endContactSharing: (contactId: string) => Promise<boolean>
  leaveSharedContact: (contactId: string) => Promise<boolean>
  dismissSharedFollowUp: (contactId: string) => Promise<boolean>
  completeSharedFollowUp: (
    contactId: string,
    options?: { notAtHome?: boolean; note?: string; noteDoc?: RichText }
  ) => Promise<boolean>
  addSharedVisitNote: (input: {
    contactId: string
    visitId: string
    note: string
    noteDoc: RichText
  }) => Promise<boolean>
  editSharedVisitNote: (input: {
    contactId: string
    visitId: string
    entryId: string
    note: string
    noteDoc: RichText
  }) => Promise<boolean>
  deleteSharedVisitNote: (input: {
    contactId: string
    visitId: string
    entryId: string
  }) => Promise<boolean>
  addPrivateNote: (input: {
    contactId: string
    visitId?: string
    note: string
    noteDoc: RichText
  }) => string | null
  editPrivateNote: (input: {
    contactId: string
    entryId: string
    note: string
    noteDoc: RichText
  }) => boolean
  deletePrivateNote: (input: { contactId: string; entryId: string }) => boolean
  setNoteVisibility: (input: {
    contactId: string
    visitId?: string
    entryId: string
    visibility: NoteVisibility
  }) => Promise<boolean>
  updateContactAccess: (input: {
    contactId: string
    memberId?: string | null
    patch: Partial<ContactAccessSettings>
    resetKeys?: (keyof ContactAccessSettings)[]
  }) => Promise<boolean>
  updateContactAlerts: (
    contactId: string,
    patch: {
      alertsEnabled?: boolean
      alertOnVisits?: boolean
      alertOnFollowUps?: boolean
    }
  ) => void
  proposeFollowUpChanges: (input: {
    fromInboxId: string
    shareId: string
    contactId?: string
    visitId?: string
    proposedDate: Date
    proposedTopic?: string
    note?: string
  }) => Promise<boolean>
  answerFollowUpProposal: (input: {
    contactId: string
    visitId: string
    proposalId: string
    decision: 'accepted' | 'declined'
  }) => Promise<boolean>
  cancelAcceptedFollowUp: (input: {
    fromInboxId: string
    shareId: string
    contactId?: string
    visitId?: string
    reason?: string
  }) => Promise<boolean>
  joinRecentVisit: (contactId: string, visitId: string) => Promise<boolean>
}

export type SharedContactsContextValue = SharedContactsActions & {
  followUpAttendance: (visitId: string) => {
    statusFor: (inboxId: string) => Attendance
    former: { inboxId: string; formerName: string }[]
  }
  buddies: SharedContactsBuddy[]
  buddiesRunning: boolean
  buddiesOnboarded: boolean
  myInboxId: string | null
  myName: string
  inviteBuddyLink: () => Promise<void>
}

const noopFalse = async () => false
const noopNull = async () => null
const noopVoid = async () => {}

const defaultValue: SharedContactsContextValue = {
  followUpAttendance: () => ({ statusFor: () => 'invited', former: [] }),
  buddies: [],
  buddiesRunning: false,
  buddiesOnboarded: false,
  myInboxId: null,
  myName: '',
  inviteBuddyLink: noopVoid,
  shareContact: noopFalse,
  joinContactInvite: noopNull,
  declineContactInvite: noopFalse,
  syncSpace: noopFalse,
  syncAll: noopVoid,
  offerTransfer: noopFalse,
  cancelTransfer: noopFalse,
  acceptTransfer: noopNull,
  declineTransfer: noopFalse,
  resolveTransferDisposition: noopFalse,
  stopSharingWith: noopFalse,
  endContactSharing: noopFalse,
  leaveSharedContact: noopFalse,
  dismissSharedFollowUp: noopFalse,
  completeSharedFollowUp: noopFalse,
  addSharedVisitNote: noopFalse,
  editSharedVisitNote: noopFalse,
  deleteSharedVisitNote: noopFalse,
  addPrivateNote: () => null,
  editPrivateNote: () => false,
  deletePrivateNote: () => false,
  setNoteVisibility: noopFalse,
  updateContactAccess: noopFalse,
  updateContactAlerts: () => {},
  proposeFollowUpChanges: noopFalse,
  answerFollowUpProposal: noopFalse,
  cancelAcceptedFollowUp: noopFalse,
  joinRecentVisit: noopFalse,
}

export const SharedContactsContext =
  createContext<SharedContactsContextValue>(defaultValue)

export function useSharedContacts(): SharedContactsContextValue {
  return useContext(SharedContactsContext)
}
