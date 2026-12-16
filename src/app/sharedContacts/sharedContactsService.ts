import { getRandomBytes, randomUUID } from 'expo-crypto'
import { Platform } from 'react-native'
import apis from '@/constants/apis'
import getTheme from '@/constants/theme'
import { deviceAccountKey } from '@/lib/accountKey'
import { useUpdateRequired } from '@/lib/appUpdate/updateRequired'
import { fromB64u, toB64u } from '@/lib/bytes'
import { isLabOn } from '@/lib/labs'
import type { LiveSignal } from '@/lib/liveSignal'
import i18n from '@/lib/locales'
import { logger } from '@/lib/logger'
import { combineDateAndStartTime, localDayKey } from '@/lib/normalizeDate'
import { richTextFromDoc, richTextFromPlainText } from '@/lib/richText/notes'
import { withScopedOverride } from '@/lib/scopedSettings'
import { accountSessions, peekAccountKey } from '@/lib/serverAccount'
import {
  createSpacesClient,
  isSpaceError,
  SPACE_LIMITS,
  SpaceError,
  type SpaceMemberAuth,
  type SpaceMemberEntry,
  type SpacePutRecord,
  type SpaceSyncPage,
  type SpaceWireRecord,
} from '@/lib/sharedSpaces/client'
import {
  deriveSpaceMember,
  joinVerifier,
  memberOwnsKey,
  memberTag,
  newSpaceId,
  newSpaceKey,
  unwrapSpaceKey,
  wrapSpaceKey,
  type SpaceMemberKeys,
} from '@/lib/sharedSpaces/crypto'
import { deviceSpaceKeyring } from '@/lib/sharedSpaces/deviceKeyring'
import { openLink, verifyCandidate } from '@/lib/sharedSpaces/keyTrust'
import { createSpaceLive } from '@/lib/sharedSpaces/live'
import {
  epochOfKeysRecord,
  keysRecordData,
  keysRecordId,
} from '@/lib/sharedSpaces/records'
import { syncTimestamp } from '@/lib/syncClock'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import { useProfile } from '@/stores/profile'
import {
  contactInviteKey,
  contactTransferKey,
  useSharedContactsStore,
} from '@/stores/sharedContactsStore'
import { toast } from '@/stores/toasts'
import type { SharedContactsActions } from '@/contexts/sharedContacts'
import {
  type Address,
  type Contact,
  type ContactAccessSettings,
  type ContactShareScope,
  DEFAULT_CONTACT_ACCESS,
  type SharedContactInvite,
  type SharedContactMember,
  type SharedContactMeta,
} from '@/types/contact'
import type { CustomFieldDefinition } from '@/types/customField'
import type { RichText } from '@/types/richText'
import type {
  FollowUpProposal,
  NoteVisibility,
  PrivateContactNote,
  Visit,
  VisitCoVisitor,
  VisitNoteEntry,
} from '@/types/visit'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { BUDDY_SLOT_COLOR_COUNT } from '@/features/buddies/lib/buddyColors'
import {
  buddyDisplayName,
  currentBuddyAvatar,
  shrinkGuestAvatar,
} from '@/features/buddies/lib/buddyProfile'
import type { CustomRelayEvent } from '@/features/buddies/lib/engine'
import {
  contactCancelEventSchema,
  contactInviteEventSchema,
  contactReplyEventSchema,
  contactTransferEventSchema,
  contactTransferReplyEventSchema,
  followUpGuestCancelEventSchema,
  followUpProposalEventSchema,
  followUpProposalReplyEventSchema,
} from '@/features/buddies/lib/schemas'
import { followUpShareKey } from '@/features/buddies/lib/shares'
import { incomingShareKey } from '@/features/buddies/lib/state'
import { useBuddiesSession } from '@/features/buddies/stores/buddiesSession'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { isKeyChangeMigrating } from '@/app/account/keyChange/status'
import { createCarProfile } from '@/app/sharedCars/carProfile'
import {
  buildMemberRecordData,
  CONTACT_CORE_RECORD_ID,
  type ContactCoreRecordData,
  type ContactInviteRecordData,
  type ContactMemberRecordData,
  type ContactModerationRecordData,
  type ContactPolicyRecordData,
  inviteRecordId,
  memberRecordId,
  MODERATION_RECORD_ID,
  noteEntryRecordId,
  openContactRecord,
  type OpenedNoteEntry,
  type OpenedVisitEntry,
  POLICY_RECORD_ID,
  projectSharedContact,
  resolveNoteEntries,
  sealContactRecord,
  serializeContactCore,
  serializeVisitRecord,
  type SharedVisitNoteRecordData,
  visitRecordId,
} from '@/app/sharedContacts/contactRecords'

type SpaceCache = {
  hasHydrated: boolean
  core: { data: ContactCoreRecordData; stamp: number } | null
  visitRecords: Map<string, OpenedVisitEntry>
  noteRecords: Map<string, OpenedNoteEntry>
  policy: ContactPolicyRecordData | null
  moderation: ContactModerationRecordData | null
  memberRecords: Map<string, ContactMemberRecordData>
  inviteRecords: Map<string, ContactInviteRecordData>
  sealedKeyRecords: Map<string, SpaceWireRecord>
  ownMemberRecords: Map<string, SpaceWireRecord>
  unreadRecords: SpaceWireRecord[]
}

const SUPPORTS_HEADER_WEBSOCKET = Platform.select({
  web: false,
  default: true,
})

const WEB_POLL_INTERVAL_MS = 30_000

const darkColors = getTheme('dark').colors
const BUDDY_PALETTE = [
  darkColors.info,
  darkColors.purple,
  darkColors.orange,
  darkColors.pink,
  darkColors.teal,
]

function buddyColorsMap(): Map<string, string> {
  const map = new Map<string, string>()
  for (const b of useBuddies.getState().buddies) {
    const color =
      b.color ?? BUDDY_PALETTE[b.colorIndex % BUDDY_SLOT_COLOR_COUNT]
    map.set(b.inboxId, color)
  }
  return map
}

const profileProvider = createCarProfile({
  cardName: () =>
    buddiesEngine.ownCardName() || useProfile.getState().name.trim() || 'Buddy',
  inboxId: () => useBuddies.getState().registeredInboxId,
  sharesPhoto: () => useBuddies.getState().sharing.photo,
  avatar: currentBuddyAvatar,
  shrink: shrinkGuestAvatar,
})

async function ensureAccountKey(): Promise<Uint8Array> {
  const existing = await peekAccountKey()
  if (existing) return existing
  await accountSessions.ready()
  const afterReady = await peekAccountKey()
  if (afterReady) return afterReady
  try {
    const created = await deviceAccountKey.getOrCreate()
    return fromB64u(created)
  } catch {
    throw new SpaceError('unauthorized', 401)
  }
}

const spacesClient = createSpacesClient({
  baseUrl: apis.spaces,
  authorize: async (run, { signal }) => {
    const accountKey = await ensureAccountKey()
    return accountSessions.withSession(run, { accountKey, signal })
  },
})

const spaceCaches = new Map<string, SpaceCache>()
const syncInFlight = new Map<string, Promise<boolean>>()
const liveSockets = new Map<string, LiveSignal>()
const unsentVisitIds = new Set<string>()
let webPollTimer: ReturnType<typeof setInterval> | null = null
let applyingRemoteCount = 0

function withApplyingRemote<T>(work: () => T): T {
  applyingRemoteCount += 1
  try {
    return work()
  } finally {
    applyingRemoteCount -= 1
  }
}

function getSpaceCache(spaceId: string): SpaceCache {
  let cache = spaceCaches.get(spaceId)
  if (!cache) {
    cache = {
      hasHydrated: false,
      core: null,
      visitRecords: new Map(),
      noteRecords: new Map(),
      policy: null,
      moderation: null,
      memberRecords: new Map(),
      inviteRecords: new Map(),
      sealedKeyRecords: new Map(),
      ownMemberRecords: new Map(),
      unreadRecords: [],
    }
    spaceCaches.set(spaceId, cache)
  }
  return cache
}

function authOf(member: SpaceMemberKeys): SpaceMemberAuth {
  return {
    spaceId: member.spaceId,
    memberId: member.memberId,
    token: member.token,
  }
}

async function deriveMember(spaceId: string): Promise<SpaceMemberKeys> {
  const rootSeed = await ensureAccountKey()
  return deriveSpaceMember(rootSeed, spaceId)
}

function wrapTo(
  spaceKey: Uint8Array,
  dhPub: string,
  address: { spaceId: string; epoch: number; memberId: string }
): string {
  return wrapSpaceKey(spaceKey, dhPub, address, {
    ephemeral: getRandomBytes(32),
    nonce: getRandomBytes(24),
  })
}

async function currentSpaceKey(
  spaceId: string
): Promise<{ epoch: number; key: Uint8Array } | null> {
  await deviceSpaceKeyring.ready()
  const syncedEpoch =
    useSharedContactsStore.getState().spaceSync[spaceId]?.epoch
  if (syncedEpoch !== undefined) {
    const key = deviceSpaceKeyring.key(spaceId, syncedEpoch)
    if (key) return { epoch: syncedEpoch, key }
  }
  const [newest] = deviceSpaceKeyring.epochs(spaceId)
  if (newest !== undefined) {
    const key = deviceSpaceKeyring.key(spaceId, newest)
    if (key) return { epoch: newest, key }
  }
  return null
}

function findContactBySpaceId(spaceId: string): Contact | undefined {
  return useContacts
    .getState()
    .contacts.find((c) => c.shared?.spaceId === spaceId)
}

function findChildSpaceForContact(contactId: string, visitId?: string) {
  const all = Object.values(
    useSharedContactsStore.getState().followUpChildSpaces
  )
  if (visitId) {
    const exact = all.find(
      (m) => m.contactId === contactId && m.visitId === visitId
    )
    if (exact) return exact
  }
  return all.find(
    (m) => m.contactId === contactId && m.completionState !== 'done'
  )
}

function contactVisits(contactId: string): Visit[] {
  return useConversations
    .getState()
    .conversations.filter((v) => v.contact.id === contactId)
}

function findActiveFollowUpVisit(
  contactId: string,
  preferredVisitId?: string
): Visit | undefined {
  const visits = contactVisits(contactId)
  if (preferredVisitId) {
    const exact = visits.find((v) => v.id === preferredVisitId && v.followUp)
    if (exact) return exact
  }
  const open = visits
    .filter((v) => v.followUp && !v.followUp.dismissed)
    .sort(
      (a, b) =>
        new Date(a.followUp!.date).getTime() -
        new Date(b.followUp!.date).getTime()
    )
  return open[0]
}

function contactSummaryMetrics(contactId: string) {
  const visits = contactVisits(contactId)
  const now = Date.now()
  return {
    visitCount: visits.length,
    hasUpcomingFollowUp: visits.some(
      (v) =>
        v.followUp &&
        !v.followUp.dismissed &&
        new Date(v.followUp.date).getTime() > now
    ),
    isBibleStudy: visits.some((v) => v.isBibleStudy),
  }
}

function formatNamesList(names: string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} & ${names[1]}`
  return `${names[0]}, ${names[1]} +${names.length - 2}`
}

function formatAddressSummary(address?: Address): string | undefined {
  if (!address) return undefined
  const parts = [address.line1, address.city, address.state]
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p))
  if (parts.length === 0) return undefined
  return parts.join(', ').slice(0, 160)
}

function resolveBuddyName(inboxId: string, fallback = 'Buddy'): string {
  const buddy = useBuddies.getState().buddies.find((b) => b.inboxId === inboxId)
  return buddy ? buddyDisplayName(buddy) : fallback
}

async function getMyProfile(): Promise<{
  name: string
  inboxId: string
  avatar?: string
}> {
  try {
    return await profileProvider()
  } catch {
    const inboxId = useBuddies.getState().registeredInboxId ?? ''
    const name =
      buddiesEngine.ownCardName() ||
      useProfile.getState().name.trim() ||
      'Buddy'
    return { name, inboxId }
  }
}

function errorLabel(error: unknown): string {
  if (isSpaceError(error)) return error.code
  if (error instanceof Error) return error.message || error.name
  return 'unknown'
}

function canRunNetwork(): boolean {
  return (
    isLabOn('sharedContacts') &&
    accountSessions.snapshot() !== null &&
    !useUpdateRequired.getState().required &&
    !isKeyChangeMigrating()
  )
}

function closeLiveSocket(spaceId: string) {
  const live = liveSockets.get(spaceId)
  if (!live) return
  live.stop()
  liveSockets.delete(spaceId)
}

function handleSpaceGone(spaceId: string) {
  closeLiveSocket(spaceId)
  const childMeta =
    useSharedContactsStore.getState().followUpChildSpaces[spaceId]
  if (childMeta) {
    spaceCaches.delete(spaceId)
    deviceSpaceKeyring.forget(spaceId)
    useSharedContactsStore.getState().forgetSpaceSync(spaceId)
    useSharedContactsStore.getState().forgetFollowUpChildSpace(spaceId)
    return
  }

  const contact = findContactBySpaceId(spaceId)
  spaceCaches.delete(spaceId)
  deviceSpaceKeyring.forget(spaceId)
  useSharedContactsStore.getState().forgetSpaceSync(spaceId)

  if (!contact) return

  const ownerName =
    contact.shared?.members.find((m) => m.role === 'owner')?.name ?? 'Buddy'

  withApplyingRemote(() => {
    const visits = contactVisits(contact.id)
    for (const visit of visits) {
      if (unsentVisitIds.has(visit.id)) continue
      useConversations.getState().deleteConversation(visit.id)
    }
    useContacts.getState().deleteContact(contact.id)
  })

  toast.info(
    i18n.t('sharedContacts.removedToast', {
      owner: ownerName,
      contact: contact.name,
    })
  )
}

async function putRecords(
  member: SpaceMemberKeys,
  buildBatch: (epoch: number, spaceKey: Uint8Array) => SpacePutRecord[],
  initialEpoch: number,
  initialKey: Uint8Array
): Promise<{ seq: number } | null> {
  const runPut = async (epoch: number, key: Uint8Array) => {
    const records = buildBatch(epoch, key)
    if (records.length === 0) return null
    let lastSeq = 0
    for (let i = 0; i < records.length; i += SPACE_LIMITS.putRecords) {
      const chunk = records.slice(i, i + SPACE_LIMITS.putRecords)
      const res = await spacesClient.put(authOf(member), chunk)
      lastSeq = Math.max(lastSeq, res.seq)
    }
    return { seq: lastSeq }
  }

  try {
    return await runPut(initialEpoch, initialKey)
  } catch (error) {
    if (isSpaceError(error, 'gone')) {
      handleSpaceGone(member.spaceId)
      return null
    }
    if (isSpaceError(error, 'stale_key')) {
      const synced = await syncSpace(member.spaceId)
      if (!synced) return null
      const refreshed = await currentSpaceKey(member.spaceId)
      if (!refreshed) return null
      return await runPut(refreshed.epoch, refreshed.key)
    }
    throw error
  }
}

function buildPolicyDataForContact(contact?: Contact): ContactPolicyRecordData {
  const store = useSharedContactsStore.getState()
  const defaults: ContactAccessSettings = {
    ...DEFAULT_CONTACT_ACCESS,
    ...(contact?.shared?.accessDefaults ?? store.contactAccessDefaults),
  }
  const overrides: Record<string, Partial<ContactAccessSettings>> = {
    ...(contact?.shared?.accessOverrides ?? {}),
  }
  for (const m of contact?.shared?.members ?? []) {
    if (m.role === 'owner' || !m.inboxId) continue
    if (overrides[m.memberId]) continue
    const buddyOverride = store.buddyContactAccessOverrides[m.inboxId]
    if (buddyOverride && Object.keys(buddyOverride).length > 0) {
      overrides[m.memberId] = { ...buddyOverride }
    }
  }
  return {
    defaults,
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
  }
}

async function ensureContactSpace(contactId: string): Promise<{
  spaceId: string
  member: SpaceMemberKeys
  epoch: number
  spaceKey: Uint8Array
} | null> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact) return null

  await deviceSpaceKeyring.ready()

  if (contact.shared && contact.shared.scope !== 'followUp') {
    if (contact.shared.role !== 'owner') return null
    const spaceId = contact.shared.spaceId
    const member = await deriveMember(spaceId)
    let keyInfo = await currentSpaceKey(spaceId)
    if (!keyInfo) {
      await syncSpace(spaceId)
      keyInfo = await currentSpaceKey(spaceId)
    }
    if (!keyInfo) return null
    return {
      spaceId,
      member,
      epoch: keyInfo.epoch,
      spaceKey: keyInfo.key,
    }
  }

  const myProf = await getMyProfile()
  const spaceId = newSpaceId(getRandomBytes)
  const spaceKey = newSpaceKey(getRandomBytes)
  const member = await deriveMember(spaceId)
  const epoch = 1
  const wrap = wrapTo(spaceKey, member.dhPub, {
    spaceId,
    epoch,
    memberId: member.memberId,
  })

  const { seq, joinedAt } = await spacesClient.create({
    spaceId,
    memberId: member.memberId,
    dhPub: member.dhPub,
    tokenHash: member.tokenHash,
    wrap,
  })

  deviceSpaceKeyring.trust(spaceId, epoch, spaceKey)

  const existingVisits = contactVisits(contactId)
  const normalizedVisits: Visit[] = existingVisits.map((visit) => ({
    ...visit,
    authorMemberId: visit.authorMemberId ?? member.memberId,
    authorInboxId: visit.authorInboxId ?? myProf.inboxId,
    authorName: visit.authorName ?? myProf.name,
    ownCredit: visit.ownCredit ?? true,
  }))

  const memberRecord = buildMemberRecordData({
    spaceId,
    epoch,
    spaceKey,
    checkKey: member.checkKey,
    name: myProf.name,
    inboxId: myProf.inboxId,
    avatar: myProf.avatar,
    joinedAt,
  })

  const coreData = serializeContactCore(
    contact,
    useContacts.getState().customFieldDefs,
    { scope: 'contact' }
  )
  const policyData = buildPolicyDataForContact()

  const putResult = await putRecords(
    member,
    (ep, key) => {
      const batch: SpacePutRecord[] = []
      const coreStamp = syncTimestamp(contact.updatedAt)
      batch.push({
        recordId: CONTACT_CORE_RECORD_ID,
        epoch: ep,
        stamp: coreStamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: CONTACT_CORE_RECORD_ID,
            deleted: false,
            stamp: coreStamp,
          },
          { kind: 'contact', data: coreData },
          getRandomBytes(24)
        ),
      })

      const policyStamp = syncTimestamp()
      batch.push({
        recordId: POLICY_RECORD_ID,
        epoch: ep,
        stamp: policyStamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: POLICY_RECORD_ID,
            deleted: false,
            stamp: policyStamp,
          },
          { kind: 'policy', data: policyData },
          getRandomBytes(24)
        ),
      })

      const memberStamp = syncTimestamp()
      batch.push({
        recordId: memberRecordId(member.memberId),
        epoch: ep,
        stamp: memberStamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: memberRecordId(member.memberId),
            deleted: false,
            stamp: memberStamp,
          },
          { kind: 'member', data: memberRecord },
          getRandomBytes(24)
        ),
      })

      for (const visit of normalizedVisits) {
        const visitStamp = syncTimestamp(visit.updatedAt)
        const vId = visitRecordId(visit.id)
        batch.push({
          recordId: vId,
          epoch: ep,
          stamp: visitStamp,
          blob: sealContactRecord(
            key,
            {
              spaceId,
              epoch: ep,
              recordId: vId,
              deleted: false,
              stamp: visitStamp,
            },
            { kind: 'visit', data: serializeVisitRecord(visit) },
            getRandomBytes(24)
          ),
        })

        for (const entry of visit.noteEntries ?? []) {
          const authorId = entry.authorMemberId || member.memberId
          const recId = noteEntryRecordId(authorId, entry.id)
          const noteStamp = syncTimestamp(entry.updatedAt)
          batch.push({
            recordId: recId,
            epoch: ep,
            stamp: noteStamp,
            blob: sealContactRecord(
              key,
              {
                spaceId,
                epoch: ep,
                recordId: recId,
                deleted: false,
                stamp: noteStamp,
              },
              {
                kind: 'note',
                data: {
                  ...entry,
                  authorMemberId: authorId,
                },
              },
              getRandomBytes(24)
            ),
          })
        }
      }

      return batch
    },
    epoch,
    spaceKey
  )

  const now = Date.now()
  const sharedMeta: SharedContactMeta = {
    spaceId,
    ownerMemberId: member.memberId,
    myMemberId: member.memberId,
    role: 'owner',
    scope: 'contact',
    accessDefaults: policyData.defaults,
    myEffectiveAccess: {
      history: true,
      historyNotes: true,
      logVisits: true,
      followUps: true,
      followUpChanges: 'edit',
      contactChannels: true,
    },
    members: [
      {
        memberId: member.memberId,
        inboxId: myProf.inboxId,
        name: myProf.name,
        ...(myProf.avatar ? { avatar: myProf.avatar } : {}),
        joinedAt,
        role: 'owner',
      },
    ],
    pendingInvites: [],
    alertsEnabled: true,
    alertOnVisits: true,
    alertOnFollowUps: true,
    lastSyncedAt: now,
  }

  const cache = getSpaceCache(spaceId)
  cache.hasHydrated = true
  cache.core = { data: coreData, stamp: now }
  cache.policy = policyData
  cache.memberRecords.set(member.memberId, memberRecord)

  withApplyingRemote(() => {
    useContacts.getState().updateContact({
      id: contact.id,
      shared: sharedMeta,
    })
    for (const visit of normalizedVisits) {
      useConversations.getState().updateConversation({
        id: visit.id,
        authorMemberId: visit.authorMemberId,
        authorInboxId: visit.authorInboxId,
        authorName: visit.authorName,
        ownCredit: visit.ownCredit,
      })
    }
  })

  useSharedContactsStore.getState().updateSpaceSync(spaceId, {
    seq: putResult?.seq ?? seq,
    epoch,
    rekeyNeeded: false,
    lastSyncedAt: now,
  })

  return { spaceId, member, epoch, spaceKey }
}

async function ensureFollowUpChildSpace(
  contactId: string,
  preferredVisitId?: string
): Promise<{
  spaceId: string
  visitId: string
  member: SpaceMemberKeys
  epoch: number
  spaceKey: Uint8Array
} | null> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact) return null
  const anchorVisit = findActiveFollowUpVisit(contactId, preferredVisitId)
  if (!anchorVisit?.followUp) return null

  await deviceSpaceKeyring.ready()

  const existing = findChildSpaceForContact(contactId, anchorVisit.id)
  if (existing) {
    const member = await deriveMember(existing.spaceId)
    let keyInfo = await currentSpaceKey(existing.spaceId)
    if (!keyInfo) {
      await syncSpace(existing.spaceId)
      keyInfo = await currentSpaceKey(existing.spaceId)
    }
    if (keyInfo) {
      return {
        spaceId: existing.spaceId,
        visitId: existing.visitId,
        member,
        epoch: keyInfo.epoch,
        spaceKey: keyInfo.key,
      }
    }
  }

  const myProf = await getMyProfile()
  const spaceId = newSpaceId(getRandomBytes)
  const spaceKey = newSpaceKey(getRandomBytes)
  const member = await deriveMember(spaceId)
  const epoch = 1
  const wrap = wrapTo(spaceKey, member.dhPub, {
    spaceId,
    epoch,
    memberId: member.memberId,
  })

  const { seq, joinedAt } = await spacesClient.create({
    spaceId,
    memberId: member.memberId,
    dhPub: member.dhPub,
    tokenHash: member.tokenHash,
    wrap,
  })

  deviceSpaceKeyring.trust(spaceId, epoch, spaceKey)

  const accessDefaults = useSharedContactsStore.getState().contactAccessDefaults
  const coreData = serializeContactCore(contact, undefined, {
    scope: 'followUp',
    anchorVisitId: anchorVisit.id,
    plannedDate: anchorVisit.followUp.date,
    topic: anchorVisit.followUp.topic,
    isBibleStudy: anchorVisit.isBibleStudy,
    completionState: 'open',
    includeChannels: accessDefaults.contactChannels,
  })

  const memberRecord = buildMemberRecordData({
    spaceId,
    epoch,
    spaceKey,
    checkKey: member.checkKey,
    name: myProf.name,
    inboxId: myProf.inboxId,
    avatar: myProf.avatar,
    joinedAt,
  })

  const sanitizedAnchorVisit = serializeVisitRecord(
    {
      ...anchorVisit,
      authorMemberId: member.memberId,
      authorInboxId: myProf.inboxId,
      authorName: myProf.name,
    },
    { omitVisitNotes: true }
  )

  const putResult = await putRecords(
    member,
    (ep, key) => {
      const batch: SpacePutRecord[] = []
      const coreStamp = syncTimestamp()
      batch.push({
        recordId: CONTACT_CORE_RECORD_ID,
        epoch: ep,
        stamp: coreStamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: CONTACT_CORE_RECORD_ID,
            deleted: false,
            stamp: coreStamp,
          },
          { kind: 'contact', data: coreData },
          getRandomBytes(24)
        ),
      })

      const memberStamp = syncTimestamp()
      batch.push({
        recordId: memberRecordId(member.memberId),
        epoch: ep,
        stamp: memberStamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: memberRecordId(member.memberId),
            deleted: false,
            stamp: memberStamp,
          },
          { kind: 'member', data: memberRecord },
          getRandomBytes(24)
        ),
      })

      const visitStamp = syncTimestamp(anchorVisit.updatedAt)
      const vId = visitRecordId(anchorVisit.id)
      batch.push({
        recordId: vId,
        epoch: ep,
        stamp: visitStamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: vId,
            deleted: false,
            stamp: visitStamp,
          },
          { kind: 'visit', data: sanitizedAnchorVisit },
          getRandomBytes(24)
        ),
      })

      for (const entry of anchorVisit.noteEntries ?? []) {
        const authorId = entry.authorMemberId || member.memberId
        const recId = noteEntryRecordId(authorId, entry.id)
        const noteStamp = syncTimestamp(entry.updatedAt)
        batch.push({
          recordId: recId,
          epoch: ep,
          stamp: noteStamp,
          blob: sealContactRecord(
            key,
            {
              spaceId,
              epoch: ep,
              recordId: recId,
              deleted: false,
              stamp: noteStamp,
            },
            {
              kind: 'note',
              data: {
                ...entry,
                authorMemberId: authorId,
              },
            },
            getRandomBytes(24)
          ),
        })
      }

      return batch
    },
    epoch,
    spaceKey
  )

  const now = Date.now()
  const cache = getSpaceCache(spaceId)
  cache.hasHydrated = true
  cache.core = { data: coreData, stamp: now }
  cache.memberRecords.set(member.memberId, memberRecord)
  cache.visitRecords.set(anchorVisit.id, {
    visitId: anchorVisit.id,
    deleted: false,
    stamp: now,
    data: sanitizedAnchorVisit,
  })

  const ownerMember: SharedContactMember = {
    memberId: member.memberId,
    inboxId: myProf.inboxId,
    name: myProf.name,
    ...(myProf.avatar ? { avatar: myProf.avatar } : {}),
    joinedAt,
    role: 'owner',
  }

  useSharedContactsStore.getState().upsertFollowUpChildSpace({
    spaceId,
    contactId,
    visitId: anchorVisit.id,
    createdAt: now,
    completionState: 'open',
    members: [ownerMember],
    pendingInvites: [],
  })

  useSharedContactsStore.getState().updateSpaceSync(spaceId, {
    seq: putResult?.seq ?? seq,
    epoch,
    rekeyNeeded: false,
    lastSyncedAt: now,
  })

  return {
    spaceId,
    visitId: anchorVisit.id,
    member,
    epoch,
    spaceKey,
  }
}

function rebuildKeyChainFromCache(spaceId: string, cache: SpaceCache) {
  let learned = true
  while (learned) {
    learned = false
    for (const wire of cache.sealedKeyRecords.values()) {
      const targetEpoch = epochOfKeysRecord(wire.recordId)
      if (targetEpoch === null) continue
      if (deviceSpaceKeyring.key(spaceId, targetEpoch - 1)) continue
      const opener = deviceSpaceKeyring.key(spaceId, wire.epoch)
      if (!opener) continue
      const prev = openLink(spaceId, wire, opener)
      if (
        prev &&
        deviceSpaceKeyring.trust(spaceId, prev.epoch, prev.key) === 'new'
      )
        learned = true
    }
  }
}

async function rekeySpace(
  spaceId: string,
  member: SpaceMemberKeys,
  currentEpoch: number,
  spaceMembers: readonly SpaceMemberEntry[]
): Promise<boolean> {
  const currentKey = deviceSpaceKeyring.key(spaceId, currentEpoch)
  if (!currentKey) return false

  for (const entry of spaceMembers) {
    if (!memberOwnsKey(spaceId, entry.memberId, entry.dhPub)) {
      logger.warn(
        `[sharedContacts] rekey skipped: unverified member key ${entry.memberId}`
      )
      return false
    }
  }

  const nextEpoch = currentEpoch + 1
  const nextKey = newSpaceKey(getRandomBytes)
  const wraps = spaceMembers.map((entry) => ({
    memberId: entry.memberId,
    wrap: wrapTo(
      nextKey,
      entry.memberId === member.memberId ? member.dhPub : entry.dhPub,
      { spaceId, epoch: nextEpoch, memberId: entry.memberId }
    ),
  }))

  const recordId = keysRecordId(nextEpoch)
  const stamp = syncTimestamp()
  const blob = sealContactRecord(
    nextKey,
    { spaceId, epoch: nextEpoch, recordId, deleted: false, stamp },
    { kind: 'keys', data: keysRecordData(currentKey) },
    getRandomBytes(24)
  )

  try {
    const res = await spacesClient.rekey(authOf(member), {
      epoch: nextEpoch,
      wraps,
      link: { stamp, blob },
    })
    deviceSpaceKeyring.trust(spaceId, nextEpoch, nextKey)
    const cache = getSpaceCache(spaceId)
    cache.sealedKeyRecords.set(recordId, {
      recordId,
      epoch: nextEpoch,
      stamp,
      deleted: false,
      blob,
      seq: res.seq,
    })
    useSharedContactsStore.getState().updateSpaceSync(spaceId, {
      seq: res.seq,
      epoch: nextEpoch,
      rekeyNeeded: false,
      lastSyncedAt: Date.now(),
    })
    return true
  } catch (error) {
    if (isSpaceError(error, 'gone')) {
      handleSpaceGone(spaceId)
      return false
    }
    logger.warn(`[sharedContacts] rekey failed: ${errorLabel(error)}`)
    return false
  }
}

async function publishOwnMemberRecord(
  spaceId: string,
  member: SpaceMemberKeys,
  epoch: number,
  spaceKey: Uint8Array,
  options?: { joinedAt?: number; formerOwner?: boolean }
) {
  const myProf = await getMyProfile()
  const joinedAt = options?.joinedAt ?? Date.now()
  const record = buildMemberRecordData({
    spaceId,
    epoch,
    spaceKey,
    checkKey: member.checkKey,
    name: myProf.name,
    inboxId: myProf.inboxId,
    avatar: myProf.avatar,
    joinedAt,
    formerOwner: options?.formerOwner,
  })

  const recordId = memberRecordId(member.memberId)
  const stamp = syncTimestamp()
  await putRecords(
    member,
    (ep, key) => {
      const data =
        ep === epoch
          ? record
          : buildMemberRecordData({
              spaceId,
              epoch,
              spaceKey: key,
              checkKey: member.checkKey,
              name: myProf.name,
              inboxId: myProf.inboxId,
              avatar: myProf.avatar,
              joinedAt,
              formerOwner: options?.formerOwner,
            })
      return [
        {
          recordId,
          epoch: ep,
          stamp,
          blob: sealContactRecord(
            key,
            { spaceId, epoch: ep, recordId, deleted: false, stamp },
            { kind: 'member', data },
            getRandomBytes(24)
          ),
        },
      ]
    },
    epoch,
    spaceKey
  )

  getSpaceCache(spaceId).memberRecords.set(member.memberId, record)
}

async function runSyncSpace(spaceId: string): Promise<boolean> {
  await deviceSpaceKeyring.ready()

  let member: SpaceMemberKeys
  try {
    member = await deriveMember(spaceId)
  } catch (error) {
    logger.warn(`[sharedContacts] deriveMember failed: ${errorLabel(error)}`)
    return false
  }

  const childMeta =
    useSharedContactsStore.getState().followUpChildSpaces[spaceId]
  const existingContact = findContactBySpaceId(spaceId)
  const cache = getSpaceCache(spaceId)
  const storedSync = useSharedContactsStore.getState().spaceSync[spaceId]
  const since =
    !cache.hasHydrated || (!existingContact && !childMeta)
      ? 0
      : (storedSync?.seq ?? 0)

  const incomingWire: SpaceWireRecord[] = []
  let lastPage: SpaceSyncPage | null = null

  try {
    lastPage = await spacesClient.syncFrom(authOf(member), since, (page) => {
      for (const rec of page.records) {
        incomingWire.push(rec)
        if (epochOfKeysRecord(rec.recordId) !== null && !rec.deleted) {
          cache.sealedKeyRecords.set(rec.recordId, rec)
        }
        if (rec.recordId === memberRecordId(member.memberId) && !rec.deleted) {
          cache.ownMemberRecords.set(`${rec.epoch}:${rec.seq}`, rec)
        }
      }
    })
  } catch (error) {
    if (isSpaceError(error, 'gone')) {
      handleSpaceGone(spaceId)
      return false
    }
    logger.warn(`[sharedContacts] syncSpace failed: ${errorLabel(error)}`)
    return false
  }

  if (!lastPage) return false

  if (!deviceSpaceKeyring.key(spaceId, lastPage.epoch) && lastPage.wrap) {
    try {
      const candidateKey = unwrapSpaceKey(lastPage.wrap, member, {
        spaceId,
        epoch: lastPage.epoch,
        memberId: member.memberId,
      })
      const verdict = verifyCandidate({
        spaceId,
        candidate: { epoch: lastPage.epoch, key: candidateKey },
        trusted: (epoch) => deviceSpaceKeyring.key(spaceId, epoch),
        links: [...cache.sealedKeyRecords.values()],
        own: [...cache.ownMemberRecords.values()],
        member,
      })
      if (verdict.status === 'trusted') {
        for (const learned of verdict.keys) {
          deviceSpaceKeyring.trust(spaceId, learned.epoch, learned.key)
        }
        deviceSpaceKeyring.trust(spaceId, lastPage.epoch, candidateKey)
      } else if (verdict.status === 'mismatch') {
        logger.warn(
          `[sharedContacts] key mismatch on space ${spaceId} epoch ${verdict.epoch}`
        )
      } else if (deviceSpaceKeyring.epochs(spaceId).length === 0) {
        deviceSpaceKeyring.trust(spaceId, lastPage.epoch, candidateKey)
      }
    } catch (error) {
      logger.warn(`[sharedContacts] unwrap failed: ${errorLabel(error)}`)
    }
  }

  rebuildKeyChainFromCache(spaceId, cache)

  const recordsToOpen = [...cache.unreadRecords, ...incomingWire].sort(
    (a, b) => a.seq - b.seq
  )

  const stillUnread: SpaceWireRecord[] = []

  for (const wire of recordsToOpen) {
    const key = deviceSpaceKeyring.key(spaceId, wire.epoch)
    if (!key) {
      stillUnread.push(wire)
      continue
    }
    try {
      const opened = openContactRecord(
        key,
        {
          spaceId,
          epoch: wire.epoch,
          recordId: wire.recordId,
          deleted: wire.deleted,
          stamp: wire.stamp,
        },
        wire.blob
      )
      switch (opened.kind) {
        case 'contact':
          if (!opened.deleted && opened.data) {
            cache.core = { data: opened.data, stamp: wire.stamp }
          }
          break
        case 'policy':
          cache.policy = opened.deleted ? null : (opened.data ?? null)
          break
        case 'moderation':
          cache.moderation = opened.deleted ? null : (opened.data ?? null)
          break
        case 'visit':
          cache.visitRecords.set(opened.visitId, {
            visitId: opened.visitId,
            deleted: opened.deleted,
            stamp: wire.stamp,
            data: opened.data,
          })
          break
        case 'note':
          cache.noteRecords.set(opened.noteId, {
            noteId: opened.noteId,
            authorMemberId: opened.authorMemberId,
            deleted: opened.deleted,
            stamp: wire.stamp,
            data: opened.data,
          })
          break
        case 'member':
          if (opened.deleted) cache.memberRecords.delete(opened.memberId)
          else if (opened.data)
            cache.memberRecords.set(opened.memberId, opened.data)
          break
        case 'invite':
          if (opened.deleted) cache.inviteRecords.delete(opened.inviteId)
          else if (opened.data)
            cache.inviteRecords.set(opened.inviteId, opened.data)
          break
        case 'keys':
          if (!opened.deleted && opened.prevKey) {
            deviceSpaceKeyring.trust(spaceId, opened.epoch - 1, opened.prevKey)
          }
          break
        case 'unknown':
          break
      }
    } catch (error) {
      logger.warn(
        `[sharedContacts] open record ${wire.recordId} failed: ${errorLabel(error)}`
      )
    }
  }

  cache.unreadRecords = stillUnread
  cache.hasHydrated = true

  const currentKey = deviceSpaceKeyring.key(spaceId, lastPage.epoch)
  const myServerEntry = lastPage.members.find(
    (m) => m.memberId === member.memberId
  )
  if (
    currentKey &&
    !cache.memberRecords.has(member.memberId) &&
    myServerEntry
  ) {
    void publishOwnMemberRecord(spaceId, member, lastPage.epoch, currentKey, {
      joinedAt: myServerEntry.joinedAt,
    }).catch((error: unknown) =>
      logger.warn(
        `[sharedContacts] publish member failed: ${errorLabel(error)}`
      )
    )
  }

  const now = Date.now()
  const colorsMap = buddyColorsMap()

  if (childMeta) {
    const childMembers: SharedContactMember[] = lastPage.members.map(
      (entry) => {
        const rec = cache.memberRecords.get(entry.memberId)
        const inboxId = rec?.inboxId
        const color =
          (inboxId ? colorsMap.get(inboxId) : undefined) ?? rec?.color
        return {
          memberId: entry.memberId,
          ...(inboxId ? { inboxId } : {}),
          name: rec?.name ?? 'Buddy',
          ...(color ? { color } : {}),
          ...(rec?.avatar ? { avatar: rec.avatar } : {}),
          joinedAt: entry.joinedAt,
          role: entry.memberId === lastPage!.ownerId ? 'owner' : 'guest',
        }
      }
    )
    const childInvites: SharedContactInvite[] = lastPage.invites
      .filter((inv) => inv.expiresAt > now)
      .map((inv) => {
        const rec = cache.inviteRecords.get(inv.inviteId)
        const inboxId = rec?.inboxId ?? ''
        const color = inboxId ? colorsMap.get(inboxId) : undefined
        return {
          inviteId: inv.inviteId,
          inboxId,
          name: rec?.name ?? 'Buddy',
          ...(color ? { color } : {}),
          createdAt: rec?.createdAt ?? now,
          expiresAt: inv.expiresAt,
        }
      })

    const resolvedNotes = resolveNoteEntries(
      [...cache.noteRecords.values()],
      cache.moderation,
      colorsMap
    )
    const anchorNotes = resolvedNotes.get(childMeta.visitId) ?? []
    const childVisitRec = cache.visitRecords.get(childMeta.visitId)
    const remoteProposals = childVisitRec?.data?.followUp?.proposals

    withApplyingRemote(() => {
      const localVisit = useConversations
        .getState()
        .conversations.find((v) => v.id === childMeta.visitId)
      if (localVisit) {
        let nextFollowUp = localVisit.followUp
        if (nextFollowUp && remoteProposals && remoteProposals.length > 0) {
          const existingById = new Map(
            (nextFollowUp.proposals ?? []).map((p) => [p.id, p])
          )
          for (const rp of remoteProposals) {
            if (!existingById.has(rp.id)) {
              existingById.set(rp.id, {
                id: rp.id,
                fromInboxId: rp.fromInboxId,
                ...(rp.fromMemberId ? { fromMemberId: rp.fromMemberId } : {}),
                fromName: rp.fromName,
                proposedDate: new Date(rp.proposedDate),
                ...(rp.proposedTopic
                  ? { proposedTopic: rp.proposedTopic }
                  : {}),
                ...(rp.note ? { note: rp.note } : {}),
                createdAt: rp.createdAt,
                status: rp.status,
              })
            }
          }
          nextFollowUp = {
            ...nextFollowUp,
            proposals: [...existingById.values()],
          }
        }
        useConversations.getState().updateConversation({
          id: localVisit.id,
          noteEntries: anchorNotes,
          ...(nextFollowUp ? { followUp: nextFollowUp } : {}),
        })
      }
    })

    useSharedContactsStore.getState().upsertFollowUpChildSpace({
      ...childMeta,
      completionState:
        cache.core?.data.completionState ?? childMeta.completionState,
      members: childMembers,
      pendingInvites: childInvites,
    })

    useSharedContactsStore.getState().updateSpaceSync(spaceId, {
      seq: lastPage.cursor,
      epoch: lastPage.epoch,
      rekeyNeeded: lastPage.rekeyNeeded,
      lastSyncedAt: now,
    })

    if (lastPage.rekeyNeeded && lastPage.ownerId === member.memberId) {
      await rekeySpace(spaceId, member, lastPage.epoch, lastPage.members)
    }
    return true
  }

  const wasOwner = existingContact?.shared?.role === 'owner'
  const isNowOwner = lastPage.ownerId === member.memberId
  const transferredAway = wasOwner && !isNowOwner
  const newOwnerRec = cache.memberRecords.get(lastPage.ownerId)
  const newOwnerName =
    newOwnerRec?.name ??
    existingContact?.shared?.members.find(
      (m) => m.memberId === lastPage.ownerId
    )?.name ??
    'Buddy'

  const existingVisits = existingContact
    ? contactVisits(existingContact.id)
    : []
  const rawCoreId = cache.core?.data.id
  const idTakenLocally = Boolean(
    !existingContact &&
      rawCoreId &&
      useContacts
        .getState()
        .contacts.some(
          (c) => c.id === rawCoreId && c.shared?.spaceId !== spaceId
        )
  )
  const resolvedLocalContactId =
    existingContact?.id ?? (idTakenLocally ? `shared-${spaceId}` : undefined)
  const projected = projectSharedContact({
    spaceId,
    myMemberId: member.memberId,
    ownerId: lastPage.ownerId,
    spaceMembers: lastPage.members,
    spaceInvites: lastPage.invites,
    pendingTransfer: lastPage.pendingTransfer,
    core: cache.core?.data ?? null,
    coreStamp: cache.core?.stamp,
    visitRecords: [...cache.visitRecords.values()],
    noteRecords: [...cache.noteRecords.values()],
    policy: cache.policy,
    moderation: cache.moderation,
    memberRecords: cache.memberRecords,
    inviteRecords: cache.inviteRecords,
    buddyColorsByInboxId: colorsMap,
    existingContact,
    existingVisits,
    localContactId: resolvedLocalContactId,
    now,
  })

  if (transferredAway && projected.contact?.shared) {
    projected.contact.shared.needsTransferDisposition = true
    projected.contact.shared.newOwnerName = newOwnerName
    if (projected.contactPatch?.shared) {
      projected.contactPatch.shared.needsTransferDisposition = true
      projected.contactPatch.shared.newOwnerName = newOwnerName
    }
  }

  withApplyingRemote(() => {
    if (projected.customFieldDefs.length > 0) {
      const defs: CustomFieldDefinition[] = projected.customFieldDefs.map(
        (d, index) => ({
          id: d.id,
          label: d.label,
          ...(d.type ? { type: d.type } : {}),
          order: index,
          createdAt: now,
          updatedAt: now,
        })
      )
      useContacts.getState().mergeIncomingCustomFieldDefs(defs)
    }

    if (projected.contact) {
      if (existingContact) {
        useContacts
          .getState()
          .updateContact(projected.contactPatch ?? projected.contact)
      } else {
        useContacts.getState().addContact(projected.contact)
      }
    }

    const existingVisitIds = new Set(
      useConversations.getState().conversations.map((v) => v.id)
    )
    const visitsToUpdate: typeof projected.visits = []
    const visitsToAdd: typeof projected.visits = []
    for (const visit of projected.visits) {
      if (existingVisitIds.has(visit.id)) {
        visitsToUpdate.push(visit)
      } else {
        visitsToAdd.push(visit)
        existingVisitIds.add(visit.id)
      }
    }
    if (visitsToUpdate.length > 0) {
      useConversations.getState().updateConversations(visitsToUpdate)
    }
    if (visitsToAdd.length > 0) {
      useConversations.getState().addConversations(visitsToAdd)
    }

    const visitIdsToDelete = projected.deletedVisitIds.filter((id) =>
      existingVisitIds.has(id)
    )
    if (visitIdsToDelete.length > 0) {
      useConversations.getState().deleteConversations(visitIdsToDelete)
    }
  })

  if (transferredAway) {
    useSharedContactsStore.getState().addNotification({
      id: `transfer-disposition:${spaceId}:${lastPage.ownerId}`,
      kind: 'transfer.completed_disposition',
      fromInboxId: newOwnerRec?.inboxId ?? '',
      fromName: newOwnerName,
      contactId: projected.contact?.id ?? existingContact?.id,
      contactName: projected.contact?.name ?? existingContact?.name ?? '',
      spaceId,
      at: now,
    })
  }

  useSharedContactsStore.getState().updateSpaceSync(spaceId, {
    seq: lastPage.cursor,
    epoch: lastPage.epoch,
    rekeyNeeded: lastPage.rekeyNeeded,
    lastSyncedAt: now,
  })

  if (lastPage.rekeyNeeded && lastPage.ownerId === member.memberId) {
    await rekeySpace(spaceId, member, lastPage.epoch, lastPage.members)
  }

  return true
}

function syncSpace(spaceId: string): Promise<boolean> {
  const existing = syncInFlight.get(spaceId)
  if (existing) return existing
  const promise = runSyncSpace(spaceId).finally(() => {
    if (syncInFlight.get(spaceId) === promise) {
      syncInFlight.delete(spaceId)
    }
  })
  syncInFlight.set(spaceId, promise)
  return promise
}

async function syncAll(): Promise<void> {
  if (!canRunNetwork()) return
  const contactSpaceIds = useContacts
    .getState()
    .contacts.map((c) => c.shared?.spaceId)
    .filter((id): id is string => Boolean(id))
  const childSpaceIds = Object.keys(
    useSharedContactsStore.getState().followUpChildSpaces
  )
  const spaceIds = Array.from(new Set([...contactSpaceIds, ...childSpaceIds]))
  await Promise.allSettled(spaceIds.map((id) => syncSpace(id)))
}

async function shareContact(
  contactId: string,
  buddyInboxIds: string[],
  options?: { scope?: ContactShareScope; visitId?: string }
): Promise<boolean> {
  if (usePreferences.getState().dataProtectionMode) {
    toast.info(i18n.t('sharedContacts.dataProtectionNote'))
    return false
  }
  if (
    !useBuddiesSession.getState().running ||
    !useBuddies.getState().registeredInboxId
  ) {
    toast.error(i18n.t('sharedContacts.needsBuddies'))
    return false
  }

  const uniqueInboxIds = Array.from(new Set(buddyInboxIds))
  const activeBuddies = useBuddies
    .getState()
    .buddies.filter(
      (b) => b.status === 'active' && uniqueInboxIds.includes(b.inboxId)
    )
  if (activeBuddies.length === 0) return false

  const requestedScope = options?.scope ?? 'contact'

  if (requestedScope === 'followUp') {
    try {
      const contact = useContacts
        .getState()
        .contacts.find((c) => c.id === contactId)
      if (!contact) return false
      const child = await ensureFollowUpChildSpace(contactId, options?.visitId)
      if (!child) return false

      const childMeta =
        useSharedContactsStore.getState().followUpChildSpaces[child.spaceId]
      const anchorVisit = useConversations
        .getState()
        .conversations.find((v) => v.id === child.visitId)
      const now = Date.now()
      const existingMemberInboxes = new Set(
        (childMeta?.members ?? [])
          .map((m) => m.inboxId)
          .filter((id): id is string => Boolean(id))
      )
      const existingInviteInboxes = new Set(
        (childMeta?.pendingInvites ?? [])
          .filter((inv) => inv.expiresAt > now)
          .map((inv) => inv.inboxId)
      )

      const targets = activeBuddies.filter(
        (b) =>
          !existingMemberInboxes.has(b.inboxId) &&
          !existingInviteInboxes.has(b.inboxId)
      )
      if (targets.length === 0) return true

      const colorsMap = buddyColorsMap()
      const expiresAt = now + SPACE_LIMITS.inviteLifetimeMs
      const inviteEntries: {
        inviteId: string
        recordData: ContactInviteRecordData
        pending: SharedContactInvite
      }[] = []
      const invitedNames: string[] = []

      for (const buddy of targets) {
        const inviteId = newSpaceId(getRandomBytes)
        const joinSecretBytes = getRandomBytes(32)
        const joinSecret = toB64u(joinSecretBytes)
        const verifier = joinVerifier(joinSecretBytes)
        const buddyName = buddyDisplayName(buddy)

        await spacesClient.createInvite(authOf(child.member), {
          inviteId,
          joinVerifier: verifier,
          expiresAt,
          epoch: child.epoch,
        })

        const recordData: ContactInviteRecordData = {
          invitedBy: child.member.memberId,
          inboxId: buddy.inboxId,
          name: buddyName,
          tag: memberTag(child.spaceId, buddy.inboxId),
          createdAt: now,
          expiresAt,
        }

        inviteEntries.push({
          inviteId,
          recordData,
          pending: {
            inviteId,
            inboxId: buddy.inboxId,
            name: buddyName,
            color: colorsMap.get(buddy.inboxId),
            createdAt: now,
            expiresAt,
          },
        })

        await buddiesEngine.sendCustomEvent(buddy.inboxId, 'contact.invite', {
          v: 1,
          spaceId: child.spaceId,
          inviteId,
          joinSecret,
          epoch: child.epoch,
          key: toB64u(child.spaceKey),
          contactName: contact.name,
          scope: 'followUp',
          ...(anchorVisit?.followUp?.date
            ? {
                plannedDate: new Date(anchorVisit.followUp.date).toISOString(),
              }
            : {}),
          ...(anchorVisit?.followUp?.topic
            ? { topic: anchorVisit.followUp.topic.slice(0, 160) }
            : {}),
          visitCount: 0,
          hasUpcomingFollowUp: true,
          isBibleStudy: Boolean(anchorVisit?.isBibleStudy),
          people: childMeta?.members?.length ?? 1,
          expiresAt,
        })

        invitedNames.push(buddyName)
      }

      if (inviteEntries.length > 0) {
        await putRecords(
          child.member,
          (ep, key) =>
            inviteEntries.map(({ inviteId, recordData }) => {
              const stamp = syncTimestamp()
              const recordId = inviteRecordId(inviteId)
              return {
                recordId,
                epoch: ep,
                stamp,
                blob: sealContactRecord(
                  key,
                  {
                    spaceId: child.spaceId,
                    epoch: ep,
                    recordId,
                    deleted: false,
                    stamp,
                  },
                  { kind: 'invite', data: recordData },
                  getRandomBytes(24)
                ),
              }
            }),
          child.epoch,
          child.spaceKey
        )

        const cache = getSpaceCache(child.spaceId)
        for (const entry of inviteEntries) {
          cache.inviteRecords.set(entry.inviteId, entry.recordData)
        }

        const latestChild =
          useSharedContactsStore.getState().followUpChildSpaces[child.spaceId]
        if (latestChild) {
          useSharedContactsStore.getState().upsertFollowUpChildSpace({
            ...latestChild,
            pendingInvites: [
              ...(latestChild.pendingInvites ?? []),
              ...inviteEntries.map((e) => e.pending),
            ],
          })
        }
      }

      startLiveSockets()
      toast.success(
        i18n.t('sharedContacts.sharedFollowUpToast', {
          names: formatNamesList(invitedNames),
        })
      )
      return true
    } catch (error) {
      logger.warn(
        `[sharedContacts] shareContact(followUp) failed: ${errorLabel(error)}`
      )
      return false
    }
  }

  try {
    const space = await ensureContactSpace(contactId)
    if (!space) return false

    const contact = useContacts
      .getState()
      .contacts.find((c) => c.id === contactId)
    if (!contact?.shared) return false

    const now = Date.now()
    const existingMemberInboxes = new Set(
      contact.shared.members
        .map((m) => m.inboxId)
        .filter((id): id is string => Boolean(id))
    )
    const existingInviteInboxes = new Set(
      contact.shared.pendingInvites
        .filter((inv) => !inv.isTransfer && inv.expiresAt > now)
        .map((inv) => inv.inboxId)
    )

    const targets = activeBuddies.filter(
      (b) =>
        !existingMemberInboxes.has(b.inboxId) &&
        !existingInviteInboxes.has(b.inboxId)
    )
    if (targets.length === 0) return true

    const colorsMap = buddyColorsMap()
    const metrics = contactSummaryMetrics(contactId)
    const people = contact.shared.members.length
    const expiresAt = now + SPACE_LIMITS.inviteLifetimeMs
    const inviteEntries: {
      inviteId: string
      recordData: ContactInviteRecordData
      pending: SharedContactInvite
    }[] = []
    const invitedNames: string[] = []

    for (const buddy of targets) {
      const inviteId = newSpaceId(getRandomBytes)
      const joinSecretBytes = getRandomBytes(32)
      const joinSecret = toB64u(joinSecretBytes)
      const verifier = joinVerifier(joinSecretBytes)
      const buddyName = buddyDisplayName(buddy)

      await spacesClient.createInvite(authOf(space.member), {
        inviteId,
        joinVerifier: verifier,
        expiresAt,
        epoch: space.epoch,
      })

      const recordData: ContactInviteRecordData = {
        invitedBy: space.member.memberId,
        inboxId: buddy.inboxId,
        name: buddyName,
        tag: memberTag(space.spaceId, buddy.inboxId),
        createdAt: now,
        expiresAt,
      }

      inviteEntries.push({
        inviteId,
        recordData,
        pending: {
          inviteId,
          inboxId: buddy.inboxId,
          name: buddyName,
          color: colorsMap.get(buddy.inboxId),
          createdAt: now,
          expiresAt,
        },
      })

      await buddiesEngine.sendCustomEvent(buddy.inboxId, 'contact.invite', {
        v: 1,
        spaceId: space.spaceId,
        inviteId,
        joinSecret,
        epoch: space.epoch,
        key: toB64u(space.spaceKey),
        contactName: contact.name,
        scope: 'contact',
        visitCount: metrics.visitCount,
        hasUpcomingFollowUp: metrics.hasUpcomingFollowUp,
        isBibleStudy: metrics.isBibleStudy,
        people,
        expiresAt,
      })

      invitedNames.push(buddyName)
    }

    if (inviteEntries.length > 0) {
      await putRecords(
        space.member,
        (ep, key) =>
          inviteEntries.map(({ inviteId, recordData }) => {
            const stamp = syncTimestamp()
            const recordId = inviteRecordId(inviteId)
            return {
              recordId,
              epoch: ep,
              stamp,
              blob: sealContactRecord(
                key,
                {
                  spaceId: space.spaceId,
                  epoch: ep,
                  recordId,
                  deleted: false,
                  stamp,
                },
                { kind: 'invite', data: recordData },
                getRandomBytes(24)
              ),
            }
          }),
        space.epoch,
        space.spaceKey
      )

      const cache = getSpaceCache(space.spaceId)
      for (const entry of inviteEntries) {
        cache.inviteRecords.set(entry.inviteId, entry.recordData)
      }

      withApplyingRemote(() => {
        const latest = useContacts
          .getState()
          .contacts.find((c) => c.id === contactId)
        if (!latest?.shared) return
        useContacts.getState().updateContact({
          id: contactId,
          shared: {
            ...latest.shared,
            pendingInvites: [
              ...latest.shared.pendingInvites,
              ...inviteEntries.map((e) => e.pending),
            ],
          },
        })
      })
    }

    startLiveSockets()
    toast.success(
      i18n.t('sharedContacts.sharedToast', {
        names: formatNamesList(invitedNames),
      })
    )
    return true
  } catch (error) {
    logger.warn(`[sharedContacts] shareContact failed: ${errorLabel(error)}`)
    return false
  }
}

async function joinContactInvite(inviteKey: string): Promise<string | null> {
  const invite = useSharedContactsStore.getState().incomingInvites[inviteKey]
  if (!invite || invite.status === 'cancelled') return null

  const alreadyLocal = findContactBySpaceId(invite.spaceId)
  if (alreadyLocal) {
    useSharedContactsStore.getState().setInviteStatus(inviteKey, 'joined')
    void syncSpace(invite.spaceId)
    return alreadyLocal.id
  }

  try {
    await deviceSpaceKeyring.ready()
    const invitedKey = fromB64u(invite.keyB64)
    const member = await deriveMember(invite.spaceId)
    const wrap = wrapTo(invitedKey, member.dhPub, {
      spaceId: invite.spaceId,
      epoch: invite.epoch,
      memberId: member.memberId,
    })

    const joined = await spacesClient.join({
      spaceId: invite.spaceId,
      inviteId: invite.inviteId,
      joinSecret: invite.joinSecret,
      epoch: invite.epoch,
      memberId: member.memberId,
      dhPub: member.dhPub,
      tokenHash: member.tokenHash,
      wrap,
    })

    deviceSpaceKeyring.trust(invite.spaceId, invite.epoch, invitedKey)

    if (joined.epoch === invite.epoch) {
      await publishOwnMemberRecord(
        invite.spaceId,
        member,
        invite.epoch,
        invitedKey,
        { joinedAt: joined.joinedAt }
      )
    }

    useSharedContactsStore.getState().setInviteStatus(inviteKey, 'joined')

    await syncSpace(invite.spaceId)

    await buddiesEngine
      .sendCustomEvent(invite.fromInboxId, 'contact.reply', {
        v: 1,
        spaceId: invite.spaceId,
        inviteId: invite.inviteId,
        status: 'joined',
        rev: Date.now(),
      })
      .catch((error: unknown) =>
        logger.warn(
          `[sharedContacts] send contact.reply failed: ${errorLabel(error)}`
        )
      )

    startLiveSockets()
    return findContactBySpaceId(invite.spaceId)?.id ?? null
  } catch (error) {
    logger.warn(
      `[sharedContacts] joinContactInvite failed: ${errorLabel(error)}`
    )
    return null
  }
}

async function declineContactInvite(inviteKey: string): Promise<boolean> {
  const invite = useSharedContactsStore.getState().incomingInvites[inviteKey]
  if (!invite) return false

  useSharedContactsStore.getState().setInviteStatus(inviteKey, 'declined')

  await buddiesEngine
    .sendCustomEvent(invite.fromInboxId, 'contact.reply', {
      v: 1,
      spaceId: invite.spaceId,
      inviteId: invite.inviteId,
      status: 'declined',
      rev: Date.now(),
    })
    .catch((error: unknown) =>
      logger.warn(
        `[sharedContacts] send decline reply failed: ${errorLabel(error)}`
      )
    )

  return true
}

async function offerTransfer(
  contactId: string,
  targetInboxId: string
): Promise<boolean> {
  if (usePreferences.getState().dataProtectionMode) {
    toast.info(i18n.t('sharedContacts.dataProtectionNote'))
    return false
  }
  if (
    !useBuddiesSession.getState().running ||
    !useBuddies.getState().registeredInboxId
  ) {
    toast.error(i18n.t('sharedContacts.needsBuddies'))
    return false
  }

  const targetBuddy = useBuddies
    .getState()
    .buddies.find((b) => b.status === 'active' && b.inboxId === targetInboxId)
  if (!targetBuddy) return false

  try {
    const space = await ensureContactSpace(contactId)
    if (!space) return false

    const contact = useContacts
      .getState()
      .contacts.find((c) => c.id === contactId)
    if (!contact?.shared || contact.shared.role !== 'owner') return false

    const now = Date.now()
    const expiresAt = now + SPACE_LIMITS.inviteLifetimeMs
    const transferId = newSpaceId(getRandomBytes)
    const buddyName = buddyDisplayName(targetBuddy)
    const existingMember = contact.shared.members.find(
      (m) => m.inboxId === targetInboxId
    )

    let inviteId: string | undefined
    let joinSecret: string | undefined

    if (existingMember) {
      await spacesClient.transferCreate(authOf(space.member), {
        transferId,
        targetMemberId: existingMember.memberId,
        expiresAt,
      })
    } else {
      inviteId = newSpaceId(getRandomBytes)
      const joinSecretBytes = getRandomBytes(32)
      joinSecret = toB64u(joinSecretBytes)
      await spacesClient.createInvite(authOf(space.member), {
        inviteId,
        joinVerifier: joinVerifier(joinSecretBytes),
        expiresAt,
        epoch: space.epoch,
      })

      const inviteRecord: ContactInviteRecordData = {
        invitedBy: space.member.memberId,
        inboxId: targetInboxId,
        name: buddyName,
        tag: memberTag(space.spaceId, targetInboxId),
        createdAt: now,
        expiresAt,
        isTransfer: true,
      }

      const idForSeal = inviteId
      await putRecords(
        space.member,
        (ep, key) => {
          const stamp = syncTimestamp()
          const recordId = inviteRecordId(idForSeal)
          return [
            {
              recordId,
              epoch: ep,
              stamp,
              blob: sealContactRecord(
                key,
                {
                  spaceId: space.spaceId,
                  epoch: ep,
                  recordId,
                  deleted: false,
                  stamp,
                },
                { kind: 'invite', data: inviteRecord },
                getRandomBytes(24)
              ),
            },
          ]
        },
        space.epoch,
        space.spaceKey
      )

      getSpaceCache(space.spaceId).inviteRecords.set(inviteId, inviteRecord)

      await spacesClient.transferCreate(authOf(space.member), {
        transferId,
        inviteId,
        expiresAt,
      })
    }

    const metrics = contactSummaryMetrics(contactId)
    const addressSummary = formatAddressSummary(contact.address)
    const guestNames = contact.shared.members
      .filter(
        (m) =>
          m.memberId !== space.member.memberId && m.inboxId !== targetInboxId
      )
      .map((m) => m.name)

    await buddiesEngine.sendCustomEvent(targetInboxId, 'contact.transfer', {
      v: 1,
      spaceId: space.spaceId,
      transferId,
      ...(inviteId && joinSecret
        ? {
            inviteId,
            joinSecret,
            epoch: space.epoch,
            key: toB64u(space.spaceKey),
          }
        : {}),
      contactName: contact.name,
      ...(addressSummary ? { addressSummary } : {}),
      visitCount: metrics.visitCount,
      hasUpcomingFollowUp: metrics.hasUpcomingFollowUp,
      isBibleStudy: metrics.isBibleStudy,
      guestNames,
      expiresAt,
    })

    withApplyingRemote(() => {
      const latest = useContacts
        .getState()
        .contacts.find((c) => c.id === contactId)
      if (!latest?.shared) return
      useContacts.getState().updateContact({
        id: contactId,
        shared: {
          ...latest.shared,
          pendingTransfer: {
            transferId,
            fromOwnerId: space.member.memberId,
            ...(existingMember
              ? { targetMemberId: existingMember.memberId }
              : {}),
            targetInboxId,
            targetName: buddyName,
            ...(inviteId ? { inviteId } : {}),
            createdAt: now,
            expiresAt,
          },
        },
      })
    })

    startLiveSockets()
    toast.success(
      i18n.t('sharedContacts.transferOfferedToast', { name: buddyName })
    )
    return true
  } catch (error) {
    logger.warn(`[sharedContacts] offerTransfer failed: ${errorLabel(error)}`)
    return false
  }
}

async function cancelTransfer(contactId: string): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  const transfer = contact?.shared?.pendingTransfer
  if (!contact?.shared || contact.shared.role !== 'owner' || !transfer)
    return false

  try {
    const { spaceId } = contact.shared
    const member = await deriveMember(spaceId)
    await spacesClient.transferCancel(authOf(member), {
      transferId: transfer.transferId,
    })

    if (transfer.inviteId) {
      await spacesClient
        .deleteInvite(authOf(member), transfer.inviteId)
        .catch(() => undefined)
      const keyInfo = await currentSpaceKey(spaceId)
      if (keyInfo) {
        const invRecordId = inviteRecordId(transfer.inviteId)
        await putRecords(
          member,
          (ep, key) => {
            const stamp = syncTimestamp()
            return [
              {
                recordId: invRecordId,
                epoch: ep,
                stamp,
                deleted: true,
                blob: sealContactRecord(
                  key,
                  {
                    spaceId,
                    epoch: ep,
                    recordId: invRecordId,
                    deleted: true,
                    stamp,
                  },
                  { kind: 'invite' },
                  getRandomBytes(24)
                ),
              },
            ]
          },
          keyInfo.epoch,
          keyInfo.key
        ).catch(() => undefined)
      }
    }

    if (transfer.targetInboxId) {
      await buddiesEngine
        .sendCustomEvent(transfer.targetInboxId, 'contact.transfer.reply', {
          v: 1,
          spaceId,
          transferId: transfer.transferId,
          status: 'cancelled',
          contactName: contact.name,
          rev: Date.now(),
        })
        .catch(() => undefined)
    }

    withApplyingRemote(() => {
      const latest = useContacts
        .getState()
        .contacts.find((c) => c.id === contactId)
      if (!latest?.shared) return
      const { pendingTransfer: _removed, ...restShared } = latest.shared
      useContacts.getState().updateContact({
        id: contactId,
        shared: restShared,
      })
    })

    await syncSpace(spaceId)
    toast.info(i18n.t('sharedContacts.transferCancelledToast'))
    return true
  } catch (error) {
    logger.warn(`[sharedContacts] cancelTransfer failed: ${errorLabel(error)}`)
    return false
  }
}

async function acceptTransfer(transferKey: string): Promise<string | null> {
  const transfer =
    useSharedContactsStore.getState().incomingTransfers[transferKey]
  if (!transfer || transfer.status !== 'pending') return null

  try {
    await deviceSpaceKeyring.ready()
    const member = await deriveMember(transfer.spaceId)

    if (
      transfer.inviteId &&
      transfer.joinSecret &&
      transfer.keyB64 &&
      transfer.epoch !== undefined
    ) {
      const invitedKey = fromB64u(transfer.keyB64)
      const wrap = wrapTo(invitedKey, member.dhPub, {
        spaceId: transfer.spaceId,
        epoch: transfer.epoch,
        memberId: member.memberId,
      })
      const joined = await spacesClient.join({
        spaceId: transfer.spaceId,
        inviteId: transfer.inviteId,
        joinSecret: transfer.joinSecret,
        epoch: transfer.epoch,
        memberId: member.memberId,
        dhPub: member.dhPub,
        tokenHash: member.tokenHash,
        wrap,
        claimTransfer: true,
      })
      deviceSpaceKeyring.trust(transfer.spaceId, transfer.epoch, invitedKey)
      if (joined.epoch === transfer.epoch) {
        await publishOwnMemberRecord(
          transfer.spaceId,
          member,
          transfer.epoch,
          invitedKey,
          { joinedAt: joined.joinedAt }
        )
      }
    } else {
      await spacesClient.transferClaim(authOf(member), {
        transferId: transfer.transferId,
      })
    }

    useSharedContactsStore.getState().setTransferStatus(transferKey, 'accepted')
    await syncSpace(transfer.spaceId)

    await buddiesEngine
      .sendCustomEvent(transfer.fromInboxId, 'contact.transfer.reply', {
        v: 1,
        spaceId: transfer.spaceId,
        transferId: transfer.transferId,
        status: 'accepted',
        contactName: transfer.contactName,
        rev: Date.now(),
      })
      .catch(() => undefined)

    startLiveSockets()
    toast.success(
      i18n.t('sharedContacts.transferAcceptedToast', {
        name: transfer.contactName,
      })
    )
    return findContactBySpaceId(transfer.spaceId)?.id ?? null
  } catch (error) {
    logger.warn(`[sharedContacts] acceptTransfer failed: ${errorLabel(error)}`)
    return null
  }
}

async function declineTransfer(transferKey: string): Promise<boolean> {
  const transfer =
    useSharedContactsStore.getState().incomingTransfers[transferKey]
  if (!transfer) return false

  useSharedContactsStore.getState().setTransferStatus(transferKey, 'declined')

  await buddiesEngine
    .sendCustomEvent(transfer.fromInboxId, 'contact.transfer.reply', {
      v: 1,
      spaceId: transfer.spaceId,
      transferId: transfer.transferId,
      status: 'declined',
      contactName: transfer.contactName,
      rev: Date.now(),
    })
    .catch(() => undefined)

  toast.info(i18n.t('sharedContacts.transferDeclinedToast'))
  return true
}

async function resolveTransferDisposition(
  contactId: string,
  choice: 'guest' | 'archive' | 'delete'
): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact?.shared) return false

  const { spaceId } = contact.shared

  const notifStore = useSharedContactsStore.getState()
  for (const notif of notifStore.activityNotifications) {
    if (
      notif.kind === 'transfer.completed_disposition' &&
      (notif.spaceId === spaceId || notif.contactId === contactId)
    ) {
      notifStore.dismissNotification(notif.id)
    }
  }

  try {
    const member = await deriveMember(spaceId)

    if (choice === 'guest') {
      withApplyingRemote(() => {
        const latest = useContacts
          .getState()
          .contacts.find((c) => c.id === contactId)
        if (!latest?.shared) return
        const {
          needsTransferDisposition: _d,
          newOwnerName: _o,
          ...restShared
        } = latest.shared
        useContacts.getState().updateContact({
          id: contactId,
          shared: restShared,
        })
      })

      const keyInfo = await currentSpaceKey(spaceId)
      if (keyInfo) {
        const existingJoinedAt =
          contact.shared.members.find((m) => m.memberId === member.memberId)
            ?.joinedAt ?? Date.now()
        await publishOwnMemberRecord(
          spaceId,
          member,
          keyInfo.epoch,
          keyInfo.key,
          { joinedAt: existingJoinedAt, formerOwner: true }
        ).catch(() => undefined)
      }

      toast.info(
        i18n.t('sharedContacts.dispositionKeptToast', { name: contact.name })
      )
      return true
    }

    await spacesClient.leave(authOf(member)).catch((error: unknown) => {
      if (!isSpaceError(error, 'gone')) throw error
    })

    closeLiveSocket(spaceId)
    spaceCaches.delete(spaceId)
    deviceSpaceKeyring.forget(spaceId)
    useSharedContactsStore.getState().forgetSpaceSync(spaceId)

    if (choice === 'archive') {
      withApplyingRemote(() => {
        useContacts.getState().updateContact({
          id: contact.id,
          shared: undefined,
        })
        useContacts.getState().deleteContact(contact.id)
      })
      toast.info(
        i18n.t('sharedContacts.dispositionArchivedToast', {
          name: contact.name,
        })
      )
      return true
    }

    withApplyingRemote(() => {
      for (const visit of contactVisits(contact.id)) {
        useConversations.getState().deleteConversation(visit.id)
      }
      useContacts.getState().deleteContact(contact.id, { redact: true })
    })
    useSharedContactsStore.getState().clearPrivateNotesForContact(contact.id)
    toast.info(
      i18n.t('sharedContacts.dispositionDeletedToast', { name: contact.name })
    )
    return true
  } catch (error) {
    logger.warn(
      `[sharedContacts] resolveTransferDisposition failed: ${errorLabel(error)}`
    )
    return false
  }
}

function removeFollowUpBuddyFromVisits(
  contactId: string,
  inboxId: string
): boolean {
  let removed = false
  withApplyingRemote(() => {
    for (const visit of contactVisits(contactId)) {
      if (!visit.followUp?.buddies?.includes(inboxId)) continue
      removed = true
      const nextBuddies = visit.followUp.buddies.filter((id) => id !== inboxId)
      useConversations.getState().updateConversation({
        id: visit.id,
        followUp: {
          ...visit.followUp,
          buddies: nextBuddies.length > 0 ? nextBuddies : undefined,
        },
      })
    }
  })
  if (removed) {
    void buddiesEngine.publishShares().catch(() => undefined)
  }
  return removed
}

async function stopSharingWith(
  contactId: string,
  target: {
    memberId?: string
    inviteId?: string
    inboxId?: string
    scope?: ContactShareScope
  }
): Promise<boolean> {
  if (target.scope === 'followUp') {
    const child = findChildSpaceForContact(contactId)
    if (!child) {
      if (target.inboxId) {
        const removed = removeFollowUpBuddyFromVisits(contactId, target.inboxId)
        if (removed) {
          toast.info(
            i18n.t('sharedContacts.stoppedToast', {
              name: resolveBuddyName(target.inboxId),
            })
          )
        }
        return removed
      }
      return false
    }
    const spaceId = child.spaceId
    try {
      const member = await deriveMember(spaceId)
      let targetName = 'Buddy'
      let targetInboxId = target.inboxId
      if (target.inviteId) {
        const inv = child.pendingInvites?.find(
          (i) => i.inviteId === target.inviteId
        )
        targetName = inv?.name ?? targetName
        targetInboxId = targetInboxId ?? inv?.inboxId
        await spacesClient.deleteInvite(authOf(member), target.inviteId)
        const keyInfo = await currentSpaceKey(spaceId)
        if (keyInfo) {
          const recId = inviteRecordId(target.inviteId)
          await putRecords(
            member,
            (ep, key) => {
              const stamp = syncTimestamp()
              return [
                {
                  recordId: recId,
                  epoch: ep,
                  stamp,
                  deleted: true,
                  blob: sealContactRecord(
                    key,
                    {
                      spaceId,
                      epoch: ep,
                      recordId: recId,
                      deleted: true,
                      stamp,
                    },
                    { kind: 'invite' },
                    getRandomBytes(24)
                  ),
                },
              ]
            },
            keyInfo.epoch,
            keyInfo.key
          ).catch(() => undefined)
          getSpaceCache(spaceId).inviteRecords.delete(target.inviteId)
        }
        if (inv?.inboxId) {
          await buddiesEngine
            .sendCustomEvent(inv.inboxId, 'contact.cancel', {
              v: 1,
              spaceId,
              inviteId: target.inviteId,
              rev: Date.now(),
            })
            .catch(() => undefined)
        }
      } else if (target.memberId) {
        const entry = child.members?.find((m) => m.memberId === target.memberId)
        targetName = entry?.name ?? targetName
        targetInboxId = targetInboxId ?? entry?.inboxId
        await spacesClient.removeMember(authOf(member), target.memberId)
      } else if (target.inboxId) {
        const removed = removeFollowUpBuddyFromVisits(contactId, target.inboxId)
        if (removed) {
          toast.info(
            i18n.t('sharedContacts.stoppedToast', {
              name: resolveBuddyName(target.inboxId),
            })
          )
        }
        return removed
      } else {
        return false
      }
      if (targetInboxId) {
        removeFollowUpBuddyFromVisits(contactId, targetInboxId)
      }
      await syncSpace(spaceId)
      toast.info(i18n.t('sharedContacts.stoppedToast', { name: targetName }))
      return true
    } catch (error) {
      logger.warn(
        `[sharedContacts] stopSharingWith(followUp) failed: ${errorLabel(error)}`
      )
      return false
    }
  }

  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact?.shared || contact.shared.role !== 'owner') return false

  const { spaceId } = contact.shared
  try {
    const member = await deriveMember(spaceId)
    let targetName = 'Buddy'

    if (target.inviteId) {
      const invite = contact.shared.pendingInvites.find(
        (i) => i.inviteId === target.inviteId
      )
      targetName = invite?.name ?? targetName
      await spacesClient.deleteInvite(authOf(member), target.inviteId)

      const keyInfo = await currentSpaceKey(spaceId)
      if (keyInfo) {
        const recId = inviteRecordId(target.inviteId)
        await putRecords(
          member,
          (ep, key) => {
            const stamp = syncTimestamp()
            return [
              {
                recordId: recId,
                epoch: ep,
                stamp,
                deleted: true,
                blob: sealContactRecord(
                  key,
                  {
                    spaceId,
                    epoch: ep,
                    recordId: recId,
                    deleted: true,
                    stamp,
                  },
                  { kind: 'invite' },
                  getRandomBytes(24)
                ),
              },
            ]
          },
          keyInfo.epoch,
          keyInfo.key
        ).catch(() => undefined)
      }

      if (invite?.inboxId) {
        await buddiesEngine
          .sendCustomEvent(invite.inboxId, 'contact.cancel', {
            v: 1,
            spaceId,
            inviteId: target.inviteId,
            rev: Date.now(),
          })
          .catch(() => undefined)
      }
    } else if (target.memberId) {
      const entry = contact.shared.members.find(
        (m) => m.memberId === target.memberId
      )
      targetName = entry?.name ?? targetName
      await spacesClient.removeMember(authOf(member), target.memberId)
    } else {
      return false
    }

    await syncSpace(spaceId)
    toast.info(i18n.t('sharedContacts.stoppedToast', { name: targetName }))
    return true
  } catch (error) {
    logger.warn(`[sharedContacts] stopSharingWith failed: ${errorLabel(error)}`)
    return false
  }
}

async function leaveSharedContact(contactId: string): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact?.shared) return false

  const { spaceId, role } = contact.shared

  try {
    const member = await deriveMember(spaceId)
    if (role === 'owner') {
      await spacesClient.deleteSpace(authOf(member)).catch((error: unknown) => {
        if (!isSpaceError(error, 'gone')) throw error
      })
    } else {
      await spacesClient.leave(authOf(member)).catch((error: unknown) => {
        if (!isSpaceError(error, 'gone')) throw error
      })
    }

    closeLiveSocket(spaceId)
    spaceCaches.delete(spaceId)
    deviceSpaceKeyring.forget(spaceId)
    useSharedContactsStore.getState().forgetSpaceSync(spaceId)

    withApplyingRemote(() => {
      if (role === 'guest') {
        for (const visit of contactVisits(contact.id)) {
          useConversations.getState().deleteConversation(visit.id)
        }
        useContacts.getState().deleteContact(contact.id)
      } else {
        useContacts.getState().updateContact({
          id: contact.id,
          shared: undefined,
        })
      }
    })

    toast.info(i18n.t('sharedContacts.leftToast', { contact: contact.name }))
    return true
  } catch (error) {
    logger.warn(
      `[sharedContacts] leaveSharedContact failed: ${errorLabel(error)}`
    )
    return false
  }
}

async function dismissSharedFollowUp(contactId: string): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact?.shared || contact.shared.scope !== 'followUp') return false

  const { spaceId } = contact.shared
  try {
    const member = await deriveMember(spaceId)
    await spacesClient.leave(authOf(member)).catch((error: unknown) => {
      if (!isSpaceError(error, 'gone')) throw error
    })
  } catch (error) {
    logger.warn(
      `[sharedContacts] dismissSharedFollowUp leave failed: ${errorLabel(error)}`
    )
  }

  closeLiveSocket(spaceId)
  spaceCaches.delete(spaceId)
  deviceSpaceKeyring.forget(spaceId)
  useSharedContactsStore.getState().forgetSpaceSync(spaceId)

  withApplyingRemote(() => {
    for (const visit of contactVisits(contact.id)) {
      useConversations.getState().deleteConversation(visit.id)
    }
    useContacts.getState().deleteContact(contact.id, { redact: true })
  })
  useSharedContactsStore.getState().clearPrivateNotesForContact(contact.id)

  toast.info(
    i18n.t('sharedContacts.dismissedFollowUpToast', { name: contact.name })
  )
  return true
}

async function pushFollowUpSpaceCompletion(
  spaceId: string,
  contact: Contact,
  visitId: string,
  options?: { notAtHome?: boolean }
): Promise<boolean> {
  const member = await deriveMember(spaceId)
  const keyInfo = await currentSpaceKey(spaceId)
  if (!keyInfo) return false

  const myProf = await getMyProfile()
  const cache = getSpaceCache(spaceId)
  const prevCore = cache.core?.data
  const completedAt = Date.now()
  const nextCore: ContactCoreRecordData = prevCore
    ? {
        ...prevCore,
        completionState: 'done',
        completedByName: myProf.name,
        completedAt,
        completedNotAtHome: Boolean(options?.notAtHome),
      }
    : serializeContactCore(contact, undefined, {
        scope: 'followUp',
        anchorVisitId: visitId,
        completionState: 'done',
        completedByName: myProf.name,
        completedAt,
        completedNotAtHome: Boolean(options?.notAtHome),
      })

  const stamp = syncTimestamp()
  await putRecords(
    member,
    (ep, key) => [
      {
        recordId: CONTACT_CORE_RECORD_ID,
        epoch: ep,
        stamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: CONTACT_CORE_RECORD_ID,
            deleted: false,
            stamp,
          },
          { kind: 'contact', data: nextCore },
          getRandomBytes(24)
        ),
      },
    ],
    keyInfo.epoch,
    keyInfo.key
  )

  cache.core = { data: nextCore, stamp }
  const childMeta =
    useSharedContactsStore.getState().followUpChildSpaces[spaceId]
  if (childMeta) {
    useSharedContactsStore.getState().upsertFollowUpChildSpace({
      ...childMeta,
      completionState: 'done',
    })
  }
  return true
}

async function handleOwnerFollowUpLogged(
  contactId: string,
  loggedVisitId: string
): Promise<boolean> {
  const child = findChildSpaceForContact(contactId)
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!child || !contact) return false

  const anchorVisit = useConversations
    .getState()
    .conversations.find((v) => v.id === child.visitId)
  const loggedVisit = useConversations
    .getState()
    .conversations.find((v) => v.id === loggedVisitId)
  if (!loggedVisit) return false

  const cache = getSpaceCache(child.spaceId)
  const colorsMap = buddyColorsMap()
  const childEntries = resolveNoteEntries(
    [...cache.noteRecords.values()],
    cache.moderation,
    colorsMap
  ).get(child.visitId)

  const mergedEntries: VisitNoteEntry[] = []
  const seenIds = new Set<string>()
  for (const entry of [
    ...(anchorVisit?.noteEntries ?? []),
    ...(childEntries ?? []),
    ...(loggedVisit.noteEntries ?? []),
  ]) {
    if (seenIds.has(entry.id)) continue
    seenIds.add(entry.id)
    mergedEntries.push({ ...entry, visitId: loggedVisit.id })
  }

  if (mergedEntries.length > 0) {
    const combinedText = [
      ...(loggedVisit.note?.trim() ? [loggedVisit.note.trim()] : []),
      ...mergedEntries
        .map((e) => (e.note.trim() ? `${e.authorName}: ${e.note.trim()}` : ''))
        .filter(Boolean),
    ].join('\n\n')
    const hasOwnNote = Boolean(loggedVisit.note?.trim() || loggedVisit.noteDoc)

    withApplyingRemote(() => {
      useConversations.getState().updateConversation({
        id: loggedVisit.id,
        noteEntries: mergedEntries,
        ...(!hasOwnNote && combinedText
          ? {
              note: combinedText,
              noteDoc: richTextFromPlainText(combinedText),
            }
          : {}),
      })
      if (anchorVisit?.followUp && !anchorVisit.followUp.dismissed) {
        useConversations.getState().updateConversation({
          id: anchorVisit.id,
          followUp: {
            ...anchorVisit.followUp,
            dismissed: true,
          },
        })
      }
    })
  }

  return pushFollowUpSpaceCompletion(child.spaceId, contact, child.visitId, {
    notAtHome: loggedVisit.notAtHome,
  })
}

async function completeSharedFollowUp(
  contactId: string,
  options?: { notAtHome?: boolean; note?: string; noteDoc?: RichText }
): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact) return false

  const child = findChildSpaceForContact(contactId)
  if (child) {
    const anchorVisit = useConversations
      .getState()
      .conversations.find((v) => v.id === child.visitId)
    const myProf = await getMyProfile()
    const newVisitId = randomUUID()
    const now = new Date()
    const coVisitors: VisitCoVisitor[] = (child.members ?? [])
      .filter((m) => m.role !== 'owner')
      .map((m) => ({
        memberId: m.memberId,
        ...(m.inboxId ? { inboxId: m.inboxId } : {}),
        name: m.name,
        ...(m.color ? { color: m.color } : {}),
      }))

    const newVisit: Visit = {
      id: newVisitId,
      updatedAt: now.getTime(),
      contact: { id: contactId },
      date: now,
      isBibleStudy: Boolean(anchorVisit?.isBibleStudy),
      ...(options?.notAtHome ? { notAtHome: true } : {}),
      ...(options?.note ? { note: options.note } : {}),
      ...(options?.noteDoc ? { noteDoc: options.noteDoc } : {}),
      authorInboxId: myProf.inboxId,
      authorName: myProf.name,
      ...(coVisitors.length > 0 ? { coVisitors } : {}),
      ownCredit: true,
    }

    withApplyingRemote(() => {
      useConversations.getState().addConversation(newVisit)
    })

    const ok = await handleOwnerFollowUpLogged(contactId, newVisitId)
    if (contact.shared?.spaceId) {
      await pushVisitChange(newVisitId)
    }
    if (ok) {
      toast.success(i18n.t('followUpCard_conversationLogged'))
    }
    return ok
  }

  if (contact.shared?.scope === 'followUp') {
    const spaceId = contact.shared.spaceId
    const visitId =
      contact.shared.anchorVisitId ?? contactVisits(contactId)[0]?.id ?? ''
    if (options?.note && options.noteDoc && visitId) {
      await addSharedVisitNote({
        contactId,
        visitId,
        note: options.note,
        noteDoc: options.noteDoc,
      })
    }
    if (contact.shared.role === 'owner') {
      const ok = await pushFollowUpSpaceCompletion(spaceId, contact, visitId, {
        notAtHome: options?.notAtHome,
      })
      await syncSpace(spaceId)
      return ok
    }
  }

  return false
}

async function pushChildFollowUpAnchorChange(
  visitId: string
): Promise<boolean> {
  const child = Object.values(
    useSharedContactsStore.getState().followUpChildSpaces
  ).find((m) => m.visitId === visitId)
  if (!child) return false

  const visit = useConversations
    .getState()
    .conversations.find((v) => v.id === visitId)
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === child.contactId)
  if (!visit || !contact) return false

  try {
    const member = await deriveMember(child.spaceId)
    const keyInfo = await currentSpaceKey(child.spaceId)
    if (!keyInfo) return false

    const accessDefaults =
      useSharedContactsStore.getState().contactAccessDefaults
    const coreData = serializeContactCore(contact, undefined, {
      scope: 'followUp',
      anchorVisitId: visit.id,
      plannedDate: visit.followUp?.date,
      topic: visit.followUp?.topic,
      isBibleStudy: visit.isBibleStudy,
      completionState:
        visit.followUp?.dismissed && child.completionState === 'done'
          ? 'done'
          : (child.completionState ?? 'open'),
      includeChannels: accessDefaults.contactChannels,
    })
    const sanitizedVisit = serializeVisitRecord(visit, { omitVisitNotes: true })

    await putRecords(
      member,
      (ep, key) => {
        const stamp = syncTimestamp()
        const vId = visitRecordId(visit.id)
        return [
          {
            recordId: CONTACT_CORE_RECORD_ID,
            epoch: ep,
            stamp,
            blob: sealContactRecord(
              key,
              {
                spaceId: child.spaceId,
                epoch: ep,
                recordId: CONTACT_CORE_RECORD_ID,
                deleted: false,
                stamp,
              },
              { kind: 'contact', data: coreData },
              getRandomBytes(24)
            ),
          },
          {
            recordId: vId,
            epoch: ep,
            stamp,
            blob: sealContactRecord(
              key,
              {
                spaceId: child.spaceId,
                epoch: ep,
                recordId: vId,
                deleted: false,
                stamp,
              },
              { kind: 'visit', data: sanitizedVisit },
              getRandomBytes(24)
            ),
          },
        ]
      },
      keyInfo.epoch,
      keyInfo.key
    )
    getSpaceCache(child.spaceId).core = { data: coreData, stamp: Date.now() }
    return true
  } catch (error) {
    logger.warn(
      `[sharedContacts] pushChildFollowUpAnchorChange failed: ${errorLabel(error)}`
    )
    return false
  }
}

function resolveSpacesForNote(contactId: string, visitId: string): string[] {
  const ids: string[] = []
  const child = findChildSpaceForContact(contactId, visitId)
  if (child) ids.push(child.spaceId)
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (contact?.shared?.spaceId && !ids.includes(contact.shared.spaceId)) {
    ids.push(contact.shared.spaceId)
  }
  return ids
}

async function addSharedVisitNote(input: {
  contactId: string
  visitId: string
  note: string
  noteDoc: RichText
}): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === input.contactId)
  const visit = useConversations
    .getState()
    .conversations.find((v) => v.id === input.visitId)
  if (!contact || !visit) return false

  if (
    contact.shared &&
    contact.shared.role !== 'owner' &&
    contact.shared.myEffectiveAccess &&
    !contact.shared.myEffectiveAccess.logVisits
  ) {
    toast.info(i18n.t('sharedContacts.viewOnlyToast'))
    return false
  }

  const spaceIds = resolveSpacesForNote(input.contactId, input.visitId)
  if (spaceIds.length === 0) return false

  const myProf = await getMyProfile()
  const colorsMap = buddyColorsMap()
  const now = Date.now()
  const entryId = newSpaceId(getRandomBytes)
  const normalized = richTextFromDoc(input.noteDoc.doc)
  const noteText = normalized.note || input.note.trim()

  const primaryMember = await deriveMember(spaceIds[0])
  const authorColor =
    (myProf.inboxId ? colorsMap.get(myProf.inboxId) : undefined) ??
    contact.shared?.members.find((m) => m.memberId === primaryMember.memberId)
      ?.color

  const localEntry: VisitNoteEntry = {
    id: entryId,
    visitId: input.visitId,
    authorMemberId: primaryMember.memberId,
    ...(myProf.inboxId ? { authorInboxId: myProf.inboxId } : {}),
    authorName: myProf.name,
    ...(authorColor ? { authorColor } : {}),
    note: noteText,
    noteDoc: normalized.note
      ? normalized.noteDoc
      : richTextFromPlainText(noteText),
    createdAt: now,
    updatedAt: now,
  }

  withApplyingRemote(() => {
    const latest = useConversations
      .getState()
      .conversations.find((v) => v.id === input.visitId)
    if (!latest) return
    useConversations.getState().updateConversation({
      id: latest.id,
      noteEntries: [...(latest.noteEntries ?? []), localEntry],
    })
  })

  let anyOk = false
  for (const spaceId of spaceIds) {
    try {
      const member = await deriveMember(spaceId)
      const keyInfo = await currentSpaceKey(spaceId)
      if (!keyInfo) continue
      const recordData: SharedVisitNoteRecordData = {
        ...localEntry,
        authorMemberId: member.memberId,
      }
      const recId = noteEntryRecordId(member.memberId, entryId)
      const stamp = syncTimestamp(now)
      await putRecords(
        member,
        (ep, key) => [
          {
            recordId: recId,
            epoch: ep,
            stamp,
            blob: sealContactRecord(
              key,
              { spaceId, epoch: ep, recordId: recId, deleted: false, stamp },
              { kind: 'note', data: recordData },
              getRandomBytes(24)
            ),
          },
        ],
        keyInfo.epoch,
        keyInfo.key
      )
      getSpaceCache(spaceId).noteRecords.set(entryId, {
        noteId: entryId,
        authorMemberId: member.memberId,
        deleted: false,
        stamp,
        data: recordData,
      })
      anyOk = true
    } catch (error) {
      logger.warn(
        `[sharedContacts] addSharedVisitNote failed: ${errorLabel(error)}`
      )
    }
  }

  return anyOk
}

async function editSharedVisitNote(input: {
  contactId: string
  visitId: string
  entryId: string
  note: string
  noteDoc: RichText
}): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === input.contactId)
  const visit = useConversations
    .getState()
    .conversations.find((v) => v.id === input.visitId)
  const existingEntry = visit?.noteEntries?.find((e) => e.id === input.entryId)
  if (!contact || !visit || !existingEntry) return false

  const spaceIds = resolveSpacesForNote(input.contactId, input.visitId)
  if (spaceIds.length === 0) return false

  const myProf = await getMyProfile()
  const now = Date.now()
  const normalized = richTextFromDoc(input.noteDoc.doc)
  const noteText = normalized.note || input.note.trim()
  const resolvedDoc = normalized.note
    ? normalized.noteDoc
    : richTextFromPlainText(noteText)

  const primaryMember = await deriveMember(spaceIds[0])
  const child = findChildSpaceForContact(input.contactId, input.visitId)
  const isOwner = Boolean(child) || contact.shared?.role === 'owner'
  const isOwnEntry = existingEntry.authorMemberId === primaryMember.memberId
  if (!isOwnEntry && !isOwner) return false

  const editedByName = !isOwnEntry ? myProf.name : existingEntry.editedByName
  const updatedEntry: VisitNoteEntry = {
    ...existingEntry,
    note: noteText,
    noteDoc: resolvedDoc,
    updatedAt: now,
    ...(editedByName ? { editedByName } : {}),
  }

  withApplyingRemote(() => {
    const latest = useConversations
      .getState()
      .conversations.find((v) => v.id === input.visitId)
    if (!latest) return
    useConversations.getState().updateConversation({
      id: latest.id,
      noteEntries: (latest.noteEntries ?? []).map((e) =>
        e.id === input.entryId ? updatedEntry : e
      ),
    })
  })

  let anyOk = false
  for (const spaceId of spaceIds) {
    try {
      const member = await deriveMember(spaceId)
      const keyInfo = await currentSpaceKey(spaceId)
      if (!keyInfo) continue

      const cache = getSpaceCache(spaceId)
      const cachedNote = cache.noteRecords.get(input.entryId)
      const targetAuthorId =
        cachedNote?.authorMemberId ??
        (existingEntry.authorMemberId === primaryMember.memberId
          ? member.memberId
          : existingEntry.authorMemberId)
      const recId = noteEntryRecordId(targetAuthorId, input.entryId)
      const recordData: SharedVisitNoteRecordData = {
        ...updatedEntry,
        authorMemberId: targetAuthorId,
      }
      const stamp = syncTimestamp(now)

      const nextMod: ContactModerationRecordData | null =
        isOwner && targetAuthorId !== member.memberId
          ? {
              ...(cache.moderation ?? {}),
              noteEdits: {
                ...(cache.moderation?.noteEdits ?? {}),
                [input.entryId]: {
                  note: noteText,
                  noteDoc: resolvedDoc,
                  editedByName: myProf.name,
                  updatedAt: now,
                },
              },
            }
          : null

      await putRecords(
        member,
        (ep, key) => {
          const batch: SpacePutRecord[] = [
            {
              recordId: recId,
              epoch: ep,
              stamp,
              blob: sealContactRecord(
                key,
                { spaceId, epoch: ep, recordId: recId, deleted: false, stamp },
                { kind: 'note', data: recordData },
                getRandomBytes(24)
              ),
            },
          ]
          if (nextMod) {
            batch.push({
              recordId: MODERATION_RECORD_ID,
              epoch: ep,
              stamp,
              blob: sealContactRecord(
                key,
                {
                  spaceId,
                  epoch: ep,
                  recordId: MODERATION_RECORD_ID,
                  deleted: false,
                  stamp,
                },
                { kind: 'moderation', data: nextMod },
                getRandomBytes(24)
              ),
            })
          }
          return batch
        },
        keyInfo.epoch,
        keyInfo.key
      )

      cache.noteRecords.set(input.entryId, {
        noteId: input.entryId,
        authorMemberId: targetAuthorId,
        deleted: false,
        stamp,
        data: recordData,
      })
      if (nextMod) cache.moderation = nextMod
      anyOk = true
    } catch (error) {
      logger.warn(
        `[sharedContacts] editSharedVisitNote failed: ${errorLabel(error)}`
      )
    }
  }

  return anyOk
}

async function deleteSharedVisitNote(input: {
  contactId: string
  visitId: string
  entryId: string
}): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === input.contactId)
  const visit = useConversations
    .getState()
    .conversations.find((v) => v.id === input.visitId)
  const existingEntry = visit?.noteEntries?.find((e) => e.id === input.entryId)
  if (!contact || !visit || !existingEntry) return false

  const spaceIds = resolveSpacesForNote(input.contactId, input.visitId)
  if (spaceIds.length === 0) return false

  const primaryMember = await deriveMember(spaceIds[0])
  const child = findChildSpaceForContact(input.contactId, input.visitId)
  const isOwner = Boolean(child) || contact.shared?.role === 'owner'
  const isOwnEntry = existingEntry.authorMemberId === primaryMember.memberId
  if (!isOwnEntry && !isOwner) return false

  withApplyingRemote(() => {
    const latest = useConversations
      .getState()
      .conversations.find((v) => v.id === input.visitId)
    if (!latest) return
    useConversations.getState().updateConversation({
      id: latest.id,
      noteEntries: (latest.noteEntries ?? []).filter(
        (e) => e.id !== input.entryId
      ),
    })
  })

  let anyOk = false
  for (const spaceId of spaceIds) {
    try {
      const member = await deriveMember(spaceId)
      const keyInfo = await currentSpaceKey(spaceId)
      if (!keyInfo) continue

      const cache = getSpaceCache(spaceId)
      const cachedNote = cache.noteRecords.get(input.entryId)
      const targetAuthorId =
        cachedNote?.authorMemberId ??
        (existingEntry.authorMemberId === primaryMember.memberId
          ? member.memberId
          : existingEntry.authorMemberId)
      const recId = noteEntryRecordId(targetAuthorId, input.entryId)
      const stamp = syncTimestamp()

      const nextMod: ContactModerationRecordData | null = isOwner
        ? {
            ...(cache.moderation ?? {}),
            deletedNoteIds: Array.from(
              new Set([
                ...(cache.moderation?.deletedNoteIds ?? []),
                input.entryId,
              ])
            ),
          }
        : null

      await putRecords(
        member,
        (ep, key) => {
          const batch: SpacePutRecord[] = [
            {
              recordId: recId,
              epoch: ep,
              stamp,
              deleted: true,
              blob: sealContactRecord(
                key,
                { spaceId, epoch: ep, recordId: recId, deleted: true, stamp },
                { kind: 'note' },
                getRandomBytes(24)
              ),
            },
          ]
          if (nextMod) {
            batch.push({
              recordId: MODERATION_RECORD_ID,
              epoch: ep,
              stamp,
              blob: sealContactRecord(
                key,
                {
                  spaceId,
                  epoch: ep,
                  recordId: MODERATION_RECORD_ID,
                  deleted: false,
                  stamp,
                },
                { kind: 'moderation', data: nextMod },
                getRandomBytes(24)
              ),
            })
          }
          return batch
        },
        keyInfo.epoch,
        keyInfo.key
      )

      cache.noteRecords.set(input.entryId, {
        noteId: input.entryId,
        authorMemberId: targetAuthorId,
        deleted: true,
        stamp,
      })
      if (nextMod) cache.moderation = nextMod
      anyOk = true
    } catch (error) {
      logger.warn(
        `[sharedContacts] deleteSharedVisitNote failed: ${errorLabel(error)}`
      )
    }
  }

  return anyOk
}

function addPrivateNote(input: {
  contactId: string
  visitId?: string
  note: string
  noteDoc: RichText
}): string | null {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === input.contactId)
  if (!contact) return null
  const normalized = richTextFromDoc(input.noteDoc.doc)
  const noteText = normalized.note || input.note.trim()
  if (!noteText) return null
  const now = Date.now()
  const id = newSpaceId(getRandomBytes)
  const record: PrivateContactNote = {
    id,
    contactId: input.contactId,
    ...(input.visitId ? { visitId: input.visitId } : {}),
    note: noteText,
    noteDoc: normalized.note
      ? normalized.noteDoc
      : richTextFromPlainText(noteText),
    createdAt: now,
    updatedAt: now,
  }
  useSharedContactsStore.getState().upsertPrivateNote(record)
  return id
}

function editPrivateNote(input: {
  contactId: string
  entryId: string
  note: string
  noteDoc: RichText
}): boolean {
  const list =
    useSharedContactsStore.getState().privateNotes[input.contactId] ?? []
  const existing = list.find((item) => item.id === input.entryId)
  if (!existing) return false
  const normalized = richTextFromDoc(input.noteDoc.doc)
  const noteText = normalized.note || input.note.trim()
  if (!noteText) {
    useSharedContactsStore
      .getState()
      .deletePrivateNoteRecord(input.contactId, input.entryId)
    return true
  }
  useSharedContactsStore.getState().upsertPrivateNote({
    ...existing,
    note: noteText,
    noteDoc: normalized.note
      ? normalized.noteDoc
      : richTextFromPlainText(noteText),
    updatedAt: Date.now(),
  })
  return true
}

function deletePrivateNote(input: {
  contactId: string
  entryId: string
}): boolean {
  const list =
    useSharedContactsStore.getState().privateNotes[input.contactId] ?? []
  if (!list.some((item) => item.id === input.entryId)) return false
  useSharedContactsStore
    .getState()
    .deletePrivateNoteRecord(input.contactId, input.entryId)
  return true
}

async function setNoteVisibility(input: {
  contactId: string
  visitId?: string
  entryId: string
  visibility: NoteVisibility
}): Promise<boolean> {
  if (input.visibility === 'shared') {
    const list =
      useSharedContactsStore.getState().privateNotes[input.contactId] ?? []
    const existing = list.find((item) => item.id === input.entryId)
    if (!existing) return false
    const visits = contactVisits(input.contactId)
    const child = findChildSpaceForContact(input.contactId)
    const targetVisitId =
      input.visitId ??
      existing.visitId ??
      child?.visitId ??
      visits.find((v) => v.followUp && !v.followUp.dismissed)?.id ??
      visits[0]?.id
    if (!targetVisitId) return false
    const published = await addSharedVisitNote({
      contactId: input.contactId,
      visitId: targetVisitId,
      note: existing.note,
      noteDoc: existing.noteDoc,
    })
    if (!published) return false
    useSharedContactsStore
      .getState()
      .deletePrivateNoteRecord(input.contactId, input.entryId)
    return true
  }

  const visits = contactVisits(input.contactId)
  const targetVisit =
    (input.visitId ? visits.find((v) => v.id === input.visitId) : undefined) ??
    visits.find((v) => v.noteEntries?.some((e) => e.id === input.entryId))
  const entry = targetVisit?.noteEntries?.find((e) => e.id === input.entryId)
  if (!targetVisit || !entry) return false

  useSharedContactsStore.getState().upsertPrivateNote({
    id: entry.id,
    contactId: input.contactId,
    visitId: targetVisit.id,
    note: entry.note,
    noteDoc: entry.noteDoc,
    createdAt: entry.createdAt,
    updatedAt: Date.now(),
  })
  const removed = await deleteSharedVisitNote({
    contactId: input.contactId,
    visitId: targetVisit.id,
    entryId: entry.id,
  })
  if (!removed) {
    withApplyingRemote(() => {
      const latest = useConversations
        .getState()
        .conversations.find((v) => v.id === targetVisit.id)
      if (!latest) return
      useConversations.getState().updateConversation({
        id: latest.id,
        noteEntries: (latest.noteEntries ?? []).filter(
          (e) => e.id !== entry.id
        ),
      })
    })
  }
  return true
}

async function pushPolicyToSpace(
  spaceId: string,
  policyData: ContactPolicyRecordData
): Promise<boolean> {
  const member = await deriveMember(spaceId)
  const keyInfo = await currentSpaceKey(spaceId)
  if (!keyInfo) return false
  const stamp = syncTimestamp()
  await putRecords(
    member,
    (ep, key) => [
      {
        recordId: POLICY_RECORD_ID,
        epoch: ep,
        stamp,
        blob: sealContactRecord(
          key,
          {
            spaceId,
            epoch: ep,
            recordId: POLICY_RECORD_ID,
            deleted: false,
            stamp,
          },
          { kind: 'policy', data: policyData },
          getRandomBytes(24)
        ),
      },
    ],
    keyInfo.epoch,
    keyInfo.key
  )
  getSpaceCache(spaceId).policy = policyData
  return true
}

async function updateContactAccess(input: {
  contactId: string
  memberId?: string | null
  patch: Partial<ContactAccessSettings>
  resetKeys?: (keyof ContactAccessSettings)[]
}): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === input.contactId)
  if (!contact?.shared || contact.shared.role !== 'owner') {
    if (!input.memberId) {
      useSharedContactsStore.getState().setContactAccessDefaults(input.patch)
      return true
    }
    return false
  }

  const currentDefaults: ContactAccessSettings = {
    ...DEFAULT_CONTACT_ACCESS,
    ...(contact.shared.accessDefaults ??
      useSharedContactsStore.getState().contactAccessDefaults),
  }
  const currentOverrides: Record<string, Partial<ContactAccessSettings>> = {
    ...(contact.shared.accessOverrides ?? {}),
  }

  let nextDefaults = currentDefaults
  if (!input.memberId) {
    nextDefaults = { ...currentDefaults, ...input.patch }
  } else {
    let memberOver: Partial<ContactAccessSettings> | undefined =
      currentOverrides[input.memberId]
    for (const [k, v] of Object.entries(input.patch) as [
      keyof ContactAccessSettings,
      ContactAccessSettings[keyof ContactAccessSettings],
    ][]) {
      memberOver = withScopedOverride(memberOver, k, v)
    }
    for (const k of input.resetKeys ?? []) {
      memberOver = withScopedOverride(memberOver, k, undefined)
    }
    if (memberOver && Object.keys(memberOver).length > 0) {
      currentOverrides[input.memberId] = memberOver
    } else {
      delete currentOverrides[input.memberId]
    }
  }

  const nextOverrides =
    Object.keys(currentOverrides).length > 0 ? currentOverrides : undefined
  const policyData: ContactPolicyRecordData = {
    defaults: nextDefaults,
    ...(nextOverrides ? { overrides: nextOverrides } : {}),
  }

  withApplyingRemote(() => {
    const latest = useContacts
      .getState()
      .contacts.find((c) => c.id === input.contactId)
    if (!latest?.shared) return
    useContacts.getState().updateContact({
      id: input.contactId,
      shared: {
        ...latest.shared,
        accessDefaults: nextDefaults,
        accessOverrides: nextOverrides,
      },
    })
  })

  try {
    return await pushPolicyToSpace(contact.shared.spaceId, policyData)
  } catch (error) {
    logger.warn(
      `[sharedContacts] updateContactAccess failed: ${errorLabel(error)}`
    )
    return false
  }
}

async function syncOwnerPolicies(): Promise<void> {
  if (!canRunNetwork()) return
  const ownedContacts = useContacts
    .getState()
    .contacts.filter(
      (c) =>
        c.shared?.role === 'owner' &&
        c.shared.scope !== 'followUp' &&
        Boolean(c.shared.spaceId)
    )
  for (const contact of ownedContacts) {
    const policyData = buildPolicyDataForContact(contact)
    await pushPolicyToSpace(contact.shared!.spaceId, policyData).catch(
      () => undefined
    )
  }
}

function updateContactAlerts(
  contactId: string,
  patch: {
    alertsEnabled?: boolean
    alertOnVisits?: boolean
    alertOnFollowUps?: boolean
  }
) {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact?.shared) return
  withApplyingRemote(() => {
    useContacts.getState().updateContact({
      id: contactId,
      shared: {
        ...contact.shared!,
        ...patch,
      },
    })
  })
}

async function pushContactChange(contactId: string): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact?.shared) return false
  if (contact.shared.scope === 'followUp' && contact.shared.role !== 'owner')
    return false

  const { spaceId } = contact.shared
  try {
    const member = await deriveMember(spaceId)
    const keyInfo = await currentSpaceKey(spaceId)
    if (!keyInfo) return false

    const core = serializeContactCore(
      contact,
      useContacts.getState().customFieldDefs,
      { scope: contact.shared.scope ?? 'contact' }
    )
    const stamp = syncTimestamp(contact.updatedAt)

    await putRecords(
      member,
      (ep, key) => [
        {
          recordId: CONTACT_CORE_RECORD_ID,
          epoch: ep,
          stamp,
          blob: sealContactRecord(
            key,
            {
              spaceId,
              epoch: ep,
              recordId: CONTACT_CORE_RECORD_ID,
              deleted: false,
              stamp,
            },
            { kind: 'contact', data: core },
            getRandomBytes(24)
          ),
        },
      ],
      keyInfo.epoch,
      keyInfo.key
    )
    getSpaceCache(spaceId).core = { data: core, stamp }
    return true
  } catch (error) {
    logger.warn(
      `[sharedContacts] pushContactChange failed: ${errorLabel(error)}`
    )
    return false
  }
}

async function pushVisitChange(visitId: string): Promise<boolean> {
  const visit = useConversations
    .getState()
    .conversations.find((v) => v.id === visitId)
  if (!visit) return false

  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === visit.contact.id)
  if (!contact?.shared) return false

  if (
    contact.shared.role !== 'owner' &&
    contact.shared.myEffectiveAccess &&
    !contact.shared.myEffectiveAccess.logVisits
  ) {
    return false
  }

  const { spaceId, myMemberId, role } = contact.shared
  unsentVisitIds.add(visitId)

  try {
    const member = await deriveMember(spaceId)
    const keyInfo = await currentSpaceKey(spaceId)
    if (!keyInfo) return false

    const myProf = await getMyProfile()
    let effectiveVisit = visit
    if (!visit.authorMemberId) {
      const myMember = contact.shared.members.find(
        (m) => m.memberId === myMemberId
      )
      effectiveVisit = {
        ...visit,
        authorMemberId: myMemberId,
        authorInboxId: myProf.inboxId,
        authorName: myProf.name,
        ...(myMember?.color ? { authorColor: myMember.color } : {}),
        ownCredit: true,
      }
      withApplyingRemote(() => {
        useConversations.getState().updateConversation({
          id: visit.id,
          authorMemberId: effectiveVisit.authorMemberId,
          authorInboxId: effectiveVisit.authorInboxId,
          authorName: effectiveVisit.authorName,
          ...(effectiveVisit.authorColor
            ? { authorColor: effectiveVisit.authorColor }
            : {}),
          ownCredit: true,
        })
      })
    } else if (role === 'owner' && visit.authorMemberId !== myMemberId) {
      effectiveVisit = {
        ...visit,
        editedByName: myProf.name,
      }
      if (visit.editedByName !== myProf.name) {
        withApplyingRemote(() => {
          useConversations.getState().updateConversation({
            id: visit.id,
            editedByName: myProf.name,
          })
        })
      }
    }

    const data = serializeVisitRecord(effectiveVisit, {
      omitVisitNotes: contact.shared.scope === 'followUp',
    })
    const stamp = syncTimestamp(effectiveVisit.updatedAt)
    const recordId = visitRecordId(visit.id)

    await putRecords(
      member,
      (ep, key) => [
        {
          recordId,
          epoch: ep,
          stamp,
          blob: sealContactRecord(
            key,
            { spaceId, epoch: ep, recordId, deleted: false, stamp },
            { kind: 'visit', data },
            getRandomBytes(24)
          ),
        },
      ],
      keyInfo.epoch,
      keyInfo.key
    )
    getSpaceCache(spaceId).visitRecords.set(visit.id, {
      visitId: visit.id,
      deleted: false,
      stamp,
      data,
    })
    unsentVisitIds.delete(visitId)
    return true
  } catch (error) {
    logger.warn(`[sharedContacts] pushVisitChange failed: ${errorLabel(error)}`)
    return false
  }
}

async function pushVisitDelete(
  contactId: string,
  visitId: string
): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  if (!contact?.shared) return false

  const { spaceId, role } = contact.shared
  try {
    const member = await deriveMember(spaceId)
    const keyInfo = await currentSpaceKey(spaceId)
    if (!keyInfo) return false

    const cache = getSpaceCache(spaceId)
    const stamp = syncTimestamp()
    const recordId = visitRecordId(visitId)
    const nextMod: ContactModerationRecordData | null =
      role === 'owner'
        ? {
            ...(cache.moderation ?? {}),
            deletedVisitIds: Array.from(
              new Set([...(cache.moderation?.deletedVisitIds ?? []), visitId])
            ),
          }
        : null

    await putRecords(
      member,
      (ep, key) => {
        const batch: SpacePutRecord[] = [
          {
            recordId,
            epoch: ep,
            stamp,
            deleted: true,
            blob: sealContactRecord(
              key,
              { spaceId, epoch: ep, recordId, deleted: true, stamp },
              { kind: 'visit' },
              getRandomBytes(24)
            ),
          },
        ]
        if (nextMod) {
          batch.push({
            recordId: MODERATION_RECORD_ID,
            epoch: ep,
            stamp,
            blob: sealContactRecord(
              key,
              {
                spaceId,
                epoch: ep,
                recordId: MODERATION_RECORD_ID,
                deleted: false,
                stamp,
              },
              { kind: 'moderation', data: nextMod },
              getRandomBytes(24)
            ),
          })
        }
        return batch
      },
      keyInfo.epoch,
      keyInfo.key
    )
    cache.visitRecords.set(visitId, {
      visitId,
      deleted: true,
      stamp,
    })
    if (nextMod) cache.moderation = nextMod
    unsentVisitIds.delete(visitId)
    return true
  } catch (error) {
    logger.warn(`[sharedContacts] pushVisitDelete failed: ${errorLabel(error)}`)
    return false
  }
}

async function joinRecentVisit(
  contactId: string,
  visitId: string
): Promise<boolean> {
  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === contactId)
  const visit = useConversations
    .getState()
    .conversations.find((v) => v.id === visitId && v.contact.id === contactId)
  if (!contact?.shared || !visit) return false

  const myProf = await getMyProfile()
  const colorsMap = buddyColorsMap()
  const myMemberId = contact.shared.myMemberId
  const myMember = contact.shared.members.find((m) => m.memberId === myMemberId)
  const myColor =
    (myProf.inboxId ? colorsMap.get(myProf.inboxId) : undefined) ??
    myMember?.color

  const coVisitor: VisitCoVisitor = {
    memberId: myMemberId,
    inboxId: myProf.inboxId,
    name: myProf.name,
    ...(myColor ? { color: myColor } : {}),
  }

  const existingCoVisitors = visit.coVisitors ?? []
  const nextCoVisitors = existingCoVisitors.some(
    (c) => c.memberId === myMemberId
  )
    ? existingCoVisitors.map((c) => (c.memberId === myMemberId ? coVisitor : c))
    : [...existingCoVisitors, coVisitor]

  withApplyingRemote(() => {
    useConversations.getState().updateConversation({
      id: visitId,
      coVisitors: nextCoVisitors,
      ownCredit: true,
    })
  })

  const pushed = await pushVisitChange(visitId)
  if (pushed) {
    toast.success(
      i18n.t('sharedContacts.joinedVisitToast', {
        name: visit.authorName ?? 'Buddy',
      })
    )
  }
  return pushed
}

async function proposeFollowUpChanges(input: {
  fromInboxId: string
  shareId: string
  contactId?: string
  visitId?: string
  proposedDate: Date
  proposedTopic?: string
  note?: string
}): Promise<boolean> {
  try {
    const myProf = await getMyProfile()
    const proposalId = newSpaceId(getRandomBytes)
    const createdAt = Date.now()
    const proposedDate =
      input.proposedDate instanceof Date
        ? input.proposedDate
        : new Date(input.proposedDate)
    const d = localDayKey(proposedDate)
    const s = Math.min(
      1439,
      Math.max(0, proposedDate.getHours() * 60 + proposedDate.getMinutes())
    )
    const topic = input.proposedTopic?.trim()
    const note = input.note?.trim()

    const contact = input.contactId
      ? useContacts.getState().contacts.find((c) => c.id === input.contactId)
      : undefined
    const spaceId = contact?.shared?.spaceId

    const sent = await buddiesEngine.sendCustomEvent(
      input.fromInboxId,
      'followup.propose',
      {
        v: 1,
        shareId: input.shareId,
        proposalId,
        ...(spaceId ? { spaceId } : {}),
        ...(input.visitId ? { visitId: input.visitId } : {}),
        d,
        s,
        ...(topic ? { topic: topic.slice(0, 120) } : {}),
        ...(note ? { note: note.slice(0, 240) } : {}),
        createdAt,
      }
    )

    if (!sent) return false

    if (contact?.shared && input.visitId) {
      const visit = useConversations
        .getState()
        .conversations.find((v) => v.id === input.visitId)
      if (visit?.followUp) {
        const proposal: FollowUpProposal = {
          id: proposalId,
          fromInboxId: myProf.inboxId,
          fromMemberId: contact.shared.myMemberId,
          fromName: myProf.name,
          proposedDate,
          ...(topic ? { proposedTopic: topic } : {}),
          ...(note ? { note } : {}),
          createdAt,
          status: 'pending',
        }
        const existingProposals = visit.followUp.proposals ?? []
        withApplyingRemote(() => {
          useConversations.getState().updateConversation({
            id: visit.id,
            followUp: {
              ...visit.followUp!,
              proposals: [...existingProposals, proposal],
            },
          })
        })
        await pushVisitChange(visit.id)
      }
    }

    toast.success(
      i18n.t('followUpProposals.proposalSentToast', {
        name: resolveBuddyName(input.fromInboxId),
      })
    )
    return true
  } catch (error) {
    logger.warn(
      `[sharedContacts] proposeFollowUpChanges failed: ${errorLabel(error)}`
    )
    return false
  }
}

async function answerFollowUpProposal(input: {
  contactId: string
  visitId: string
  proposalId: string
  decision: 'accepted' | 'declined'
}): Promise<boolean> {
  const visit = useConversations
    .getState()
    .conversations.find(
      (v) => v.id === input.visitId && v.contact.id === input.contactId
    )
  if (!visit?.followUp) return false

  const proposal = visit.followUp.proposals?.find(
    (p) => p.id === input.proposalId
  )
  if (!proposal) return false

  const nextProposals: FollowUpProposal[] = (
    visit.followUp.proposals ?? []
  ).map((p) => {
    if (p.id === input.proposalId) {
      return { ...p, status: input.decision }
    }
    if (input.decision === 'accepted' && p.status === 'pending') {
      return { ...p, status: 'superseded' }
    }
    return p
  })

  const nextFollowUp: NonNullable<Visit['followUp']> = {
    ...visit.followUp,
    ...(input.decision === 'accepted'
      ? {
          date: proposal.proposedDate,
          ...(proposal.proposedTopic !== undefined
            ? { topic: proposal.proposedTopic }
            : {}),
        }
      : {}),
    proposals: nextProposals,
  }

  withApplyingRemote(() => {
    useConversations.getState().updateConversation({
      id: visit.id,
      followUp: nextFollowUp,
    })
  })

  useSharedContactsStore
    .getState()
    .setProposalStatus(input.proposalId, input.decision)

  const contact = useContacts
    .getState()
    .contacts.find((c) => c.id === input.contactId)
  if (contact?.shared) {
    await pushVisitChange(visit.id)
  }
  const child = findChildSpaceForContact(input.contactId, visit.id)
  if (child) {
    await pushChildFollowUpAnchorChange(visit.id)
  }

  void buddiesEngine.publishShares().catch(() => undefined)

  const storedProposal =
    useSharedContactsStore.getState().incomingFollowUpProposals[
      input.proposalId
    ]
  const shareId =
    storedProposal?.shareId ??
    buddiesEngine.shareIdForKey(followUpShareKey(visit.id))

  await buddiesEngine
    .sendCustomEvent(proposal.fromInboxId, 'followup.propose.reply', {
      v: 1,
      shareId,
      proposalId: input.proposalId,
      ...((child?.spaceId ?? contact?.shared?.spaceId)
        ? { spaceId: child?.spaceId ?? contact?.shared?.spaceId }
        : {}),
      visitId: visit.id,
      decision: input.decision,
      createdAt: Date.now(),
    })
    .catch((error: unknown) =>
      logger.warn(
        `[sharedContacts] send followup.propose.reply failed: ${errorLabel(error)}`
      )
    )

  if (input.decision === 'accepted') {
    toast.success(
      i18n.t('followUpProposals.acceptedToast', { name: proposal.fromName })
    )
  } else {
    toast.info(i18n.t('followUpProposals.declinedToast'))
  }
  return true
}

async function cancelAcceptedFollowUp(input: {
  fromInboxId: string
  shareId: string
  contactId?: string
  visitId?: string
  reason?: string
}): Promise<boolean> {
  try {
    const shareKey = incomingShareKey(input.fromInboxId, input.shareId)
    if (useBuddies.getState().incomingShares[shareKey]) {
      await buddiesEngine.replyToShare(shareKey, 'declined')
    }

    const contact = input.contactId
      ? useContacts.getState().contacts.find((c) => c.id === input.contactId)
      : undefined
    const reason = input.reason?.trim()

    await buddiesEngine
      .sendCustomEvent(input.fromInboxId, 'followup.guest.cancel', {
        v: 1,
        shareId: input.shareId,
        ...(contact?.shared?.spaceId
          ? { spaceId: contact.shared.spaceId }
          : {}),
        ...(input.visitId ? { visitId: input.visitId } : {}),
        ...(reason ? { reason: reason.slice(0, 120) } : {}),
        createdAt: Date.now(),
      })
      .catch((error: unknown) =>
        logger.warn(
          `[sharedContacts] send followup.guest.cancel failed: ${errorLabel(error)}`
        )
      )

    toast.info(
      i18n.t('followUpProposals.canceledToast', {
        name: resolveBuddyName(input.fromInboxId),
      })
    )
    return true
  } catch (error) {
    logger.warn(
      `[sharedContacts] cancelAcceptedFollowUp failed: ${errorLabel(error)}`
    )
    return false
  }
}

function findMatchingLocalVisit(
  visitId: string | undefined,
  shareId: string,
  spaceId?: string
): Visit | undefined {
  const visits = useConversations.getState().conversations
  if (visitId) {
    const exact = visits.find((v) => v.id === visitId)
    if (exact) return exact
  }
  if (spaceId) {
    const child = useSharedContactsStore.getState().followUpChildSpaces[spaceId]
    if (child) {
      const fromChild = visits.find((v) => v.id === child.visitId)
      if (fromChild) return fromChild
    }
  }
  return visits.find(
    (v) =>
      v.followUp &&
      buddiesEngine.shareIdForKey(followUpShareKey(v.id)) === shareId
  )
}

function handleIncomingCustomEvent(event: CustomRelayEvent) {
  const store = useSharedContactsStore.getState()

  switch (event.kind) {
    case 'contact.invite': {
      const parsed = contactInviteEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const d = parsed.data
      const key = contactInviteKey(event.from, d.inviteId)
      store.upsertInvite({
        key,
        fromInboxId: event.from,
        fromName: event.fromName,
        spaceId: d.spaceId,
        inviteId: d.inviteId,
        joinSecret: d.joinSecret,
        epoch: d.epoch,
        keyB64: d.key,
        contactName: d.contactName,
        ...(d.scope ? { scope: d.scope } : {}),
        ...(d.plannedDate ? { plannedDateIso: d.plannedDate } : {}),
        ...(d.topic ? { topic: d.topic } : {}),
        visitCount: d.visitCount,
        hasUpcomingFollowUp: d.hasUpcomingFollowUp,
        isBibleStudy: d.isBibleStudy,
        people: d.people,
        expiresAt: d.expiresAt,
        receivedAt: event.createdAt,
        status: 'pending',
      })
      return
    }

    case 'contact.cancel': {
      const parsed = contactCancelEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const key = contactInviteKey(event.from, parsed.data.inviteId)
      store.setInviteStatus(key, 'cancelled')
      return
    }

    case 'contact.reply': {
      const parsed = contactReplyEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const d = parsed.data
      const childMeta = store.followUpChildSpaces[d.spaceId]
      const contact = childMeta
        ? useContacts
            .getState()
            .contacts.find((c) => c.id === childMeta.contactId)
        : findContactBySpaceId(d.spaceId)
      if (d.status === 'joined') {
        store.addNotification({
          id: `contact-joined:${event.eventId}`,
          kind: 'contact.joined',
          fromInboxId: event.from,
          fromName: event.fromName,
          contactId: contact?.id,
          contactName: contact?.name ?? '',
          spaceId: d.spaceId,
          at: event.createdAt,
        })
        void syncSpace(d.spaceId)
      } else {
        void (async () => {
          if (childMeta || contact?.shared?.role === 'owner') {
            try {
              const member = await deriveMember(d.spaceId)
              await spacesClient
                .deleteInvite(authOf(member), d.inviteId)
                .catch(() => undefined)
            } catch (error) {
              logger.warn(
                `[sharedContacts] cleanup declined invite failed: ${errorLabel(error)}`
              )
            }
          }
          await syncSpace(d.spaceId)
        })()
      }
      return
    }

    case 'contact.transfer': {
      const parsed = contactTransferEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const d = parsed.data
      const key = contactTransferKey(event.from, d.transferId)
      store.upsertTransfer({
        key,
        fromInboxId: event.from,
        fromName: event.fromName,
        spaceId: d.spaceId,
        transferId: d.transferId,
        ...(d.inviteId ? { inviteId: d.inviteId } : {}),
        ...(d.joinSecret ? { joinSecret: d.joinSecret } : {}),
        ...(d.epoch !== undefined ? { epoch: d.epoch } : {}),
        ...(d.key ? { keyB64: d.key } : {}),
        contactName: d.contactName,
        ...(d.addressSummary ? { addressSummary: d.addressSummary } : {}),
        visitCount: d.visitCount,
        hasUpcomingFollowUp: d.hasUpcomingFollowUp,
        isBibleStudy: d.isBibleStudy,
        guestNames: d.guestNames,
        expiresAt: d.expiresAt,
        receivedAt: event.createdAt,
        status: 'pending',
      })
      return
    }

    case 'contact.transfer.reply': {
      const parsed = contactTransferReplyEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const d = parsed.data
      const contact = findContactBySpaceId(d.spaceId)
      if (d.status === 'cancelled') {
        const key = contactTransferKey(event.from, d.transferId)
        store.setTransferStatus(key, 'cancelled')
      } else if (d.status === 'accepted') {
        store.addNotification({
          id: `transfer-accepted:${event.eventId}`,
          kind: 'transfer.accepted',
          fromInboxId: event.from,
          fromName: event.fromName,
          contactId: contact?.id,
          contactName: d.contactName ?? contact?.name ?? '',
          spaceId: d.spaceId,
          at: event.createdAt,
        })
      } else {
        store.addNotification({
          id: `transfer-declined:${event.eventId}`,
          kind: 'transfer.declined',
          fromInboxId: event.from,
          fromName: event.fromName,
          contactId: contact?.id,
          contactName: d.contactName ?? contact?.name ?? '',
          spaceId: d.spaceId,
          at: event.createdAt,
        })
      }
      void syncSpace(d.spaceId)
      return
    }

    case 'followup.propose': {
      const parsed = followUpProposalEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const d = parsed.data
      const proposedDate = combineDateAndStartTime(d.d, d.s)

      store.upsertProposal({
        proposalId: d.proposalId,
        fromInboxId: event.from,
        fromName: event.fromName,
        shareId: d.shareId,
        ...(d.spaceId ? { spaceId: d.spaceId } : {}),
        ...(d.visitId ? { visitId: d.visitId } : {}),
        proposedDateIso: proposedDate.toISOString(),
        ...(d.topic ? { proposedTopic: d.topic } : {}),
        ...(d.note ? { note: d.note } : {}),
        createdAt: d.createdAt,
        status: 'pending',
      })

      const visit = findMatchingLocalVisit(d.visitId, d.shareId, d.spaceId)
      const contact = visit
        ? useContacts.getState().contacts.find((c) => c.id === visit.contact.id)
        : d.spaceId
          ? findContactBySpaceId(d.spaceId)
          : undefined

      if (visit?.followUp) {
        const senderMember = contact?.shared?.members.find(
          (m) => m.inboxId === event.from
        )
        const proposal: FollowUpProposal = {
          id: d.proposalId,
          fromInboxId: event.from,
          ...(senderMember ? { fromMemberId: senderMember.memberId } : {}),
          fromName: event.fromName,
          proposedDate,
          ...(d.topic ? { proposedTopic: d.topic } : {}),
          ...(d.note ? { note: d.note } : {}),
          createdAt: d.createdAt,
          status: 'pending',
        }
        const existingProposals = visit.followUp.proposals ?? []
        if (!existingProposals.some((p) => p.id === proposal.id)) {
          withApplyingRemote(() => {
            useConversations.getState().updateConversation({
              id: visit.id,
              followUp: {
                ...visit.followUp!,
                proposals: [...existingProposals, proposal],
              },
            })
          })
          if (contact?.shared) {
            void pushVisitChange(visit.id)
          }
          if (d.spaceId && store.followUpChildSpaces[d.spaceId]) {
            void pushChildFollowUpAnchorChange(visit.id)
          }
        }
      }

      store.addNotification({
        id: `followup-proposed:${d.proposalId}`,
        kind: 'followup.proposed',
        fromInboxId: event.from,
        fromName: event.fromName,
        contactId: contact?.id,
        contactName: contact?.name ?? '',
        spaceId: d.spaceId ?? contact?.shared?.spaceId,
        shareId: d.shareId,
        visitId: visit?.id ?? d.visitId,
        proposalId: d.proposalId,
        at: event.createdAt,
      })
      return
    }

    case 'followup.propose.reply': {
      const parsed = followUpProposalReplyEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const d = parsed.data
      store.setProposalStatus(d.proposalId, d.decision)

      const visit = findMatchingLocalVisit(d.visitId, d.shareId, d.spaceId)
      const contact = visit
        ? useContacts.getState().contacts.find((c) => c.id === visit.contact.id)
        : d.spaceId
          ? findContactBySpaceId(d.spaceId)
          : undefined

      if (visit?.followUp?.proposals) {
        const nextProposals = visit.followUp.proposals.map((p) =>
          p.id === d.proposalId ? { ...p, status: d.decision } : p
        )
        withApplyingRemote(() => {
          useConversations.getState().updateConversation({
            id: visit.id,
            followUp: {
              ...visit.followUp!,
              proposals: nextProposals,
            },
          })
        })
      }

      store.addNotification({
        id: `followup-reply:${d.proposalId}:${d.decision}`,
        kind:
          d.decision === 'accepted' ? 'followup.accepted' : 'followup.declined',
        fromInboxId: event.from,
        fromName: event.fromName,
        contactId: contact?.id,
        contactName: contact?.name ?? '',
        spaceId: d.spaceId ?? contact?.shared?.spaceId,
        shareId: d.shareId,
        visitId: visit?.id ?? d.visitId,
        proposalId: d.proposalId,
        at: event.createdAt,
      })

      if (d.spaceId) {
        void syncSpace(d.spaceId)
      }
      return
    }

    case 'followup.guest.cancel': {
      const parsed = followUpGuestCancelEventSchema.safeParse(event.body)
      if (!parsed.success) return
      const d = parsed.data
      const visit = findMatchingLocalVisit(d.visitId, d.shareId, d.spaceId)
      const contact = visit
        ? useContacts.getState().contacts.find((c) => c.id === visit.contact.id)
        : d.spaceId
          ? findContactBySpaceId(d.spaceId)
          : undefined

      store.addNotification({
        id: `followup-canceled:${event.eventId}`,
        kind: 'followup.canceled',
        fromInboxId: event.from,
        fromName: event.fromName,
        contactId: contact?.id,
        contactName: contact?.name ?? '',
        spaceId: d.spaceId ?? contact?.shared?.spaceId,
        shareId: d.shareId,
        visitId: visit?.id ?? d.visitId,
        ...(d.reason ? { reason: d.reason } : {}),
        at: event.createdAt,
      })
      return
    }

    default:
      return
  }
}

function startLiveSockets() {
  if (!canRunNetwork()) {
    stopLiveSockets()
    return
  }

  const spaceIds = new Set<string>([
    ...useContacts
      .getState()
      .contacts.map((c) => c.shared?.spaceId)
      .filter((id): id is string => Boolean(id)),
    ...Object.keys(useSharedContactsStore.getState().followUpChildSpaces),
  ])

  if (!SUPPORTS_HEADER_WEBSOCKET) {
    if (spaceIds.size === 0) {
      if (webPollTimer) {
        clearInterval(webPollTimer)
        webPollTimer = null
      }
    } else if (!webPollTimer) {
      webPollTimer = setInterval(() => {
        void syncAll()
      }, WEB_POLL_INTERVAL_MS)
    }
    return
  }

  for (const [spaceId, live] of liveSockets) {
    if (!spaceIds.has(spaceId)) {
      live.stop()
      liveSockets.delete(spaceId)
    }
  }

  for (const spaceId of spaceIds) {
    if (liveSockets.has(spaceId)) continue
    const live = createSpaceLive({
      open: async () => {
        const member = await deriveMember(spaceId)
        return spacesClient.openLive(authOf(member))
      },
      syncedSeq: () =>
        useSharedContactsStore.getState().spaceSync[spaceId]?.seq ?? 0,
      onChange: () => {
        void syncSpace(spaceId)
      },
      verify: () => syncSpace(spaceId),
      onGone: () => {
        void syncSpace(spaceId)
      },
    })
    liveSockets.set(spaceId, live)
    live.start()
  }
}

function stopLiveSockets() {
  for (const live of liveSockets.values()) {
    live.stop()
  }
  liveSockets.clear()
  if (webPollTimer) {
    clearInterval(webPollTimer)
    webPollTimer = null
  }
}

function isApplyingRemote(): boolean {
  return applyingRemoteCount > 0
}

export type SharedContactsEngine = SharedContactsActions & {
  pushContactChange: (contactId: string) => Promise<boolean>
  pushVisitChange: (visitId: string) => Promise<boolean>
  pushVisitDelete: (contactId: string, visitId: string) => Promise<boolean>
  pushChildFollowUpAnchorChange: (visitId: string) => Promise<boolean>
  handleOwnerFollowUpLogged: (
    contactId: string,
    loggedVisitId: string
  ) => Promise<boolean>
  syncOwnerPolicies: () => Promise<void>
  handleIncomingCustomEvent: (event: CustomRelayEvent) => void
  startLiveSockets: () => void
  stopLiveSockets: () => void
  isApplyingRemote: () => boolean
}

export const sharedContactsEngine: SharedContactsEngine = {
  shareContact,
  joinContactInvite,
  declineContactInvite,
  syncSpace,
  syncAll,
  offerTransfer,
  cancelTransfer,
  acceptTransfer,
  declineTransfer,
  resolveTransferDisposition,
  stopSharingWith,
  leaveSharedContact,
  dismissSharedFollowUp,
  completeSharedFollowUp,
  addSharedVisitNote,
  editSharedVisitNote,
  deleteSharedVisitNote,
  addPrivateNote,
  editPrivateNote,
  deletePrivateNote,
  setNoteVisibility,
  updateContactAccess,
  updateContactAlerts,
  proposeFollowUpChanges,
  answerFollowUpProposal,
  cancelAcceptedFollowUp,
  joinRecentVisit,
  pushContactChange,
  pushVisitChange,
  pushVisitDelete,
  pushChildFollowUpAnchorChange,
  handleOwnerFollowUpLogged,
  syncOwnerPolicies,
  handleIncomingCustomEvent,
  startLiveSockets,
  stopLiveSockets,
  isApplyingRemote,
}
