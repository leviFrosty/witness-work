import type { RichText } from '@/types/richText'

export type Notification = {
  date: Date
  id: string
}

export type VisitTombstone = {
  id: string
  deletedAt: number

  importUndone?: true
}

export type VisitCoVisitor = {
  memberId: string
  inboxId?: string
  name: string
  color?: string
}

export type NoteVisibility = 'private' | 'shared'

export type PrivateContactNote = {
  id: string
  contactId: string
  visitId?: string
  note: string
  noteDoc: RichText
  createdAt: number
  updatedAt: number
}

export type ContactNoteItem = {
  id: string
  contactId: string
  visitId?: string
  visibility: NoteVisibility
  authorMemberId?: string
  authorInboxId?: string
  authorName: string
  authorColor?: string
  isMine: boolean
  canModerate: boolean
  canShare?: boolean
  note: string
  noteDoc: RichText
  createdAt: number
  updatedAt: number
  editedByName?: string
  accessNames: string[]
}

export type VisitNoteEntry = {
  id: string
  visitId: string
  authorMemberId: string
  authorInboxId?: string
  authorName: string
  authorColor?: string
  note: string
  noteDoc: RichText
  createdAt: number
  updatedAt: number
  editedByName?: string
}

export type FollowUpProposalStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'superseded'

export type FollowUpProposal = {
  id: string
  fromInboxId: string
  fromMemberId?: string
  fromName: string
  proposedDate: Date
  proposedTopic?: string
  note?: string
  createdAt: number
  status: FollowUpProposalStatus
}

export type Visit = {
  id: string

  updatedAt?: number
  contact: {
    id: string
  }
  date: Date

  receivedAt?: number
  note?: string

  noteDoc?: RichText

  followUp?: {
    date: Date
    notifyMe: boolean
    topic?: string

    notifications?: Notification[]

    reminderOffsetMinutes?: number

    dismissed?: boolean

    buddies?: string[]

    autoReschedule?: boolean

    autoRescheduledFrom?: Date

    autoRescheduledAt?: number

    autoRescheduleCount?: number

    autoRescheduleSkippedAt?: number

    leadMemberId?: string

    leadName?: string

    proposals?: FollowUpProposal[]
  }
  isBibleStudy: boolean
  notAtHome?: boolean

  customFields?: Record<string, string>

  authorMemberId?: string
  authorInboxId?: string
  authorName?: string
  authorColor?: string
  coVisitors?: VisitCoVisitor[]
  noteEntries?: VisitNoteEntry[]
  editedByName?: string
  ownCredit?: boolean
}
