import { describe, expect, it } from 'vitest'
import { deriveSpaceMember } from '@/lib/sharedSpaces/crypto'
import { ownRecordVouches } from '@/lib/sharedSpaces/keyTrust'
import {
  buildMemberRecordData,
  CONTACT_CORE_RECORD_ID,
  memberRecordId,
  MODERATION_RECORD_ID,
  noteEntryRecordId,
  openContactRecord,
  POLICY_RECORD_ID,
  projectSharedContact,
  sealContactRecord,
  serializeContactCore,
  serializeVisitRecord,
  visitRecordId,
  type ContactMemberRecordData,
} from '@/app/sharedContacts/contactRecords'
import { DEFAULT_CONTACT_ACCESS, type Contact } from '@/types/contact'
import type { CustomFieldDefinition } from '@/types/customField'
import { buildContactNoteItems, formatNoteAccessWho } from '@/lib/contactNotes'
import { richTextFromDoc } from '@/lib/richText/notes'
import type { Visit } from '@/types/visit'

const SPACE_ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const SPACE_KEY = new Uint8Array(32).fill(7)
const NONCE = new Uint8Array(24).fill(3)
const ROOT_SEED_A = new Uint8Array(32).fill(11)
const ROOT_SEED_B = new Uint8Array(32).fill(22)

function makeContact(overrides: Partial<Contact> = {}): Contact {
  return {
    id: 'contact-1',
    name: 'Maria Garcia',
    phone: '+15551234567',
    phoneRegionCode: 'US',
    email: 'maria@example.com',
    gender: 'female',
    address: { line1: '123 Oak St', city: 'Austin', state: 'TX' },
    coordinate: { latitude: 30.2672, longitude: -97.7431 },
    createdAt: new Date('2026-01-15T10:00:00.000Z'),
    customFields: { lang: 'Spanish' },
    isFavorite: true,
    dismissedUntil: new Date('2026-12-01T00:00:00.000Z'),
    dismissedNotificationId: 'notif-local-1',
    avatar: { type: 'image', value: 'file:///local/avatar.jpg' },
    ...overrides,
  }
}

function makeVisit(overrides: Partial<Visit> = {}): Visit {
  return {
    id: 'visit-1',
    contact: { id: 'contact-1' },
    date: new Date('2026-06-10T14:30:00.000Z'),
    isBibleStudy: true,
    notAtHome: false,
    note: 'Discussed lesson 4',
    customFields: { pub: 'LFF' },
    authorMemberId: 'owner-member',
    authorInboxId: 'inbox-owner',
    authorName: 'Levi',
    authorColor: '#3B82F6',
    coVisitors: [],
    editedByName: 'Levi',
    followUp: {
      date: new Date('2026-06-17T15:00:00.000Z'),
      topic: 'Lesson 5',
      notifyMe: true,
      notifications: [
        { id: 'local-n1', date: new Date('2026-06-17T14:30:00.000Z') },
      ],
      reminderOffsetMinutes: 30,
      autoReschedule: true,
      autoRescheduleCount: 2,
      buddies: ['inbox-buddy'],
      leadMemberId: 'buddy-member',
      leadName: 'Sam',
      proposals: [
        {
          id: 'prop-1',
          fromInboxId: 'inbox-buddy',
          fromMemberId: 'buddy-member',
          fromName: 'Sam',
          proposedDate: new Date('2026-06-18T16:00:00.000Z'),
          proposedTopic: 'Lesson 5 review',
          note: 'Traffic on Thursday',
          createdAt: 1700000000000,
          status: 'pending',
        },
      ],
    },
    ...overrides,
  }
}

describe('contactRecords', () => {
  it('round-trips core contact record and strips personal-only fields', () => {
    const defs: CustomFieldDefinition[] = [
      {
        id: 'lang',
        label: 'Language',
        type: 'text',
        order: 0,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'unused',
        label: 'Unused',
        type: 'text',
        order: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    const contact = makeContact()
    const coreData = serializeContactCore(contact, defs)

    expect(coreData).not.toHaveProperty('isFavorite')
    expect(coreData).not.toHaveProperty('dismissedUntil')
    expect(coreData).not.toHaveProperty('dismissedNotificationId')
    expect(coreData).not.toHaveProperty('avatar')
    expect(coreData.customFieldDefs).toEqual([
      { id: 'lang', label: 'Language', type: 'text' },
    ])

    const address = {
      spaceId: SPACE_ID,
      epoch: 1,
      recordId: CONTACT_CORE_RECORD_ID,
      deleted: false,
      stamp: 1700000100000,
    }
    const blob = sealContactRecord(
      SPACE_KEY,
      address,
      { kind: 'contact', data: coreData },
      NONCE
    )
    const opened = openContactRecord(SPACE_KEY, address, blob)

    expect(opened).toEqual({
      kind: 'contact',
      deleted: false,
      data: coreData,
    })

    expect(() =>
      openContactRecord(
        SPACE_KEY,
        { ...address, stamp: address.stamp + 1 },
        blob
      )
    ).toThrow()
  })

  it('round-trips visit record with proposals & lead while stripping personal notification settings', () => {
    const visit = makeVisit()
    const visitData = serializeVisitRecord(visit)

    expect(visitData.followUp).toBeDefined()
    expect(visitData.followUp).not.toHaveProperty('notifyMe')
    expect(visitData.followUp).not.toHaveProperty('notifications')
    expect(visitData.followUp).not.toHaveProperty('reminderOffsetMinutes')
    expect(visitData.followUp).not.toHaveProperty('autoReschedule')
    expect(visitData.followUp?.leadMemberId).toBe('buddy-member')
    expect(visitData.followUp?.leadName).toBe('Sam')
    expect(visitData.followUp?.proposals).toHaveLength(1)
    expect(visitData.followUp?.proposals?.[0]).toMatchObject({
      id: 'prop-1',
      fromName: 'Sam',
      proposedTopic: 'Lesson 5 review',
      note: 'Traffic on Thursday',
      status: 'pending',
    })

    const address = {
      spaceId: SPACE_ID,
      epoch: 1,
      recordId: visitRecordId(visit.id),
      deleted: false,
      stamp: 1700000200000,
    }
    const blob = sealContactRecord(
      SPACE_KEY,
      address,
      { kind: 'visit', data: visitData },
      NONCE
    )
    const opened = openContactRecord(SPACE_KEY, address, blob)

    expect(opened).toEqual({
      kind: 'visit',
      visitId: 'visit-1',
      deleted: false,
      data: visitData,
    })
  })

  it('produces member records that vouch for space keys via keyTrust.ownRecordVouches', () => {
    const member = deriveSpaceMember(ROOT_SEED_A, SPACE_ID)
    const memberData = buildMemberRecordData({
      spaceId: SPACE_ID,
      epoch: 1,
      spaceKey: SPACE_KEY,
      checkKey: member.checkKey,
      name: 'Levi',
      inboxId: 'inbox-owner',
      color: '#3B82F6',
      joinedAt: 1700000000000,
    })

    const address = {
      spaceId: SPACE_ID,
      epoch: 1,
      recordId: memberRecordId(member.memberId),
      deleted: false,
      stamp: 1700000000000,
    }
    const blob = sealContactRecord(
      SPACE_KEY,
      address,
      { kind: 'member', data: memberData },
      NONCE
    )

    expect(
      ownRecordVouches(
        SPACE_ID,
        {
          recordId: address.recordId,
          epoch: 1,
          stamp: address.stamp,
          deleted: false,
          blob,
        },
        SPACE_KEY,
        { memberId: member.memberId, checkKey: member.checkKey }
      )
    ).toBe(true)

    const opened = openContactRecord(SPACE_KEY, address, blob)
    expect(opened).toEqual({
      kind: 'member',
      memberId: member.memberId,
      deleted: false,
      data: memberData,
    })
  })

  it('preserves local personal contact & visit fields and isolates ownCredit for solo vs co-visits', () => {
    const memberA = deriveSpaceMember(ROOT_SEED_A, SPACE_ID)
    const memberB = deriveSpaceMember(ROOT_SEED_B, SPACE_ID)

    const existingContact = makeContact({
      isFavorite: true,
      dismissedUntil: new Date('2026-12-01T00:00:00.000Z'),
      dismissedNotificationId: 'local-dismiss',
      shared: {
        spaceId: SPACE_ID,
        ownerMemberId: memberA.memberId,
        myMemberId: memberB.memberId,
        role: 'guest',
        members: [],
        pendingInvites: [],
        alertsEnabled: true,
        alertOnVisits: true,
        alertOnFollowUps: false,
      },
    })

    const existingVisit = makeVisit({
      id: 'v-solo-a',
      followUp: {
        date: new Date('2026-06-17T15:00:00.000Z'),
        notifyMe: true,
        notifications: [
          { id: 'my-local-notif', date: new Date('2026-06-17T14:00:00.000Z') },
        ],
        reminderOffsetMinutes: 45,
        autoReschedule: true,
      },
    })

    const remoteCore = serializeContactCore(
      makeContact({ name: 'Maria Garcia (Updated)', isFavorite: false })
    )

    const soloByA = serializeVisitRecord(
      makeVisit({
        id: 'v-solo-a',
        authorMemberId: memberA.memberId,
        authorName: 'Alice',
        coVisitors: [],
      })
    )
    const coVisitWithB = serializeVisitRecord(
      makeVisit({
        id: 'v-co-ab',
        authorMemberId: memberA.memberId,
        authorName: 'Alice',
        coVisitors: [{ memberId: memberB.memberId, name: 'Bob' }],
      })
    )
    const soloByB = serializeVisitRecord(
      makeVisit({
        id: 'v-solo-b',
        authorMemberId: memberB.memberId,
        authorName: 'Bob',
        coVisitors: [],
      })
    )

    const memberRecords = new Map<string, ContactMemberRecordData>([
      [
        memberA.memberId,
        buildMemberRecordData({
          spaceId: SPACE_ID,
          epoch: 1,
          spaceKey: SPACE_KEY,
          checkKey: memberA.checkKey,
          name: 'Alice',
          inboxId: 'inbox-a',
          joinedAt: 1000,
        }),
      ],
      [
        memberB.memberId,
        buildMemberRecordData({
          spaceId: SPACE_ID,
          epoch: 1,
          spaceKey: SPACE_KEY,
          checkKey: memberB.checkKey,
          name: 'Bob',
          inboxId: 'inbox-b',
          joinedAt: 2000,
        }),
      ],
    ])

    const projected = projectSharedContact({
      spaceId: SPACE_ID,
      myMemberId: memberB.memberId,
      ownerId: memberA.memberId,
      spaceMembers: [
        { memberId: memberA.memberId, dhPub: memberA.dhPub, joinedAt: 1000 },
        { memberId: memberB.memberId, dhPub: memberB.dhPub, joinedAt: 2000 },
      ],
      spaceInvites: [],
      pendingTransfer: {
        transferId: 'TRANSFER_ID_0000000001',
        fromOwnerId: memberA.memberId,
        targetMemberId: memberB.memberId,
        createdAt: 3000,
        expiresAt: 9999999999999,
      },
      core: remoteCore,
      coreStamp: 5000,
      visitRecords: [
        { visitId: 'v-solo-a', deleted: false, stamp: 5001, data: soloByA },
        { visitId: 'v-co-ab', deleted: false, stamp: 5002, data: coVisitWithB },
        { visitId: 'v-solo-b', deleted: false, stamp: 5003, data: soloByB },
        { visitId: 'v-deleted', deleted: true, stamp: 5004 },
      ],
      memberRecords,
      existingContact,
      existingVisits: [existingVisit],
      now: 6000,
    })

    expect(projected.contact?.name).toBe('Maria Garcia (Updated)')
    expect(projected.contact?.isFavorite).toBe(true)
    expect(projected.contact?.dismissedNotificationId).toBe('local-dismiss')
    expect(projected.contact?.shared?.role).toBe('guest')
    expect(projected.contact?.shared?.alertsEnabled).toBe(true)
    expect(projected.contact?.shared?.alertOnFollowUps).toBe(false)
    expect(projected.contact?.shared?.pendingTransfer).toMatchObject({
      transferId: 'TRANSFER_ID_0000000001',
      targetMemberId: memberB.memberId,
      targetInboxId: 'inbox-b',
      targetName: 'Bob',
    })

    const byId = new Map(projected.visits.map((v) => [v.id, v]))
    expect(byId.get('v-solo-a')?.ownCredit).toBe(false)
    expect(byId.get('v-co-ab')?.ownCredit).toBe(true)
    expect(byId.get('v-solo-b')?.ownCredit).toBe(true)

    const vSoloA = byId.get('v-solo-a')!
    expect(vSoloA.followUp?.notifyMe).toBe(true)
    expect(vSoloA.followUp?.reminderOffsetMinutes).toBe(45)
    expect(vSoloA.followUp?.notifications).toHaveLength(1)
    expect(vSoloA.followUp?.autoReschedule).toBe(true)
    expect(vSoloA.followUp?.leadMemberId).toBe('buddy-member')
    expect(vSoloA.followUp?.proposals?.[0].proposedDate).toBeInstanceOf(Date)
    expect(vSoloA.followUp?.proposals?.[0].status).toBe('pending')

    expect(projected.deletedVisitIds).toEqual(['v-deleted'])
  })

  it('isolates scope=followUp child spaces with zero past history and preserves completion state', () => {
    const owner = deriveSpaceMember(ROOT_SEED_A, SPACE_ID)
    const guest = deriveSpaceMember(ROOT_SEED_B, SPACE_ID)

    const core = serializeContactCore(makeContact(), [], {
      scope: 'followUp',
      anchorVisitId: 'v-anchor',
      completionState: 'done',
      completedByName: 'Alex Rivera',
      completedAt: 1700000900000,
    })

    const anchorVisit = serializeVisitRecord(
      makeVisit({
        id: 'v-anchor',
        authorMemberId: owner.memberId,
        authorName: 'Alex Rivera',
        note: '',
      })
    )
    const leakedHistoricalVisit = serializeVisitRecord(
      makeVisit({
        id: 'v-history-secret',
        authorMemberId: owner.memberId,
        authorName: 'Alex Rivera',
        note: 'Private past note',
        followUp: undefined,
      })
    )

    const ownerJoinedAt = new Date('2026-06-01T00:00:00.000Z').getTime()
    const guestJoinedAt = new Date('2026-06-12T00:00:00.000Z').getTime()

    const memberRecords = new Map<string, ContactMemberRecordData>([
      [
        owner.memberId,
        buildMemberRecordData({
          spaceId: SPACE_ID,
          epoch: 1,
          spaceKey: SPACE_KEY,
          checkKey: owner.checkKey,
          name: 'Alex Rivera',
          inboxId: 'inbox-owner',
          joinedAt: ownerJoinedAt,
        }),
      ],
      [
        guest.memberId,
        buildMemberRecordData({
          spaceId: SPACE_ID,
          epoch: 1,
          spaceKey: SPACE_KEY,
          checkKey: guest.checkKey,
          name: 'Sam Chen',
          inboxId: 'inbox-guest',
          joinedAt: guestJoinedAt,
        }),
      ],
    ])

    const projected = projectSharedContact({
      spaceId: SPACE_ID,
      myMemberId: guest.memberId,
      ownerId: owner.memberId,
      spaceMembers: [
        {
          memberId: owner.memberId,
          dhPub: owner.dhPub,
          joinedAt: ownerJoinedAt,
        },
        {
          memberId: guest.memberId,
          dhPub: guest.dhPub,
          joinedAt: guestJoinedAt,
        },
      ],
      spaceInvites: [],
      core,
      coreStamp: 5000,
      visitRecords: [
        { visitId: 'v-anchor', deleted: false, stamp: 5001, data: anchorVisit },
        {
          visitId: 'v-history-secret',
          deleted: false,
          stamp: 5002,
          data: leakedHistoricalVisit,
        },
      ],
      memberRecords,
      now: 6000,
    })

    expect(projected.contact?.shared?.scope).toBe('followUp')
    expect(projected.contact?.shared?.completionState).toBe('done')
    expect(projected.contact?.shared?.completedByName).toBe('Alex Rivera')
    expect(projected.visits.map((v) => v.id)).toEqual(['v-anchor'])
    expect(projected.deletedVisitIds).toContain('v-history-secret')
  })

  it('enforces o.policy channel/history/notes gating and o.mod owner moderation on rich-text notes', () => {
    const owner = deriveSpaceMember(ROOT_SEED_A, SPACE_ID)
    const guest = deriveSpaceMember(ROOT_SEED_B, SPACE_ID)

    const { noteDoc: boldDoc } = richTextFromDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Read ' },
            { type: 'text', text: 'Psalm 83:18', marks: [{ type: 'bold' }] },
          ],
        },
      ],
    })

    const { noteDoc: moderatedDoc } = richTextFromDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Read ' },
            { type: 'text', text: 'Psalm 83:18', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' together' },
          ],
        },
      ],
    })

    const policyAddress = {
      spaceId: SPACE_ID,
      epoch: 1,
      recordId: POLICY_RECORD_ID,
      deleted: false,
      stamp: 1700000300000,
    }
    const policyBlob = sealContactRecord(
      SPACE_KEY,
      policyAddress,
      {
        kind: 'policy',
        data: {
          defaults: { ...DEFAULT_CONTACT_ACCESS },
          overrides: {
            [guest.memberId]: {
              contactChannels: false,
              historyNotes: false,
            },
          },
        },
      },
      NONCE
    )
    const openedPolicy = openContactRecord(SPACE_KEY, policyAddress, policyBlob)
    expect(openedPolicy.kind).toBe('policy')

    const noteAddress = {
      spaceId: SPACE_ID,
      epoch: 1,
      recordId: noteEntryRecordId(guest.memberId, 'note-1'),
      deleted: false,
      stamp: 1700000400000,
    }
    const noteBlob = sealContactRecord(
      SPACE_KEY,
      noteAddress,
      {
        kind: 'note',
        data: {
          id: 'note-1',
          visitId: 'v-open',
          authorMemberId: guest.memberId,
          authorInboxId: 'inbox-guest',
          authorName: 'Sam Chen',
          note: 'Read Psalm 83:18',
          noteDoc: boldDoc,
          createdAt: 1700000400000,
          updatedAt: 1700000400000,
        },
      },
      NONCE
    )
    const openedNote = openContactRecord(SPACE_KEY, noteAddress, noteBlob)
    expect(openedNote.kind).toBe('note')

    const modAddress = {
      spaceId: SPACE_ID,
      epoch: 1,
      recordId: MODERATION_RECORD_ID,
      deleted: false,
      stamp: 1700000500000,
    }
    const modBlob = sealContactRecord(
      SPACE_KEY,
      modAddress,
      {
        kind: 'moderation',
        data: {
          deletedVisitIds: ['v-moderated-away'],
          deletedNoteIds: ['note-deleted'],
          noteEdits: {
            'note-1': {
              note: 'Read Psalm 83:18 together',
              noteDoc: moderatedDoc,
              editedByName: 'Alex Rivera',
              updatedAt: 1700000500000,
            },
          },
        },
      },
      NONCE
    )
    const openedMod = openContactRecord(SPACE_KEY, modAddress, modBlob)
    expect(openedMod.kind).toBe('moderation')

    const pastVisit = serializeVisitRecord(
      makeVisit({
        id: 'v-past',
        authorMemberId: owner.memberId,
        authorName: 'Alex Rivera',
        note: 'Confidential past note',
        followUp: undefined,
      })
    )
    const openVisit = serializeVisitRecord(
      makeVisit({
        id: 'v-open',
        authorMemberId: owner.memberId,
        authorName: 'Alex Rivera',
        note: 'Initial study note',
      })
    )
    const moderatedVisit = serializeVisitRecord(
      makeVisit({
        id: 'v-moderated-away',
        authorMemberId: guest.memberId,
        authorName: 'Sam Chen',
        followUp: undefined,
      })
    )

    const ownerJoinedAt = new Date('2026-06-01T00:00:00.000Z').getTime()
    const guestJoinedAt = new Date('2026-06-12T00:00:00.000Z').getTime()

    const memberRecords = new Map<string, ContactMemberRecordData>([
      [
        owner.memberId,
        buildMemberRecordData({
          spaceId: SPACE_ID,
          epoch: 1,
          spaceKey: SPACE_KEY,
          checkKey: owner.checkKey,
          name: 'Alex Rivera',
          inboxId: 'inbox-owner',
          joinedAt: ownerJoinedAt,
        }),
      ],
      [
        guest.memberId,
        buildMemberRecordData({
          spaceId: SPACE_ID,
          epoch: 1,
          spaceKey: SPACE_KEY,
          checkKey: guest.checkKey,
          name: 'Sam Chen',
          inboxId: 'inbox-guest',
          joinedAt: guestJoinedAt,
        }),
      ],
    ])

    const projected = projectSharedContact({
      spaceId: SPACE_ID,
      myMemberId: guest.memberId,
      ownerId: owner.memberId,
      spaceMembers: [
        {
          memberId: owner.memberId,
          dhPub: owner.dhPub,
          joinedAt: ownerJoinedAt,
        },
        {
          memberId: guest.memberId,
          dhPub: guest.dhPub,
          joinedAt: guestJoinedAt,
        },
      ],
      spaceInvites: [],
      core: serializeContactCore(makeContact()),
      coreStamp: 5000,
      policy: openedPolicy.kind === 'policy' ? openedPolicy.data : undefined,
      moderation: openedMod.kind === 'moderation' ? openedMod.data : undefined,
      visitRecords: [
        { visitId: 'v-past', deleted: false, stamp: 5001, data: pastVisit },
        { visitId: 'v-open', deleted: false, stamp: 5002, data: openVisit },
        {
          visitId: 'v-moderated-away',
          deleted: false,
          stamp: 5003,
          data: moderatedVisit,
        },
      ],
      noteRecords: [
        {
          noteId: 'note-1',
          authorMemberId: guest.memberId,
          deleted: false,
          stamp: 5004,
          data: openedNote.kind === 'note' ? openedNote.data : undefined,
        },
        {
          noteId: 'note-deleted',
          authorMemberId: guest.memberId,
          deleted: false,
          stamp: 5005,
          data: {
            id: 'note-deleted',
            visitId: 'v-open',
            authorMemberId: guest.memberId,
            authorName: 'Sam Chen',
            note: 'Should be removed by owner',
            noteDoc: boldDoc,
            createdAt: 1700000401000,
            updatedAt: 1700000401000,
          },
        },
      ],
      buddyColorsByInboxId: new Map([['inbox-guest', '#10B981']]),
      memberRecords,
      now: 6000,
    })

    expect(projected.contact?.phone).toBeUndefined()
    expect(projected.contact?.email).toBeUndefined()
    expect(projected.contact?.shared?.myEffectiveAccess?.contactChannels).toBe(
      false
    )
    expect(projected.contact?.shared?.myEffectiveAccess?.historyNotes).toBe(
      false
    )

    const byId = new Map(projected.visits.map((v) => [v.id, v]))
    expect(byId.get('v-past')?.note).toBe('')
    expect(byId.has('v-moderated-away')).toBe(false)
    expect(projected.deletedVisitIds).toContain('v-moderated-away')

    const openEntries = byId.get('v-open')?.noteEntries ?? []
    expect(openEntries).toHaveLength(1)
    expect(openEntries[0]).toMatchObject({
      id: 'note-1',
      authorName: 'Sam Chen',
      authorColor: '#10B981',
      note: 'Read Psalm 83:18 together',
      noteDoc: moderatedDoc,
      editedByName: 'Alex Rivera',
    })
  })

  it('merges private and shared notes cleanly, keeps private notes out of space records, and formats access summaries', () => {
    const doc = richTextFromDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Private gate code: 4412' }],
        },
      ],
    })

    const contact = makeContact({
      shared: {
        spaceId: SPACE_ID,
        ownerMemberId: 'mem-alex',
        myMemberId: 'mem-alex',
        role: 'owner',
        members: [
          {
            memberId: 'mem-alex',
            inboxId: 'inbox-alex',
            name: 'Alex Rivera',
            role: 'owner',
            joinedAt: 100,
          },
          {
            memberId: 'mem-sam',
            inboxId: 'inbox-sam',
            name: 'Sam Chen',
            role: 'guest',
            joinedAt: 200,
          },
        ],
        pendingInvites: [],
      },
    })

    const visit = makeVisit({
      noteEntries: [
        {
          id: 'shared-1',
          visitId: 'visit-1',
          authorMemberId: 'mem-sam',
          authorInboxId: 'inbox-sam',
          authorName: 'Sam Chen',
          note: 'Shared note from Sam',
          noteDoc: doc.noteDoc,
          createdAt: 1500,
          updatedAt: 1500,
        },
      ],
    })

    const merged = buildContactNoteItems({
      contact,
      visits: [visit],
      privateNotes: [
        {
          id: 'priv-1',
          contactId: contact.id,
          visitId: visit.id,
          note: doc.note ?? 'Private gate code: 4412',
          noteDoc: doc.noteDoc,
          createdAt: 2000,
          updatedAt: 2000,
        },
      ],
      followUpChildSpaces: {},
      myInboxId: 'inbox-alex',
      myName: 'Alex Rivera',
    })

    expect(merged.totalCount).toBe(2)
    expect(merged.privateCount).toBe(1)
    expect(merged.sharedCount).toBe(1)
    expect(merged.notes[0]).toMatchObject({
      id: 'priv-1',
      visibility: 'private',
      isMine: true,
      accessNames: [],
    })
    expect(merged.notes[1]).toMatchObject({
      id: 'shared-1',
      visibility: 'shared',
      isMine: false,
      canModerate: true,
      accessNames: ['Sam Chen'],
    })

    const serializedVisit = serializeVisitRecord(visit)
    expect(JSON.stringify(serializedVisit)).not.toContain('4412')

    expect(formatNoteAccessWho([])).toBe('')
    expect(formatNoteAccessWho(['Sam Chen'])).toBe('Sam')
    expect(
      formatNoteAccessWho([
        'Sam Chen',
        'Maya Lin',
        'Noah Patel',
        'Elena Torres',
        'David Kim',
      ])
    ).toBe('Sam +4')
  })
})

describe('live contact refresh', () => {
  const note = {
    id: 'same-entry',
    visitId: 'visit-1',
    authorMemberId: 'm1',
    authorName: 'Sam',
    ...richTextFromDoc({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Bring a brochure' }],
        },
      ],
    }),
    createdAt: 10,
    updatedAt: 10,
  }
  const base = {
    spaceId: SPACE_ID,
    myMemberId: 'm2',
    ownerId: 'm1',
    spaceMembers: [],
    spaceInvites: [],
    core: serializeContactCore(makeContact()),
    memberRecords: new Map(),
  }

  it('clears removed fields when a refresh patches an existing visit', () => {
    const local = makeVisit({
      noteEntries: [note],
      noteDoc: note.noteDoc,
      notAtHome: true,
    })
    const data = serializeVisitRecord(
      makeVisit({
        note: undefined,
        followUp: undefined,
        customFields: undefined,
        notAtHome: undefined,
      })
    )
    const { visits } = projectSharedContact({
      ...base,
      existingVisits: [local],
      visitRecords: [{ visitId: local.id, deleted: false, stamp: 5, data }],
    })
    const patched = { ...local, ...visits[0] }
    expect(patched.noteEntries).toBeUndefined()
    expect(patched.note).toBeUndefined()
    expect(patched.noteDoc).toBeUndefined()
    expect(patched.followUp).toBeUndefined()
    expect(patched.notAtHome).toBeUndefined()
    expect(patched.customFields).toBeUndefined()
  })

  it('does not resurrect a deleted follow-up from its summary', () => {
    const core = serializeContactCore(makeContact(), undefined, {
      scope: 'followUp',
      anchorVisitId: 'visit-1',
      plannedDate: new Date(),
    })
    const { visits } = projectSharedContact({
      ...base,
      core,
      visitRecords: [{ visitId: 'visit-1', deleted: true, stamp: 5 }],
    })
    expect(visits).toEqual([])
  })

  it('counts a note carried to the completed visit once, without merging different notes with the same text', () => {
    const result = buildContactNoteItems({
      contact: makeContact(),
      visits: [
        makeVisit({ noteEntries: [note] }),
        makeVisit({
          id: 'visit-2',
          noteEntries: [{ ...note, visitId: 'visit-2' }],
        }),
      ],
      privateNotes: [{ ...note, contactId: 'contact-1', id: 'other-id' }],
      followUpChildSpaces: {},
      myInboxId: null,
      myName: 'You',
    })
    expect(result.totalCount).toBe(2)
    expect(result.sharedCount).toBe(1)
  })

  it('clears a removed access override instead of inheriting the previous permission', () => {
    const existingContact = makeContact({
      shared: {
        spaceId: SPACE_ID,
        myMemberId: 'm2',
        ownerMemberId: 'm1',
        role: 'guest',
        members: [],
        pendingInvites: [],
        accessOverrides: { m2: { contactChannels: true } },
      },
    })
    const { contact } = projectSharedContact({
      ...base,
      existingContact,
      visitRecords: [],
      policy: {
        defaults: { ...DEFAULT_CONTACT_ACCESS, contactChannels: false },
      },
    })
    expect(contact?.phone).toBeUndefined()
    expect(contact?.shared?.accessOverrides).toBeUndefined()
  })
})
