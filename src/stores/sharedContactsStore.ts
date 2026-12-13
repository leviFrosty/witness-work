import { create } from 'zustand'
import { createJSONStorage } from 'zustand/middleware'
import { keepPersistedState, persist } from '@/stores/persist'
import { MmkvStorage } from '@/stores/mmkv'
import {
  type ContactAccessSettings,
  type ContactShareScope,
  DEFAULT_CONTACT_ACCESS,
  type SharedContactCompletionState,
  type SharedContactInvite,
  type SharedContactMember,
} from '@/types/contact'
import type { PrivateContactNote } from '@/types/visit'
import { withScopedOverride } from '@/lib/scopedSettings'

export type IncomingContactInviteStatus =
  | 'pending'
  | 'joined'
  | 'declined'
  | 'cancelled'

export type IncomingContactInvite = {
  key: string
  fromInboxId: string
  fromName: string
  spaceId: string
  inviteId: string
  joinSecret: string
  epoch: number
  keyB64: string
  contactName: string
  scope?: ContactShareScope
  plannedDateIso?: string
  topic?: string
  visitCount: number
  hasUpcomingFollowUp: boolean
  isBibleStudy: boolean
  people: number
  expiresAt: number
  receivedAt: number
  status: IncomingContactInviteStatus
  read?: boolean
  dismissed?: boolean
}

export type IncomingContactTransferStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'cancelled'

export type IncomingContactTransfer = {
  key: string
  fromInboxId: string
  fromName: string
  spaceId: string
  transferId: string
  inviteId?: string
  joinSecret?: string
  epoch?: number
  keyB64?: string
  contactName: string
  addressSummary?: string
  visitCount: number
  hasUpcomingFollowUp: boolean
  isBibleStudy: boolean
  guestNames: string[]
  expiresAt: number
  receivedAt: number
  status: IncomingContactTransferStatus
  read?: boolean
  dismissed?: boolean
}

export type IncomingFollowUpProposalStatus =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'superseded'

export type IncomingFollowUpProposal = {
  proposalId: string
  fromInboxId: string
  fromName: string
  shareId: string
  spaceId?: string
  visitId?: string
  proposedDateIso: string
  proposedTopic?: string
  note?: string
  createdAt: number
  status: IncomingFollowUpProposalStatus
}

export type SharedContactActivityKind =
  | 'contact.joined'
  | 'transfer.accepted'
  | 'transfer.declined'
  | 'transfer.completed_disposition'
  | 'followup.proposed'
  | 'followup.accepted'
  | 'followup.declined'
  | 'followup.canceled'

export type SharedContactActivityNotif = {
  id: string
  kind: SharedContactActivityKind
  fromInboxId: string
  fromName: string
  contactId?: string
  contactName: string
  spaceId?: string
  shareId?: string
  visitId?: string
  proposalId?: string
  reason?: string
  at: number
  read: boolean
}

export type SharedContactSpaceSyncState = {
  seq: number
  epoch: number
  rekeyNeeded?: boolean
  lastSyncedAt?: number
}

export type FollowUpChildSpaceMeta = {
  spaceId: string
  contactId: string
  visitId: string
  createdAt: number
  completionState?: SharedContactCompletionState
  members?: SharedContactMember[]
  pendingInvites?: SharedContactInvite[]
}

export const contactInviteKey = (fromInboxId: string, inviteId: string) =>
  `${fromInboxId}|${inviteId}`

export const contactTransferKey = (fromInboxId: string, transferId: string) =>
  `${fromInboxId}|${transferId}`

const MAX_ACTIVITY_NOTIFICATIONS = 50

type SharedContactsDataState = {
  incomingInvites: Record<string, IncomingContactInvite>
  incomingTransfers: Record<string, IncomingContactTransfer>
  incomingFollowUpProposals: Record<string, IncomingFollowUpProposal>
  activityNotifications: SharedContactActivityNotif[]
  spaceSync: Record<string, SharedContactSpaceSyncState>
  followUpChildSpaces: Record<string, FollowUpChildSpaceMeta>
  privateNotes: Record<string, PrivateContactNote[]>
  contactAccessDefaults: ContactAccessSettings
  buddyContactAccessOverrides: Record<string, Partial<ContactAccessSettings>>
  running: boolean
}

type SharedContactsStoreActions = {
  upsertInvite: (invite: IncomingContactInvite) => void
  setInviteStatus: (key: string, status: IncomingContactInviteStatus) => void
  markInviteRead: (key: string) => void
  dismissInvite: (key: string) => void
  upsertTransfer: (transfer: IncomingContactTransfer) => void
  setTransferStatus: (
    key: string,
    status: IncomingContactTransferStatus
  ) => void
  markTransferRead: (key: string) => void
  dismissTransfer: (key: string) => void
  upsertProposal: (proposal: IncomingFollowUpProposal) => void
  setProposalStatus: (
    proposalId: string,
    status: IncomingFollowUpProposalStatus
  ) => void
  addNotification: (
    notif: Omit<SharedContactActivityNotif, 'read'> & { read?: boolean }
  ) => void
  markNotificationRead: (id: string) => void
  dismissNotification: (id: string) => void
  updateSpaceSync: (
    spaceId: string,
    patch: Partial<SharedContactSpaceSyncState>
  ) => void
  forgetSpaceSync: (spaceId: string) => void
  upsertFollowUpChildSpace: (meta: FollowUpChildSpaceMeta) => void
  forgetFollowUpChildSpace: (spaceId: string) => void
  upsertPrivateNote: (note: PrivateContactNote) => void
  deletePrivateNoteRecord: (contactId: string, noteId: string) => void
  clearPrivateNotesForContact: (contactId: string) => void
  setContactAccessDefaults: (patch: Partial<ContactAccessSettings>) => void
  setBuddyContactAccessSetting: <K extends keyof ContactAccessSettings>(
    inboxId: string,
    key: K,
    value: ContactAccessSettings[K] | undefined
  ) => void
  setBuddyContactAccessOverrides: (
    inboxId: string,
    overrides: Partial<ContactAccessSettings> | undefined
  ) => void
  setRunning: (running: boolean) => void
  reset: () => void
}

export type SharedContactsState = SharedContactsDataState &
  SharedContactsStoreActions

const initialDataState: SharedContactsDataState = {
  incomingInvites: {},
  incomingTransfers: {},
  incomingFollowUpProposals: {},
  activityNotifications: [],
  spaceSync: {},
  followUpChildSpaces: {},
  privateNotes: {},
  contactAccessDefaults: { ...DEFAULT_CONTACT_ACCESS },
  buddyContactAccessOverrides: {},
  running: false,
}

export const useSharedContactsStore = create<SharedContactsState>()(
  persist(
    (set) => ({
      ...initialDataState,

      upsertInvite: (invite) =>
        set((state) => {
          const existing = state.incomingInvites[invite.key]
          return {
            incomingInvites: {
              ...state.incomingInvites,
              [invite.key]: existing
                ? {
                    ...existing,
                    ...invite,
                    status:
                      existing.status === 'joined' ||
                      existing.status === 'declined'
                        ? existing.status
                        : invite.status,
                    read: existing.read,
                    dismissed: existing.dismissed,
                  }
                : invite,
            },
          }
        }),

      setInviteStatus: (key, status) =>
        set((state) => {
          const existing = state.incomingInvites[key]
          if (!existing) return state
          return {
            incomingInvites: {
              ...state.incomingInvites,
              [key]: {
                ...existing,
                status,
                read: status !== 'pending' ? true : existing.read,
              },
            },
          }
        }),

      markInviteRead: (key) =>
        set((state) => {
          const existing = state.incomingInvites[key]
          if (!existing || existing.read) return state
          return {
            incomingInvites: {
              ...state.incomingInvites,
              [key]: { ...existing, read: true },
            },
          }
        }),

      dismissInvite: (key) =>
        set((state) => {
          const existing = state.incomingInvites[key]
          if (!existing || existing.dismissed) return state
          return {
            incomingInvites: {
              ...state.incomingInvites,
              [key]: { ...existing, dismissed: true, read: true },
            },
          }
        }),

      upsertTransfer: (transfer) =>
        set((state) => {
          const existing = state.incomingTransfers[transfer.key]
          return {
            incomingTransfers: {
              ...state.incomingTransfers,
              [transfer.key]: existing
                ? {
                    ...existing,
                    ...transfer,
                    status:
                      existing.status === 'accepted' ||
                      existing.status === 'declined'
                        ? existing.status
                        : transfer.status,
                    read: existing.read,
                    dismissed: existing.dismissed,
                  }
                : transfer,
            },
          }
        }),

      setTransferStatus: (key, status) =>
        set((state) => {
          const existing = state.incomingTransfers[key]
          if (!existing) return state
          return {
            incomingTransfers: {
              ...state.incomingTransfers,
              [key]: {
                ...existing,
                status,
                read: status !== 'pending' ? true : existing.read,
              },
            },
          }
        }),

      markTransferRead: (key) =>
        set((state) => {
          const existing = state.incomingTransfers[key]
          if (!existing || existing.read) return state
          return {
            incomingTransfers: {
              ...state.incomingTransfers,
              [key]: { ...existing, read: true },
            },
          }
        }),

      dismissTransfer: (key) =>
        set((state) => {
          const existing = state.incomingTransfers[key]
          if (!existing || existing.dismissed) return state
          return {
            incomingTransfers: {
              ...state.incomingTransfers,
              [key]: { ...existing, dismissed: true, read: true },
            },
          }
        }),

      upsertProposal: (proposal) =>
        set((state) => {
          const existing = state.incomingFollowUpProposals[proposal.proposalId]
          return {
            incomingFollowUpProposals: {
              ...state.incomingFollowUpProposals,
              [proposal.proposalId]: existing
                ? {
                    ...existing,
                    ...proposal,
                    status:
                      existing.status !== 'pending'
                        ? existing.status
                        : proposal.status,
                  }
                : proposal,
            },
          }
        }),

      setProposalStatus: (proposalId, status) =>
        set((state) => {
          const existing = state.incomingFollowUpProposals[proposalId]
          if (!existing) return state
          return {
            incomingFollowUpProposals: {
              ...state.incomingFollowUpProposals,
              [proposalId]: { ...existing, status },
            },
          }
        }),

      addNotification: (notif) =>
        set((state) => {
          const next: SharedContactActivityNotif = {
            ...notif,
            read: notif.read ?? false,
          }
          const filtered = state.activityNotifications.filter(
            (n) => n.id !== next.id
          )
          return {
            activityNotifications: [next, ...filtered].slice(
              0,
              MAX_ACTIVITY_NOTIFICATIONS
            ),
          }
        }),

      markNotificationRead: (id) =>
        set((state) => {
          let changed = false
          const activityNotifications = state.activityNotifications.map((n) => {
            if (n.id !== id || n.read) return n
            changed = true
            return { ...n, read: true }
          })
          return changed ? { activityNotifications } : state
        }),

      dismissNotification: (id) =>
        set((state) => ({
          activityNotifications: state.activityNotifications.filter(
            (n) => n.id !== id
          ),
        })),

      updateSpaceSync: (spaceId, patch) =>
        set((state) => {
          const prev = state.spaceSync[spaceId] ?? { seq: 0, epoch: 1 }
          return {
            spaceSync: {
              ...state.spaceSync,
              [spaceId]: { ...prev, ...patch },
            },
          }
        }),

      forgetSpaceSync: (spaceId) =>
        set((state) => {
          if (!(spaceId in state.spaceSync)) return state
          const next = { ...state.spaceSync }
          delete next[spaceId]
          return { spaceSync: next }
        }),

      upsertFollowUpChildSpace: (meta) =>
        set((state) => ({
          followUpChildSpaces: {
            ...state.followUpChildSpaces,
            [meta.spaceId]: meta,
          },
        })),

      forgetFollowUpChildSpace: (spaceId) =>
        set((state) => {
          if (!(spaceId in state.followUpChildSpaces)) return state
          const next = { ...state.followUpChildSpaces }
          delete next[spaceId]
          return { followUpChildSpaces: next }
        }),

      upsertPrivateNote: (note) =>
        set((state) => {
          const existing = state.privateNotes[note.contactId] ?? []
          const filtered = existing.filter((item) => item.id !== note.id)
          const nextList = [note, ...filtered].sort(
            (a, b) => b.createdAt - a.createdAt
          )
          return {
            privateNotes: {
              ...state.privateNotes,
              [note.contactId]: nextList,
            },
          }
        }),

      deletePrivateNoteRecord: (contactId, noteId) =>
        set((state) => {
          const existing = state.privateNotes[contactId]
          if (!existing) return state
          const nextList = existing.filter((item) => item.id !== noteId)
          const nextMap = { ...state.privateNotes }
          if (nextList.length > 0) nextMap[contactId] = nextList
          else delete nextMap[contactId]
          return { privateNotes: nextMap }
        }),

      clearPrivateNotesForContact: (contactId) =>
        set((state) => {
          if (!(contactId in state.privateNotes)) return state
          const nextMap = { ...state.privateNotes }
          delete nextMap[contactId]
          return { privateNotes: nextMap }
        }),

      setContactAccessDefaults: (patch) =>
        set((state) => ({
          contactAccessDefaults: {
            ...DEFAULT_CONTACT_ACCESS,
            ...state.contactAccessDefaults,
            ...patch,
          },
        })),

      setBuddyContactAccessSetting: (inboxId, key, value) =>
        set((state) => {
          const next = withScopedOverride(
            state.buddyContactAccessOverrides[inboxId],
            key,
            value
          )
          const map = { ...state.buddyContactAccessOverrides }
          if (next) map[inboxId] = next
          else delete map[inboxId]
          return { buddyContactAccessOverrides: map }
        }),

      setBuddyContactAccessOverrides: (inboxId, overrides) =>
        set((state) => {
          const map = { ...state.buddyContactAccessOverrides }
          if (overrides && Object.keys(overrides).length > 0)
            map[inboxId] = overrides
          else delete map[inboxId]
          return { buddyContactAccessOverrides: map }
        }),

      setRunning: (running) =>
        set((state) => (state.running === running ? state : { running })),

      reset: () => set({ ...initialDataState }),
    }),
    {
      name: 'shared-contacts',
      migrate: keepPersistedState,
      storage: createJSONStorage(() => MmkvStorage),
      partialize: ({
        incomingInvites,
        incomingTransfers,
        incomingFollowUpProposals,
        activityNotifications,
        spaceSync,
        followUpChildSpaces,
        privateNotes,
        contactAccessDefaults,
        buddyContactAccessOverrides,
      }) => ({
        incomingInvites,
        incomingTransfers,
        incomingFollowUpProposals,
        activityNotifications,
        spaceSync,
        followUpChildSpaces,
        privateNotes,
        contactAccessDefaults,
        buddyContactAccessOverrides,
      }),
    }
  )
)

export default useSharedContactsStore
