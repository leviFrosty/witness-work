import { ProfileAvatar } from '@/types/avatar'

export type Address = {
  line1?: string
  line2?: string
  city?: string
  state?: string
  zip?: string
  country?: string
}

export type Coordinate = {
  latitude: number
  longitude: number
}

export type SharedContactRole = 'owner' | 'guest'

export type ContactShareScope = 'contact' | 'followUp'

export type ContactFollowUpChangesAccess = 'edit' | 'suggest' | 'view'

export type ContactAccessSettings = {
  history: boolean
  historyNotes: boolean
  logVisits: boolean
  followUps: boolean
  followUpChanges: ContactFollowUpChangesAccess
  contactChannels: boolean
}

export const DEFAULT_CONTACT_ACCESS: ContactAccessSettings = {
  history: true,
  historyNotes: true,
  logVisits: true,
  followUps: true,
  followUpChanges: 'suggest',
  contactChannels: true,
}

export type SharedContactCompletionState = 'open' | 'done' | 'canceled'

export type SharedContactMember = {
  memberId: string
  inboxId?: string
  name: string
  color?: string
  avatar?: string
  joinedAt: number
  role: SharedContactRole
  formerOwner?: boolean
}

export type SharedContactInvite = {
  inviteId: string
  inboxId: string
  name: string
  color?: string
  createdAt: number
  expiresAt: number
  isTransfer?: boolean
}

export type SharedContactTransfer = {
  transferId: string
  fromOwnerId: string
  targetMemberId?: string
  targetInboxId?: string
  targetName?: string
  inviteId?: string
  createdAt: number
  expiresAt: number
}

export type SharedContactMeta = {
  spaceId: string
  ownerMemberId: string
  myMemberId: string
  role: SharedContactRole
  scope?: ContactShareScope
  parentContactId?: string
  anchorVisitId?: string
  childFollowUpSpaceId?: string
  completionState?: SharedContactCompletionState
  completedByName?: string
  completedAt?: number
  completedNotAtHome?: boolean
  guestDismissedAt?: number
  accessDefaults?: ContactAccessSettings
  accessOverrides?: Record<string, Partial<ContactAccessSettings>>
  myEffectiveAccess?: ContactAccessSettings
  members: SharedContactMember[]
  pendingInvites: SharedContactInvite[]
  pendingTransfer?: SharedContactTransfer
  needsTransferDisposition?: boolean
  newOwnerName?: string
  alertsEnabled?: boolean
  alertOnVisits?: boolean
  alertOnFollowUps?: boolean
  lastSyncedAt?: number
}

export type Contact = {
  id: string
  name: string
  phone?: string

  phoneRegionCode?: string
  email?: string
  gender?: 'male' | 'female' | 'unknown'
  address?: Address

  coordinate?: Coordinate

  userDraggedCoordinate?: boolean
  createdAt: Date

  updatedAt?: number

  customFields?: Record<string, string>

  consentGivenAt?: string

  redacted?: boolean

  readdedAt?: number

  detailsRetainUntil?: number

  dismissedUntil?: Date

  dismissedNotificationId?: string

  isFavorite?: boolean

  avatar?: ProfileAvatar

  avatarBackground?: string | null

  heroBackground?: string | null

  avatarMeta?: {
    width: number
    height: number
    fileSize?: number
    capturedAt?: string
    croppedAt?: string
  }

  shared?: SharedContactMeta
}
