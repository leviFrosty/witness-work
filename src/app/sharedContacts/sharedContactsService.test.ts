import { randomBytes as nodeRandomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@/lib/logger'
import { richTextFromPlainText } from '@/lib/richText/notes'
import {
  SpaceError,
  type SpacePutRecord,
  type SpaceSyncPage,
} from '@/lib/sharedSpaces/client'
import { deriveSpaceMember, wrapSpaceKey } from '@/lib/sharedSpaces/crypto'
import { deviceSpaceKeyring } from '@/lib/sharedSpaces/deviceKeyring'
import { ownRecordVouches, verifyCandidate } from '@/lib/sharedSpaces/keyTrust'
import { keysRecordData, keysRecordId } from '@/lib/sharedSpaces/records'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { toast } from '@/stores/toasts'
import { useProfile } from '@/stores/profile'
import { useSharedContactsStore } from '@/stores/sharedContactsStore'
import { useBuddiesSession } from '@/features/buddies/stores/buddiesSession'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import {
  buildMemberRecordData,
  inviteRecordId,
  memberRecordId,
  noteEntryRecordId,
  openContactRecord,
  sealContactRecord,
} from '@/app/sharedContacts/contactRecords'
import type { Contact } from '@/types/contact'
import type { Visit } from '@/types/visit'

const ROOT_SEED = new Uint8Array(32).fill(42)

const spacesMock = vi.hoisted(() => ({
  create: vi.fn(),
  put: vi.fn(),
  syncFrom: vi.fn(),
  leave: vi.fn(),
  deleteSpace: vi.fn(),
  openLive: vi.fn(),
  createInvite: vi.fn(),
  deleteInvite: vi.fn(),
  removeMember: vi.fn(),
  transferCancel: vi.fn(),
}))

const nativeSecrets = vi.hoisted(() => {
  ;(globalThis as { __DEV__?: boolean }).__DEV__ = false
  return new Map<string, string>()
})

vi.mock('expo-constants', () => ({
  default: {
    expoConfig: { version: '1.0.0', extra: {} },
    appOwnership: 'standalone',
  },
}))

vi.mock('expo-device', () => ({
  deviceType: 1,
  DeviceType: { PHONE: 1, TABLET: 2 },
  modelName: 'iPhone',
  osName: 'iOS',
}))

vi.mock('@/stores/toasts', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../../../modules/device-secrets', () => ({
  isAvailable: () => true,
  read: async (name: string) => nativeSecrets.get(name) ?? null,
  write: async (name: string, value: string) =>
    void nativeSecrets.set(name, value),
  remove: async (name: string) => void nativeSecrets.delete(name),
}))

vi.mock('react-native', () => ({
  Platform: {
    OS: 'ios',
    select: <T>(obj: { ios?: T; default?: T }) =>
      obj.ios !== undefined ? obj.ios : obj.default,
  },
  Dimensions: {
    get: () => ({ width: 390, height: 844 }),
  },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}))

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)

vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(nodeRandomBytes(length)),
  randomUUID: () => '00000000-0000-4000-8000-000000000099',
}))

vi.mock('@/lib/accountKey', () => ({
  deviceAccountKey: {
    getOrCreate: vi.fn(
      async () => 'KioqKioqKioqKioqKioqKioqKioqKioqKioqKioqKio'
    ),
  },
}))

vi.mock('@/lib/serverAccount', () => ({
  peekAccountKey: vi.fn(async () => new Uint8Array(32).fill(42)),
  accountSessions: {
    ready: vi.fn(async () => undefined),
    withSession: vi.fn(async (run: () => Promise<unknown>) => run()),
  },
}))

vi.mock('@/lib/sharedSpaces/client', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/sharedSpaces/client')
  >('@/lib/sharedSpaces/client')
  return {
    ...actual,
    createSpacesClient: () => spacesMock,
  }
})

vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: {
    ownCardName: () => 'Levi',
    sendCustomEvent: vi.fn(async () => undefined),
    publishShares: vi.fn(async () => undefined),
  },
}))

vi.mock('@/features/buddies/lib/buddyProfile', () => ({
  buddyDisplayName: (buddy?: { name: string; nickname?: string }) =>
    buddy?.nickname ?? buddy?.name ?? 'Buddy',
  currentBuddyAvatar: vi.fn(async () => undefined),
  shrinkGuestAvatar: vi.fn(async () => undefined),
}))

import { sharedContactsEngine } from '@/app/sharedContacts/sharedContactsService'

const random = (length: number) => new Uint8Array(nodeRandomBytes(length))

function makeContact(overrides: Partial<Contact> = {}): Contact {
  return {
    id: 'contact-1',
    name: 'Maria Garcia',
    createdAt: new Date('2026-01-15T10:00:00.000Z'),
    ...overrides,
  }
}

function makeVisit(overrides: Partial<Visit> = {}): Visit {
  return {
    id: 'visit-1',
    contact: { id: 'contact-1' },
    date: new Date('2026-06-10T14:30:00.000Z'),
    isBibleStudy: false,
    ...overrides,
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  await deviceSpaceKeyring.ready()
  useContacts.setState({ contacts: [], customFieldDefs: [] })
  useConversations.setState({ conversations: [] })
  useSharedContactsStore.setState({
    spaceSync: {},
    followUpChildSpaces: {},
    privateNotes: {},
  })
  useProfile.setState({ name: 'Levi' })
  useBuddies.setState({
    registeredInboxId: 'inbox-levi',
    buddies: [],
    sharing: {
      ...useBuddies.getState().sharing,
      photo: false,
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('sharedContactsService', () => {
  describe('publishOwnMemberRecord stale_key retry', () => {
    it('computes memberCheck over the refreshed epoch so ownRecordVouches verifies', async () => {
      const spaceId = 'SPACE_STALE_KEY_TEST01'
      const member = deriveSpaceMember(ROOT_SEED, spaceId)
      const epoch1Key = new Uint8Array(32).fill(11)
      const epoch2Key = new Uint8Array(32).fill(22)
      const joinedAt = 1_700_000_000_000

      deviceSpaceKeyring.forget(spaceId)
      deviceSpaceKeyring.trust(spaceId, 1, epoch1Key)
      useSharedContactsStore.setState({
        spaceSync: {
          [spaceId]: { epoch: 1, seq: 1 },
        },
      })

      useContacts.setState({
        contacts: [
          makeContact({
            id: 'contact-stale',
            shared: {
              spaceId,
              ownerMemberId: 'owner-sam',
              myMemberId: member.memberId,
              role: 'guest',
              scope: 'contact',
              members: [
                {
                  memberId: member.memberId,
                  inboxId: 'inbox-levi',
                  name: 'Levi',
                  joinedAt,
                  role: 'guest',
                },
              ],
              pendingInvites: [],
              needsTransferDisposition: true,
              newOwnerName: 'Sam',
            },
          }),
        ],
      })

      const wrapEpoch2 = wrapSpaceKey(
        epoch2Key,
        member.dhPub,
        { spaceId, epoch: 2, memberId: member.memberId },
        { ephemeral: random(32), nonce: random(24) }
      )
      const keysRecId = keysRecordId(2)
      const keysStamp = joinedAt + 100
      const keysBlob = sealContactRecord(
        epoch2Key,
        {
          spaceId,
          epoch: 2,
          recordId: keysRecId,
          deleted: false,
          stamp: keysStamp,
        },
        { kind: 'keys', data: keysRecordData(epoch1Key) },
        random(24)
      )
      const existingMemberData = buildMemberRecordData({
        spaceId,
        epoch: 1,
        spaceKey: epoch1Key,
        checkKey: member.checkKey,
        name: 'Levi',
        inboxId: 'inbox-levi',
        joinedAt,
      })
      const existingMemberStamp = joinedAt + 50
      const existingMemberBlob = sealContactRecord(
        epoch1Key,
        {
          spaceId,
          epoch: 1,
          recordId: memberRecordId(member.memberId),
          deleted: false,
          stamp: existingMemberStamp,
        },
        { kind: 'member', data: existingMemberData },
        random(24)
      )

      spacesMock.syncFrom.mockImplementation(
        async (
          _auth: unknown,
          _since: number,
          onPage: (page: SpaceSyncPage) => void
        ) => {
          const page: SpaceSyncPage = {
            mode: null,
            scoped: null,
            epoch: 2,
            seq: 4,
            rekeyNeeded: false,
            more: false,
            cursor: 4,
            ownerId: 'owner-sam',
            wrap: wrapEpoch2,
            members: [
              {
                memberId: member.memberId,
                dhPub: member.dhPub,
                joinedAt,
              },
            ],
            invites: [],
            records: [
              {
                seq: 2,
                recordId: memberRecordId(member.memberId),
                epoch: 1,
                stamp: existingMemberStamp,
                deleted: false,
                blob: existingMemberBlob,
              },
              {
                seq: 3,
                recordId: keysRecId,
                epoch: 2,
                stamp: keysStamp,
                deleted: false,
                blob: keysBlob,
              },
            ],
          }
          onPage(page)
          return page
        }
      )

      const putBatches: SpacePutRecord[][] = []
      spacesMock.put.mockImplementation(
        async (_auth: unknown, batch: SpacePutRecord[]) => {
          putBatches.push(batch)
          if (putBatches.length === 1) {
            throw new SpaceError('stale_key', 409)
          }
          return { seq: 5 }
        }
      )

      const ok = await sharedContactsEngine.resolveTransferDisposition(
        'contact-stale',
        'guest'
      )

      expect(ok).toBe(true)
      expect(putBatches).toHaveLength(2)
      expect(putBatches[0][0].epoch).toBe(1)

      const retried = putBatches[1][0]
      expect(retried.epoch).toBe(2)
      expect(retried.recordId).toBe(memberRecordId(member.memberId))

      const opened = openContactRecord(
        epoch2Key,
        {
          spaceId,
          epoch: retried.epoch,
          recordId: retried.recordId,
          deleted: false,
          stamp: retried.stamp,
        },
        retried.blob
      )
      expect(opened.kind).toBe('member')
      if (opened.kind === 'member') {
        expect(opened.data?.formerOwner).toBe(true)
      }

      const sealedWire = {
        recordId: retried.recordId,
        epoch: retried.epoch,
        stamp: retried.stamp,
        deleted: false,
        blob: retried.blob,
      }
      expect(ownRecordVouches(spaceId, sealedWire, epoch2Key, member)).toBe(
        true
      )
      expect(
        verifyCandidate({
          spaceId,
          candidate: { epoch: 2, key: epoch2Key },
          trusted: () => null,
          links: [],
          own: [sealedWire],
          member,
        })
      ).toEqual({ status: 'trusted', keys: [{ epoch: 2, key: epoch2Key }] })

      deviceSpaceKeyring.forget(spaceId)
    })
  })

  describe('handleOwnerFollowUpLogged', () => {
    it('dismisses the anchor follow-up even when no noteEntries exist', async () => {
      const childSpaceId = 'SPACE_FOLLOWUP_NO_NT01'
      const epoch1Key = new Uint8Array(32).fill(33)
      deviceSpaceKeyring.forget(childSpaceId)
      deviceSpaceKeyring.trust(childSpaceId, 1, epoch1Key)

      const followUpDate = new Date('2026-06-17T15:00:00.000Z')
      useContacts.setState({
        contacts: [makeContact({ id: 'contact-fu-1', name: 'Carlos' })],
      })
      useConversations.setState({
        conversations: [
          makeVisit({
            id: 'visit-anchor-1',
            contact: { id: 'contact-fu-1' },
            followUp: {
              date: followUpDate,
              notifyMe: false,
              topic: 'Lesson 5',
              dismissed: false,
            },
          }),
          makeVisit({
            id: 'visit-logged-1',
            contact: { id: 'contact-fu-1' },
            note: 'Had a great discussion',
          }),
        ],
      })
      useSharedContactsStore.setState({
        spaceSync: {
          [childSpaceId]: { epoch: 1, seq: 1 },
        },
        followUpChildSpaces: {
          [childSpaceId]: {
            spaceId: childSpaceId,
            contactId: 'contact-fu-1',
            visitId: 'visit-anchor-1',
            createdAt: 1_700_000_000_000,
            members: [],
            pendingInvites: [],
            completionState: 'open',
          },
        },
      })
      spacesMock.put.mockResolvedValue({ seq: 2 })

      const ok = await sharedContactsEngine.handleOwnerFollowUpLogged(
        'contact-fu-1',
        'visit-logged-1'
      )

      expect(ok).toBe(true)
      const anchor = useConversations
        .getState()
        .conversations.find((v) => v.id === 'visit-anchor-1')
      expect(anchor?.followUp?.dismissed).toBe(true)
      expect(anchor?.followUp?.topic).toBe('Lesson 5')
      expect(anchor?.followUp?.date).toEqual(followUpDate)

      const logged = useConversations
        .getState()
        .conversations.find((v) => v.id === 'visit-logged-1')
      expect(logged?.noteEntries).toBeUndefined()
      expect(logged?.note).toBe('Had a great discussion')

      expect(
        useSharedContactsStore.getState().followUpChildSpaces[childSpaceId]
          ?.completionState
      ).toBe('done')

      deviceSpaceKeyring.forget(childSpaceId)
    })

    it('dismisses the anchor follow-up when completing via completeSharedFollowUp without noteEntries', async () => {
      const childSpaceId = 'SPACE_COMPLETE_NO_NT02'
      const epoch1Key = new Uint8Array(32).fill(44)
      deviceSpaceKeyring.forget(childSpaceId)
      deviceSpaceKeyring.trust(childSpaceId, 1, epoch1Key)

      useContacts.setState({
        contacts: [makeContact({ id: 'contact-fu-2', name: 'Elena' })],
      })
      useConversations.setState({
        conversations: [
          makeVisit({
            id: 'visit-anchor-2',
            contact: { id: 'contact-fu-2' },
            followUp: {
              date: new Date('2026-06-18T15:00:00.000Z'),
              notifyMe: false,
              topic: 'Lesson 6',
              dismissed: false,
            },
          }),
        ],
      })
      useSharedContactsStore.setState({
        spaceSync: {
          [childSpaceId]: { epoch: 1, seq: 1 },
        },
        followUpChildSpaces: {
          [childSpaceId]: {
            spaceId: childSpaceId,
            contactId: 'contact-fu-2',
            visitId: 'visit-anchor-2',
            createdAt: 1_700_000_000_000,
            members: [],
            pendingInvites: [],
            completionState: 'open',
          },
        },
      })
      spacesMock.put.mockResolvedValue({ seq: 2 })

      const ok = await sharedContactsEngine.completeSharedFollowUp(
        'contact-fu-2',
        { note: 'Quick visit' }
      )

      expect(ok).toBe(true)
      const anchor = useConversations
        .getState()
        .conversations.find((v) => v.id === 'visit-anchor-2')
      expect(anchor?.followUp?.dismissed).toBe(true)

      const logged = useConversations
        .getState()
        .conversations.find((v) => v.id !== 'visit-anchor-2')
      expect(logged?.note).toBe('Quick visit')

      deviceSpaceKeyring.forget(childSpaceId)
    })

    it('merges noteEntries onto the logged visit and dismisses the anchor follow-up', async () => {
      const childSpaceId = 'SPACE_FOLLOWUP_NOTES03'
      const epoch1Key = new Uint8Array(32).fill(55)
      deviceSpaceKeyring.forget(childSpaceId)
      deviceSpaceKeyring.trust(childSpaceId, 1, epoch1Key)

      useContacts.setState({
        contacts: [makeContact({ id: 'contact-fu-3', name: 'Mateo' })],
      })
      useConversations.setState({
        conversations: [
          makeVisit({
            id: 'visit-anchor-3',
            contact: { id: 'contact-fu-3' },
            followUp: {
              date: new Date('2026-06-19T15:00:00.000Z'),
              notifyMe: false,
              topic: 'Lesson 7',
              dismissed: false,
            },
            noteEntries: [
              {
                id: 'entry-1',
                visitId: 'visit-anchor-3',
                authorMemberId: 'member-sam',
                authorName: 'Sam',
                note: 'Bring brochure',
                noteDoc: richTextFromPlainText('Bring brochure'),
                createdAt: 1_700_000_001_000,
                updatedAt: 1_700_000_001_000,
              },
            ],
          }),
          makeVisit({
            id: 'visit-logged-3',
            contact: { id: 'contact-fu-3' },
          }),
        ],
      })
      useSharedContactsStore.setState({
        spaceSync: {
          [childSpaceId]: { epoch: 1, seq: 1 },
        },
        followUpChildSpaces: {
          [childSpaceId]: {
            spaceId: childSpaceId,
            contactId: 'contact-fu-3',
            visitId: 'visit-anchor-3',
            createdAt: 1_700_000_000_000,
            members: [],
            pendingInvites: [],
            completionState: 'open',
          },
        },
      })
      spacesMock.put.mockResolvedValue({ seq: 2 })

      const ok = await sharedContactsEngine.handleOwnerFollowUpLogged(
        'contact-fu-3',
        'visit-logged-3'
      )

      expect(ok).toBe(true)
      const anchor = useConversations
        .getState()
        .conversations.find((v) => v.id === 'visit-anchor-3')
      expect(anchor?.followUp?.dismissed).toBe(true)

      const logged = useConversations
        .getState()
        .conversations.find((v) => v.id === 'visit-logged-3')
      expect(logged?.noteEntries).toEqual([
        expect.objectContaining({
          id: 'entry-1',
          visitId: 'visit-logged-3',
          authorName: 'Sam',
          note: 'Bring brochure',
        }),
      ])
      expect(logged?.note).toBe('Sam: Bring brochure')

      deviceSpaceKeyring.forget(childSpaceId)
    })
  })

  describe('shareContact', () => {
    it('uses the selected permissions for a new contact without changing other contacts', async () => {
      const defaults = useSharedContactsStore.getState().contactAccessDefaults
      useContacts.setState({ contacts: [makeContact()] })
      useBuddiesSession.setState({ running: true })
      useBuddies.setState({
        buddies: [{ inboxId: 'sam', name: 'Sam', status: 'active' } as never],
      })
      spacesMock.create.mockResolvedValue({ seq: 1, joinedAt: Date.now() })
      spacesMock.createInvite.mockResolvedValue({ ok: true })
      spacesMock.put.mockResolvedValue({ seq: 2 })
      expect(
        await sharedContactsEngine.shareContact('contact-1', ['sam'], {
          scope: 'contact',
          initialAccess: { historyNotes: !defaults.historyNotes },
        })
      ).toBe(true)
      expect(useContacts.getState().contacts[0].shared?.accessDefaults).toEqual(
        { ...defaults, historyNotes: !defaults.historyNotes }
      )
      expect(useSharedContactsStore.getState().contactAccessDefaults).toEqual(
        defaults
      )
    })

    it('creates invites, seals invite records, and sends contact.invite for both contact and followUp scopes', async () => {
      const contactSpaceId = 'SPACE_SHARE_CONTACT001'
      const childSpaceId = 'SPACE_SHARE_FOLLOWUP01'
      const contactKey = new Uint8Array(32).fill(61)
      const childKey = new Uint8Array(32).fill(62)

      deviceSpaceKeyring.forget(contactSpaceId)
      deviceSpaceKeyring.forget(childSpaceId)
      deviceSpaceKeyring.trust(contactSpaceId, 1, contactKey)
      deviceSpaceKeyring.trust(childSpaceId, 1, childKey)

      useBuddiesSession.setState({ running: true })
      useBuddies.setState({
        registeredInboxId: 'inbox-levi',
        buddies: [
          {
            inboxId: 'inbox-sam',
            name: 'Sam',
            status: 'active',
          } as never,
        ],
      })

      useContacts.setState({
        contacts: [
          makeContact({
            id: 'contact-share-1',
            name: 'Maria',
            shared: {
              spaceId: contactSpaceId,
              ownerMemberId: 'owner-1',
              myMemberId: 'owner-1',
              role: 'owner',
              scope: 'contact',
              members: [
                {
                  memberId: 'owner-1',
                  inboxId: 'inbox-levi',
                  name: 'Levi',
                  joinedAt: 1_700_000_000_000,
                  role: 'owner',
                },
              ],
              pendingInvites: [],
            },
          }),
        ],
      })
      const followUpDate = new Date('2026-07-01T15:00:00.000Z')
      useConversations.setState({
        conversations: [
          makeVisit({
            id: 'visit-share-1',
            contact: { id: 'contact-share-1' },
            isBibleStudy: true,
            followUp: {
              date: followUpDate,
              notifyMe: false,
              topic: 'Lesson 8',
              dismissed: false,
            },
          }),
        ],
      })
      useSharedContactsStore.setState({
        spaceSync: {
          [contactSpaceId]: { epoch: 1, seq: 1 },
          [childSpaceId]: { epoch: 1, seq: 1 },
        },
        followUpChildSpaces: {
          [childSpaceId]: {
            spaceId: childSpaceId,
            contactId: 'contact-share-1',
            visitId: 'visit-share-1',
            createdAt: 1_700_000_000_000,
            members: [],
            pendingInvites: [],
            completionState: 'open',
          },
        },
      })

      spacesMock.createInvite.mockResolvedValue({ ok: true })
      spacesMock.put.mockResolvedValue({ seq: 2 })

      const contactOk = await sharedContactsEngine.shareContact(
        'contact-share-1',
        ['inbox-sam'],
        { scope: 'contact' }
      )
      expect(logger.warn).not.toHaveBeenCalled()
      expect(contactOk).toBe(true)
      expect(spacesMock.createInvite).toHaveBeenCalledTimes(1)
      expect(buddiesEngine.sendCustomEvent).toHaveBeenLastCalledWith(
        'inbox-sam',
        'contact.invite',
        expect.objectContaining({
          spaceId: contactSpaceId,
          scope: 'contact',
          contactName: 'Maria',
          isBibleStudy: true,
          people: 1,
        })
      )
      const updatedContact = useContacts
        .getState()
        .contacts.find((c) => c.id === 'contact-share-1')
      expect(updatedContact?.shared?.pendingInvites).toHaveLength(1)
      expect(updatedContact?.shared?.pendingInvites[0].inboxId).toBe(
        'inbox-sam'
      )

      const followUpOk = await sharedContactsEngine.shareContact(
        'contact-share-1',
        ['inbox-sam'],
        { scope: 'followUp', visitId: 'visit-share-1' }
      )
      expect(followUpOk).toBe(true)
      expect(spacesMock.createInvite).toHaveBeenCalledTimes(2)
      expect(buddiesEngine.sendCustomEvent).toHaveBeenLastCalledWith(
        'inbox-sam',
        'contact.invite',
        expect.objectContaining({
          spaceId: childSpaceId,
          scope: 'followUp',
          contactName: 'Maria',
          plannedDate: followUpDate.toISOString(),
          topic: 'Lesson 8',
          visitCount: 0,
          hasUpcomingFollowUp: true,
          isBibleStudy: true,
        })
      )
      expect(
        useSharedContactsStore.getState().followUpChildSpaces[childSpaceId]
          ?.pendingInvites
      ).toHaveLength(1)

      deviceSpaceKeyring.forget(contactSpaceId)
      deviceSpaceKeyring.forget(childSpaceId)
    })
  })

  describe('stopSharingWith and cancelTransfer', () => {
    it('deletes invite, seals deleted tombstone, and sends contact.cancel for contact and followUp scopes', async () => {
      const contactSpaceId = 'SPACE_STOP_CONTACT0001'
      const childSpaceId = 'SPACE_STOP_FOLLOWUP001'
      const contactKey = new Uint8Array(32).fill(71)
      const childKey = new Uint8Array(32).fill(72)

      deviceSpaceKeyring.forget(contactSpaceId)
      deviceSpaceKeyring.forget(childSpaceId)
      deviceSpaceKeyring.trust(contactSpaceId, 1, contactKey)
      deviceSpaceKeyring.trust(childSpaceId, 1, childKey)

      useContacts.setState({
        contacts: [
          makeContact({
            id: 'contact-stop-1',
            shared: {
              spaceId: contactSpaceId,
              ownerMemberId: 'owner-1',
              myMemberId: 'owner-1',
              role: 'owner',
              scope: 'contact',
              members: [],
              pendingInvites: [
                {
                  inviteId: 'inv-contact-1',
                  inboxId: 'inbox-sam',
                  name: 'Sam',
                  createdAt: 1_700_000_000_000,
                  expiresAt: 2_000_000_000_000,
                },
              ],
            },
          }),
        ],
      })
      useConversations.setState({
        conversations: [
          makeVisit({
            id: 'visit-stop-1',
            contact: { id: 'contact-stop-1' },
            followUp: {
              date: new Date('2026-07-02T15:00:00.000Z'),
              notifyMe: false,
              buddies: ['inbox-sam'],
            },
          }),
        ],
      })
      useSharedContactsStore.setState({
        spaceSync: {
          [contactSpaceId]: { epoch: 1, seq: 1 },
          [childSpaceId]: { epoch: 1, seq: 1 },
        },
        followUpChildSpaces: {
          [childSpaceId]: {
            spaceId: childSpaceId,
            contactId: 'contact-stop-1',
            visitId: 'visit-stop-1',
            createdAt: 1_700_000_000_000,
            members: [],
            pendingInvites: [
              {
                inviteId: 'inv-fu-1',
                inboxId: 'inbox-sam',
                name: 'Sam',
                createdAt: 1_700_000_000_000,
                expiresAt: 2_000_000_000_000,
              },
            ],
            completionState: 'open',
          },
        },
      })

      spacesMock.deleteInvite.mockResolvedValue({ ok: true })
      const putBatches: SpacePutRecord[][] = []
      spacesMock.put.mockImplementation(
        async (_auth: unknown, batch: SpacePutRecord[]) => {
          putBatches.push(batch)
          return { seq: putBatches.length + 1 }
        }
      )
      spacesMock.syncFrom.mockResolvedValue({
        mode: null,
        scoped: null,
        epoch: 1,
        seq: 2,
        rekeyNeeded: false,
        more: false,
        cursor: 2,
        wrap: '',
        ownerId: 'owner-1',
        members: [],
        invites: [],
        records: [],
      })

      const contactOk = await sharedContactsEngine.stopSharingWith(
        'contact-stop-1',
        { inviteId: 'inv-contact-1' }
      )
      expect(logger.warn).not.toHaveBeenCalled()
      expect(contactOk).toBe(true)
      expect(spacesMock.deleteInvite).toHaveBeenCalledWith(
        expect.objectContaining({ spaceId: contactSpaceId }),
        'inv-contact-1'
      )
      expect(putBatches[0][0]).toMatchObject({
        recordId: inviteRecordId('inv-contact-1'),
        deleted: true,
      })
      expect(buddiesEngine.sendCustomEvent).toHaveBeenCalledWith(
        'inbox-sam',
        'contact.cancel',
        expect.objectContaining({
          spaceId: contactSpaceId,
          inviteId: 'inv-contact-1',
        })
      )

      const fuOk = await sharedContactsEngine.stopSharingWith(
        'contact-stop-1',
        { inviteId: 'inv-fu-1', scope: 'followUp' }
      )
      expect(fuOk).toBe(true)
      expect(spacesMock.deleteInvite).toHaveBeenCalledWith(
        expect.objectContaining({ spaceId: childSpaceId }),
        'inv-fu-1'
      )
      expect(putBatches[1][0]).toMatchObject({
        recordId: inviteRecordId('inv-fu-1'),
        deleted: true,
      })
      expect(
        useConversations
          .getState()
          .conversations.find((v) => v.id === 'visit-stop-1')?.followUp?.buddies
      ).toBeUndefined()

      deviceSpaceKeyring.forget(contactSpaceId)
      deviceSpaceKeyring.forget(childSpaceId)
    })

    it('cancelTransfer swallows deleteInvite failures, seals tombstone, and sends contact.transfer.reply', async () => {
      const spaceId = 'SPACE_CANCEL_TX0000001'
      const spaceKey = new Uint8Array(32).fill(81)
      deviceSpaceKeyring.forget(spaceId)
      deviceSpaceKeyring.trust(spaceId, 1, spaceKey)

      useContacts.setState({
        contacts: [
          makeContact({
            id: 'contact-tx-1',
            name: 'Maria',
            shared: {
              spaceId,
              ownerMemberId: 'owner-1',
              myMemberId: 'owner-1',
              role: 'owner',
              scope: 'contact',
              members: [],
              pendingInvites: [],
              pendingTransfer: {
                transferId: 'tx-1',
                fromOwnerId: 'owner-1',
                targetInboxId: 'inbox-sam',
                targetName: 'Sam',
                inviteId: 'inv-tx-1',
                createdAt: 1_700_000_000_000,
                expiresAt: 2_000_000_000_000,
              },
            },
          }),
        ],
      })
      useSharedContactsStore.setState({
        spaceSync: {
          [spaceId]: { epoch: 1, seq: 1 },
        },
      })

      spacesMock.transferCancel.mockResolvedValue({ ok: true })
      spacesMock.deleteInvite.mockRejectedValue(new Error('already deleted'))
      const putBatches: SpacePutRecord[][] = []
      spacesMock.put.mockImplementation(
        async (_auth: unknown, batch: SpacePutRecord[]) => {
          putBatches.push(batch)
          return { seq: 2 }
        }
      )
      spacesMock.syncFrom.mockResolvedValue({
        mode: null,
        scoped: null,
        epoch: 1,
        seq: 2,
        rekeyNeeded: false,
        more: false,
        cursor: 2,
        wrap: '',
        ownerId: 'owner-1',
        members: [],
        invites: [],
        records: [],
      })

      const ok = await sharedContactsEngine.cancelTransfer('contact-tx-1')
      expect(logger.warn).not.toHaveBeenCalled()
      expect(ok).toBe(true)
      expect(putBatches).toHaveLength(1)
      expect(putBatches[0][0]).toMatchObject({
        recordId: inviteRecordId('inv-tx-1'),
        deleted: true,
      })
      expect(buddiesEngine.sendCustomEvent).toHaveBeenCalledWith(
        'inbox-sam',
        'contact.transfer.reply',
        expect.objectContaining({
          spaceId,
          transferId: 'tx-1',
          status: 'cancelled',
        })
      )
      expect(
        useContacts.getState().contacts.find((c) => c.id === 'contact-tx-1')
          ?.shared?.pendingTransfer
      ).toBeUndefined()

      deviceSpaceKeyring.forget(spaceId)
    })
  })
})

describe('live contact notes', () => {
  const target = { contactId: 'contact-1', visitId: 'visit-1' }
  const text = {
    ...target,
    note: 'Testing',
    noteDoc: richTextFromPlainText('Testing'),
  }
  const photo = {
    ...target,
    note: '',
    noteDoc: {
      ...richTextFromPlainText(''),
      doc: {
        type: 'doc' as const,
        content: [
          {
            type: 'image' as const,
            attrs: { id: 'photo-1234', width: 80, height: 90 },
          },
        ],
      },
    },
  }
  const privateNotes = () =>
    useSharedContactsStore.getState().privateNotes[target.contactId] ?? []
  const entries = () =>
    useConversations.getState().conversations[0].noteEntries ?? []
  const child = (spaceId: string, visitId = target.visitId) => {
    deviceSpaceKeyring.trust(spaceId, 1, random(32))
    useSharedContactsStore.getState().upsertFollowUpChildSpace({
      spaceId,
      contactId: target.contactId,
      visitId,
      createdAt: 1,
      members: [],
      pendingInvites: [],
      completionState: 'open',
    })
    spacesMock.put.mockResolvedValue({ seq: 1 })
  }
  beforeEach(() => {
    useContacts.setState({ contacts: [makeContact()] })
    useConversations.setState({ conversations: [makeVisit()] })
  })

  it('keeps a photo without a caption on add and edit, and never publishes a photo', async () => {
    child('SPACE_NOTE_PRIVATE_100')
    const entryId = sharedContactsEngine.addPrivateNote(photo)!
    expect(privateNotes()).toMatchObject([
      { id: entryId, noteDoc: photo.noteDoc },
    ])
    sharedContactsEngine.editPrivateNote({ ...text, entryId })
    sharedContactsEngine.editPrivateNote({ ...photo, entryId })
    expect(privateNotes()).toMatchObject([
      { id: entryId, noteDoc: photo.noteDoc },
    ])
    expect(
      await sharedContactsEngine.setNoteVisibility({
        ...target,
        entryId,
        visibility: 'shared',
      })
    ).toBe(false)
    expect(spacesMock.put).not.toHaveBeenCalled()
    expect(privateNotes()).toHaveLength(1)
  })

  it('never sends a note to a different follow-up or another contact', async () => {
    child('SPACE_NOTE_OTHER_12300', 'visit-2')
    expect(await sharedContactsEngine.addSharedVisitNote(text)).toBe(false)
    child('SPACE_NOTE_OTHER_23400')
    useConversations.setState({
      conversations: [makeVisit({ contact: { id: 'contact-2' } })],
    })
    expect(await sharedContactsEngine.addSharedVisitNote(text)).toBe(false)
    expect(spacesMock.put).not.toHaveBeenCalled()
    expect(entries()).toEqual([])
  })

  it('does not duplicate a private note when publishing fails or the user tries again', async () => {
    child('SPACE_NOTE_RETRY_12300')
    const entryId = sharedContactsEngine.addPrivateNote(text)!
    const publish = () =>
      sharedContactsEngine.setNoteVisibility({
        ...target,
        entryId,
        visibility: 'shared',
      })
    spacesMock.put.mockRejectedValueOnce(new Error('offline'))
    expect(await publish()).toBe(false)
    expect(privateNotes()).toHaveLength(1)
    expect(entries()).toEqual([])
    await Promise.all([publish(), publish()])
    expect(privateNotes()).toEqual([])
    expect(entries()).toHaveLength(1)
    expect(spacesMock.put).toHaveBeenCalledTimes(2)
  })

  it('keeps a note shared when removal fails and makes it private only after confirmation', async () => {
    child('SPACE_NOTE_DELETE_1230')
    expect(await sharedContactsEngine.addSharedVisitNote(text)).toBe(true)
    const entryId = entries()[0].id
    const unpublish = () =>
      sharedContactsEngine.setNoteVisibility({
        ...target,
        entryId,
        visibility: 'private',
      })
    spacesMock.put.mockRejectedValueOnce(new Error('offline'))
    expect(await unpublish()).toBe(false)
    expect(privateNotes()).toEqual([])
    expect(entries()).toHaveLength(1)
    expect(await unpublish()).toBe(true)
    expect(privateNotes()).toMatchObject([{ id: entryId, note: 'Testing' }])
    expect(entries()).toEqual([])
  })

  it('keeps both audiences’ notes through refresh, but honors a deletion from the follow-up', async () => {
    const spaceId = 'SPACE_NOTE_MIXED_12300'
    child(spaceId)
    expect(await sharedContactsEngine.addSharedVisitNote(text)).toBe(true)
    const followUp = entries()[0]
    const contactOnly = {
      ...followUp,
      id: 'other',
      authorMemberId: 'other-author',
    }
    useConversations.getState().updateConversation({
      id: target.visitId,
      noteEntries: [followUp, contactOnly],
    })
    const page: SpaceSyncPage = {
      mode: null,
      scoped: null,
      epoch: 1,
      seq: 2,
      cursor: 2,
      more: false,
      ownerId: followUp.authorMemberId,
      members: [],
      invites: [],
      records: [],
      wrap: '',
      rekeyNeeded: false,
    }
    spacesMock.syncFrom.mockResolvedValueOnce(page)
    expect(await sharedContactsEngine.syncSpace(spaceId)).toBe(true)
    expect(entries()).toEqual([followUp, contactOnly])
    const address = {
      spaceId,
      epoch: 1,
      stamp: Date.now(),
      deleted: true,
      recordId: noteEntryRecordId(followUp.authorMemberId, followUp.id),
    }
    const blob = sealContactRecord(
      deviceSpaceKeyring.key(spaceId, 1)!,
      address,
      { kind: 'note' },
      random(24)
    )
    spacesMock.syncFrom.mockImplementationOnce(
      async (_auth, _since, onPage) => {
        const next = {
          ...page,
          seq: 3,
          cursor: 3,
          records: [{ ...address, seq: 3, blob }],
        }
        onPage(next)
        return next
      }
    )
    expect(await sharedContactsEngine.syncSpace(spaceId)).toBe(true)
    expect(entries()).toEqual([contactOnly])
  })

  function shareWithBothAudiences() {
    child('SPACE_NOTE_REMOVE_1234')
    const spaceId = 'SPACE_NOTE_SECOND_1234'
    const { memberId } = deriveSpaceMember(ROOT_SEED, spaceId)
    deviceSpaceKeyring.trust(spaceId, 1, random(32))
    useContacts.setState({
      contacts: [
        makeContact({
          shared: {
            spaceId,
            myMemberId: memberId,
            ownerMemberId: memberId,
            role: 'owner',
            members: [],
            pendingInvites: [],
          },
        }),
      ],
    })
  }

  it('warns about partial delivery without creating a second note', async () => {
    shareWithBothAudiences()
    spacesMock.put.mockRejectedValueOnce(new Error('offline'))
    expect(await sharedContactsEngine.addSharedVisitNote(text)).toBe(true)
    expect(toast.error).toHaveBeenCalledOnce()
    expect(entries()).toHaveLength(1)
    expect(privateNotes()).toEqual([])
  })

  it('does not mark a note private after only one of two shares removes it', async () => {
    shareWithBothAudiences()
    expect(await sharedContactsEngine.addSharedVisitNote(text)).toBe(true)
    expect(spacesMock.put).toHaveBeenCalledTimes(2)
    spacesMock.put
      .mockResolvedValueOnce({ seq: 3 })
      .mockRejectedValueOnce(new Error('offline'))
    expect(
      await sharedContactsEngine.setNoteVisibility({
        ...target,
        entryId: entries()[0].id,
        visibility: 'private',
      })
    ).toBe(false)
    expect(privateNotes()).toEqual([])
    expect(entries()).toHaveLength(1)
  })

  it('does not replace the last saved shared text with a failed edit', async () => {
    child('SPACE_NOTE_EDIT_123400')
    expect(await sharedContactsEngine.addSharedVisitNote(text)).toBe(true)
    spacesMock.put.mockRejectedValueOnce(new Error('offline'))
    expect(
      await sharedContactsEngine.editSharedVisitNote({
        ...target,
        entryId: entries()[0].id,
        note: 'New',
        noteDoc: richTextFromPlainText('New'),
      })
    ).toBe(false)
    expect(entries()[0].note).toBe('Testing')
  })
})

it('keeps canceled invitations and transfers closed on replay', () => {
  const common = {
    fromInboxId: 'sam',
    fromName: 'Sam',
    spaceId: 'replay',
    visitCount: 1,
    contactName: 'Taylor',
    hasUpcomingFollowUp: true,
    isBibleStudy: false,
    expiresAt: 100,
    receivedAt: 1,
    status: 'pending' as const,
  }
  const invite = {
    ...common,
    key: 'invite',
    inviteId: 'invite',
    joinSecret: '',
    epoch: 1,
    keyB64: '',
    people: 1,
  }
  const transfer = {
    ...common,
    key: 'transfer',
    transferId: 'transfer',
    guestNames: [],
  }
  const store = useSharedContactsStore.getState()
  store.upsertInvite(invite)
  store.upsertTransfer(transfer)
  store.setInviteStatus(invite.key, 'cancelled')
  store.setTransferStatus(transfer.key, 'cancelled')
  store.upsertInvite(invite)
  store.upsertTransfer(transfer)
  expect(useSharedContactsStore.getState().incomingInvites.invite.status).toBe(
    'cancelled'
  )
  expect(
    useSharedContactsStore.getState().incomingTransfers.transfer.status
  ).toBe('cancelled')
})

describe('managing live contact sharing', () => {
  const spaceId = 'SPACE_DELETE_OWNER_001'
  const childId = 'SPACE_DELETE_CHILD_001'
  const contactId = 'contact-1'

  beforeEach(() => {
    const { memberId } = deriveSpaceMember(ROOT_SEED, spaceId)
    useContacts.setState({
      contacts: [
        makeContact({
          shared: {
            spaceId,
            myMemberId: memberId,
            ownerMemberId: memberId,
            role: 'owner',
            members: [],
            pendingInvites: [],
          },
        }),
      ],
    })
    useSharedContactsStore.getState().upsertFollowUpChildSpace({
      contactId,
      spaceId: childId,
      visitId: 'visit-1',
      createdAt: 1,
      completionState: 'open',
    })
    spacesMock.deleteSpace.mockResolvedValue(undefined)
  })

  it('keeps confirmed access after a failed update and combines rapid changes', async () => {
    deviceSpaceKeyring.trust(spaceId, 1, random(32))
    const defaults = () =>
      useContacts.getState().contacts[0].shared?.accessDefaults
    const change = (patch: { logVisits?: boolean; historyNotes?: boolean }) =>
      sharedContactsEngine.updateContactAccess({ contactId, patch })
    spacesMock.put
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ seq: 2 })
    expect(await change({ logVisits: false })).toBe(false)
    expect(defaults()).toBeUndefined()
    expect(
      await Promise.all([
        change({ logVisits: false }),
        change({ historyNotes: false }),
      ])
    ).toEqual([true, true])
    expect(defaults()).toMatchObject({ logVisits: false, historyNotes: false })
  })

  it('does not change global defaults when access is edited after a share ends', async () => {
    const defaults = useSharedContactsStore.getState().contactAccessDefaults
    useContacts.setState({ contacts: [makeContact()] })
    expect(
      await sharedContactsEngine.updateContactAccess({
        contactId,
        patch: { logVisits: !defaults.logVisits },
      })
    ).toBe(false)
    expect(useSharedContactsStore.getState().contactAccessDefaults).toEqual(
      defaults
    )
  })

  it('keeps the contact available for retry when stopping the share fails', async () => {
    spacesMock.deleteSpace.mockRejectedValueOnce(new Error('offline'))
    expect(await sharedContactsEngine.endContactSharing(contactId)).toBe(false)
    expect(useContacts.getState().contacts[0].shared?.spaceId).toBe(spaceId)
    expect(
      useSharedContactsStore.getState().followUpChildSpaces[childId]
    ).toBeDefined()
    expect(await sharedContactsEngine.endContactSharing(contactId)).toBe(true)
    expect(spacesMock.deleteSpace).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId: childId })
    )
    expect(spacesMock.deleteSpace).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId })
    )
    expect(useContacts.getState().contacts[0].shared).toBeUndefined()
    expect(
      useSharedContactsStore.getState().followUpChildSpaces[childId]
    ).toBeUndefined()
  })

  it('removes a buddy only from the selected follow-up', async () => {
    useConversations.setState({
      conversations: ['visit-1', 'visit-2'].map((id) =>
        makeVisit({
          id,
          followUp: { date: new Date(), notifyMe: false, buddies: ['buddy'] },
        })
      ),
    })
    expect(
      await sharedContactsEngine.stopSharingWith(contactId, {
        scope: 'followUp',
        visitId: 'visit-2',
        inboxId: 'buddy',
      })
    ).toBe(true)
    expect(
      useConversations.getState().conversations.map((v) => v.followUp?.buddies)
    ).toEqual([['buddy'], undefined])
  })
})
