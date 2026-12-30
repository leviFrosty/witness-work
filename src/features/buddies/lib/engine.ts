import { createPlanSuggestions, suggestionOnUpdate } from './planSuggestions'
import { occurrenceKeyParts } from '@/features/buddies/lib/recurringInvites'
import { perf } from '@/lib/perf'
import moment from 'moment'
import { fromB64u, fromUtf8, toB64u, utf8 } from '@/features/buddies/lib/bytes'
import { open, seal, sha256 } from '@/features/buddies/lib/crypto'
import {
  aad,
  BuddyIdentity,
  deriveDirection,
  deriveIdentity,
  deriveInvite,
  derivePairSecret,
  DirectionKeys,
} from '@/features/buddies/lib/keys'
import {
  buildInviteLink,
  parseInviteSecret,
} from '@/features/buddies/lib/inviteLink'
import {
  isRelayConnectivityError,
  isRelayError,
  OwnerAuth,
  PushAddress,
  PushTemplate,
  RelayCallOptions,
  RelayClient,
  RelayError,
  RelaySyncResponse,
  WriterAuth,
} from '@/features/buddies/lib/relay'
import {
  BadgeReactionEmoji,
  isBadgeReactionEmoji,
} from '@/features/buddies/lib/badgeReactions'
import {
  badgeNewSchema,
  badgeReactionSchema,
  BuddyAvatar,
  BuddyCardDay,
  BuddyPlatform,
  buddyCardSchema,
  BuddyStreak,
  type BuddyPet,
  type CarCancelEvent,
  carCancelEventSchema,
  type CarInviteEvent,
  carInviteEventSchema,
  type CarReply,
  type CarReplyEvent,
  carReplyEventSchema,
  type TerritoryHandoffEvent,
  territoryHandoffEventSchema,
  type TerritoryInviteEvent,
  territoryInviteEventSchema,
  joinRequestSchema,
  MAX_GUEST_AVATAR_CHARS,
  MAX_SHARED_PHOTOS,
  pairConfirmedSchema,
  pairReconnectSchema,
  PairingCard,
  pairingCardSchema,
  type ProfilePhoto,
  Roster,
  rosterSchema,
  ShareCancel,
  shareCancelSchema,
  type ShareGuest,
  ShareInvite,
  shareInviteSchema,
  ShareReply,
  shareReplySchema,
  planSuggestionSchema,
  ShareType,
  type SharedPhoto,
} from '@/features/buddies/lib/schemas'
import {
  type BuddiesPushMarker,
  type BuddyAlertContext,
  type DescribedPush,
  describeBuddyEvent,
  type SealedEvent,
  shareWhen,
} from '@/features/buddies/lib/pushAlerts'
import {
  BUDDY_CARD_HORIZON_DAYS,
  buildBuddyCardDays,
  matchesSharedSlot,
  sameCardSlot,
  withPlanTimes,
} from '@/features/buddies/lib/card'
import {
  holdsBadge,
  knownBadges,
  sharedBadgeKey,
  sortedForAnnouncement,
  withNewBadges,
} from '@/features/buddies/lib/sharedBadges'
import {
  ADOPTED_SHARE_HASH,
  type AnswerMark,
  answerApplies,
  awaitsAnswer,
  BADGE_ALERT_INTERVAL_MS,
  BADGE_ANNOUNCEMENT_TTL_MS,
  BadgeAnnouncement,
  Buddy,
  type BuddyAlertKey,
  buddyAlertSettings,
  BuddyProfile,
  type BuddySettingKey,
  type BuddySettings,
  buddySettings,
  BuddySharing,
  BuddiesState,
  BuddyNotification,
  CAR_REPLY_TTL_MS,
  cappedQueue,
  type CarEventKind,
  isSpaceInviteKind,
  isSpaceInviteNotification,
  type SpaceEventKind,
  type TerritoryEventKind,
  IncomingShare,
  type IncomingCarInvite,
  incomingCarInviteKey,
  INCOMING_CAR_INVITE_MAX_MS,
  type OutgoingCarEvent,
  incomingJoinRequestKey,
  JOIN_REQUEST_ALERTS_PER_DAY,
  JOIN_REQUEST_LEAD_MS,
  MAX_OPEN_JOIN_REQUESTS,
  type OutgoingInvite,
  OutgoingJoinRequest,
  OutgoingShare,
  type ReceivedReply,
  incomingShareKey,
  initialBuddiesState,
  MAX_RECONNECT_INVITES,
  MAX_REFUSED_INBOXES,
  INVITE_TTL_MS,
  MAX_ROSTER_PLAINTEXT_BYTES,
  mergeAnswerMarks,
  mergeNotificationMarks,
  mergeRemovedBuddies,
  mergeSharing,
  isSharingPaused,
  calendarShownByDefault,
  rosterOverrides,
  withOverride,
  NOTIFICATION_MARK_TTL_MS,
  withoutExpired,
  withPendingInvitesQueued,
  occupiedBuddySpots,
  OutgoingShareSpec,
  pairingEnded,
  PendingRemoval,
  type ReconnectInvite,
  SentBadgeReaction,
  type UnsentShare,
  type UnsentShareReason,
  type UploadedProfilePhoto,
  type UploadedSharedPhoto,
  SEEN_CAR_EVENT_TTL_MS,
  unexpiredCarEvents,
  neededInviteSecrets,
  receivedInviteSecretId,
  sentInviteSecretId,
} from '@/features/buddies/lib/state'
import {
  type BuddyLimits,
  DEFAULT_BUDDY_LIMITS,
} from '@/features/buddies/lib/limits'
import {
  LEGACY_SHARE_RETENTION_MS,
  shareEventExpiry,
} from '@/features/buddies/lib/shares'
import {
  personalSettings,
  planChange,
} from '@/features/buddies/lib/planChanges'
import { hasSharedEventEnded } from '@/features/buddies/lib/shareTiming'
import { guestTag } from '@/features/buddies/lib/guests'
import { nextBuddyColorIndex } from '@/features/buddies/lib/buddyColors'
import { ANNOUNCE_ORDER, parseBadgeKey } from '@/lib/badges/catalog'
import {
  CAR_INVITE_NAME_MAX,
  type OpenCarInvite,
  rosterSharedCarMemberships,
} from '@/lib/mileage/sharedCar'
import { inviteEventId, territoryEventId } from '@/lib/sharedSpaces/crypto'
import {
  createInviteSecretStore,
  type InviteSecrets,
  type InviteSecretStore,
  memoryInviteSecretStorage,
} from '@/lib/sharedSpaces/deviceInviteSecrets'
import type { CarInvitePayload, SharedCarMemberships } from '@/types/sharedCars'
import {
  atMinutesOfDay,
  DEFAULT_START_TIME_IN_MINUTES,
} from '@/lib/normalizeDate'
import type { RecurringPlan } from '@/lib/recurrence'
import {
  type BadgeKey,
  ONE_TIME_BADGE_IDS,
  type SharedBadge,
} from '@/types/badges'
import type { DayPlan } from '@/types/timeEntry'
import {
  deriveAccountSigningKey,
  signInboxLink,
} from '@/lib/serverAccount/keys'
import { logger } from '@/lib/logger'
import type { RichTextImageAttrs } from '@/types/richText'
import { mapRichTextImages, richTextImages } from '@/lib/richText/inspect'
import {
  encodeSharedNoteDoc,
  localSharedPhotoId,
  openSharedPhoto,
  PROFILE_PHOTO_AAD,
  SHARED_PHOTO_MAX_LIFETIME_MS,
  SHARED_PHOTO_REFRESH_MS,
  sealSharedPhoto,
  sharedPhotoCovers,
  sharedPhotoExpiry,
} from '@/features/buddies/lib/sharedNotes'

export type CarEventNotice = {
  kind: CarEventKind

  from: string
  spaceId: string
  inviteId: string

  status?: CarReply
}

export type LostCarInvite = { to: string; spaceId: string; inviteId: string }

export type TerritoryEventNotice = {
  kind: TerritoryEventKind

  from: string
  spaceId: string
  inviteId: string

  status?: CarReply

  scopeId?: string
  street?: string
}

export type TerritoryMembershipsRoster = {
  territories: Record<string, { at: number }>
  leftTerritories: Record<string, number>
}

export type TerritoryInviteSend = {
  spaceId: string
  inviteId: string
  joinSecret: string
  epoch: number
  key: string
  title: string
  streets: string[]
  handoff: boolean
  people: number
  expiresAt: number
}

export type TerritoryHandoffSend = {
  spaceId: string
  scopeId: string
  street: string
  since: number
}

type BuddiesSpaceDeps = Pick<
  BuddiesCarsDeps,
  | 'openInvitesTo'
  | 'replyApplies'
  | 'isOnCar'
  | 'inviteOpen'
  | 'onInviteLost'
  | 'onBuddyGone'
  | 'leaveAll'
  | 'finishPending'
  | 'forgetLocal'
>

export type BuddiesTerritoriesDeps = BuddiesSpaceDeps & {
  memberships: () => TerritoryMembershipsRoster

  mergeMemberships: (remote: TerritoryMembershipsRoster) => void

  onEvent?: (notice: TerritoryEventNotice) => void
}

type SpaceFamily = 'car' | 'territory'

type SpaceEventNotice = Omit<TerritoryEventNotice, 'kind'> & {
  kind: SpaceEventKind
}

type SpaceInvite = CarInviteEvent &
  Pick<IncomingCarInvite, 'family' | 'territory'>

const familyOfKind = (kind: string): SpaceFamily =>
  kind.startsWith('territory.') ? 'territory' : 'car'

const familyOfInvite = (invite: Pick<IncomingCarInvite, 'family'>) =>
  invite.family ?? 'car'

const MAX_ROSTER_LEFT_TERRITORIES = 100

function rosterTerritoryMemberships(
  memberships: TerritoryMembershipsRoster,
  room: number
): TerritoryMembershipsRoster {
  let left = room
  const fits = (spaceId: string, value: unknown) => {
    const bytes = spaceId.length + JSON.stringify(value).length + 4
    if (bytes > left) return false
    left -= bytes
    return true
  }
  const territories: TerritoryMembershipsRoster['territories'] = {}
  for (const [spaceId, entry] of Object.entries(memberships.territories)
    .filter(
      ([spaceId, { at }]) => (memberships.leftTerritories[spaceId] ?? 0) < at
    )
    .sort(([a, x], [b, y]) => y.at - x.at || a.localeCompare(b)))
    if (fits(spaceId, entry)) territories[spaceId] = { at: entry.at }
  const leftTerritories: TerritoryMembershipsRoster['leftTerritories'] = {}
  for (const [spaceId, at] of Object.entries(memberships.leftTerritories)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, MAX_ROSTER_LEFT_TERRITORIES))
    if (fits(spaceId, at)) leftTerritories[spaceId] = at
  return { territories, leftTerritories }
}

export type BuddiesCarsDeps = {
  memberships: () => SharedCarMemberships

  mergeMemberships: (remote: SharedCarMemberships) => void

  openInvitesTo: (inboxId: string) => OpenCarInvite[]

  replyApplies: (reply: {
    from: string
    spaceId: string
    inviteId: string
  }) => boolean

  isOnCar?: (spaceId: string) => boolean

  inviteOpen?: (spaceId: string, inviteId: string) => boolean

  onEvent?: (notice: CarEventNotice) => void

  onInviteLost?: (invite: LostCarInvite) => void

  onBuddyGone?: (inboxId: string) => void

  leaveAll?: () => Promise<{ pending: number; notLeft?: { name: string }[] }>

  finishPending?: () => Promise<{ pending: number }>

  forgetLocal?: () => void
}

type Store = {
  getState: () => BuddiesState
  setState: (
    partial:
      | Partial<BuddiesState>
      | ((state: BuddiesState) => Partial<BuddiesState>)
  ) => void
}

export type BuddiesEngineDeps = {
  relay: RelayClient
  store: Store
  randomBytes: (length: number) => Uint8Array
  now: () => number

  limits?: () => BuddyLimits

  getRootSeed: () => Promise<Uint8Array>
  deleteRootSeed: () => Promise<void>

  account?: {
    forget: () => void
  }
  getPlans: () => { dayPlans: DayPlan[]; recurringPlans: RecurringPlan[] }

  getProfile: () => BuddyProfile

  getStreak?: () => BuddyStreak | undefined

  getPet?: () => BuddyPet | undefined

  getShares?: () => OutgoingShareSpec[]
  planningEnabled?: () => boolean
  moveDayPlan?: (update: Partial<DayPlan>) => void

  shrinkAvatar?: (jpegBase64: string) => Promise<string | undefined>

  withdrawnAt?: (key: string) => number | undefined

  shareEndsAt?: (key: string) => number | undefined

  platform?: BuddyPlatform

  onPlanReconfirmation?: () => void

  onPaired?: (pairing: BuddyPairing) => void

  paused?: () => Promise<boolean>

  showBadges?: () => boolean

  isEnabled?: () => boolean

  later?: (run: () => void, ms: number) => void

  readSharedPhoto?: (
    image: RichTextImageAttrs
  ) => Promise<{ bytes: Uint8Array; width: number; height: number } | null>

  hasSharedPhoto?: (localId: string) => Promise<boolean>

  saveSharedPhoto?: (localId: string, bytes: Uint8Array) => Promise<void>

  onSharedPhotosSaved?: () => void

  readProfilePhoto?: () => Promise<Uint8Array | null>

  keepBuddyPhotos?: (blobIds: string[]) => Promise<void>

  dismissAlerts?: (seqs: number[]) => void

  cars?: BuddiesCarsDeps

  territories?: BuddiesTerritoriesDeps

  inviteSecrets?: InviteSecretStore

  onSharesNotSent?: (notSent: {
    reason: UnsentShareReason
    names: string[]
  }) => void
}

export type BuddiesSyncOptions = RelayCallOptions & {
  minSeq?: number

  automatic?: boolean
}

export type SyncOutcome = 'synced' | 'skipped'

const RATE_LIMIT_COOL_DOWN_MS = 60 * 1000

export const DISABLED_COOL_DOWN_MS = 15 * 60 * 1000

export const SUSPENDED_COOL_DOWN_MS = 60 * 1000

const REMOVAL_RETRY_BASE_MS = 60 * 1000
const REMOVAL_RETRY_MAX_MS = 60 * 60 * 1000

const RECENT_EVENTS = 50

export type BuddyPairing = {
  role: 'inviter' | 'invitee'

  buddyPlatform?: BuddyPlatform

  reconnect?: true
}

export const RECONNECT_KIND = 'pair.reconnect'

export type OwnerKeyRefusedOutcome = 'moved' | 'retired' | 'later' | 'ignored'

export type BuddyInviteErrorReason =
  | 'invalid'
  | 'unavailable'
  | 'own'
  | 'alreadyBuddies'
  | 'limit'
  | 'openInvites'
  | 'nameRequired'
  | 'reconnectUnverified'

export class BuddyInviteError extends Error {
  constructor(readonly reason: BuddyInviteErrorReason) {
    super(`Buddy invite: ${reason}`)
    this.name = 'BuddyInviteError'
  }
}

export class BuddyRemovalPendingError extends Error {
  constructor(
    readonly scope: 'buddy' | 'everything',
    readonly cars: readonly string[] = []
  ) {
    super(`Buddy removal pending: ${scope}`)
    this.name = 'BuddyRemovalPendingError'
  }
}

export const BUDDY_PUSH_KINDS = [
  'invite.claimed',
  'pair.confirmed',
  'plan.invite',
  'plan.update',
  'plan.cancel',
  'followup.invite',
  'followup.update',
  'followup.cancel',
  'share.reply',
  'pair.reconnect',
] as const
export type BuddyPushKind = (typeof BUDDY_PUSH_KINDS)[number]

export const BADGE_PUSH_KIND = 'badge.new'
export const BADGE_REACTION_PUSH_KIND = 'badge.reaction'
export type BadgePushKind =
  | typeof BADGE_PUSH_KIND
  | typeof BADGE_REACTION_PUSH_KIND

export const CAR_PUSH_KINDS = ['car.invite', 'car.reply'] as const
export type CarPushKind = (typeof CAR_PUSH_KINDS)[number]

export const TERRITORY_PUSH_KINDS = [
  'territory.invite',
  'territory.reply',
  'territory.handoff',
] as const
export type TerritoryPushKind = (typeof TERRITORY_PUSH_KINDS)[number]

export const CONTACT_PUSH_KINDS = [
  'contact.invite',
  'contact.transfer',
  'contact.transfer.reply',
  'followup.propose',
  'followup.propose.reply',
] as const

export const CUSTOM_RELAY_EVENT_KINDS: readonly string[] = [
  'contact.invite',
  'contact.cancel',
  'contact.reply',
  'contact.transfer',
  'contact.transfer.reply',
  'followup.propose',
  'followup.propose.reply',
  'followup.guest.cancel',
]

export type CustomRelayEvent = {
  from: string
  fromName: string
  kind: string
  eventId: string
  createdAt: number
  seq: number
  body: unknown
}

const SPACE_EVENT_KINDS: readonly string[] = [
  'car.invite',
  'car.cancel',
  'car.reply',
  'territory.invite',
  'territory.cancel',
  'territory.reply',
  'territory.handoff',
] satisfies SpaceEventKind[]

export type PushRegistrationOutcome = 'registered' | 'refreshed' | 'unchanged'

export const PUSH_REGISTRATION_REFRESH_MS = 24 * 60 * 60 * 1000

const MAX_EVENT_PLAINTEXT_BYTES = 8 * 1024 - 29

const SHARE_EVENTS_PER_HOUR = 30
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

const MAX_BADGE_ANNOUNCEMENTS = 20

const RELAY_ALERT_SPACING_MS = 65 * 1000

const SEEN_BADGE_EVENT_TTL_MS = 31 * DAY_MS

const ROSTER_SAVE_DELAY_MS = 2000

const MIN_SHARE_VERSION = Date.UTC(2020, 0, 1)

const SHARE_KIND_PREFIX: Record<ShareType, string> = {
  plan: 'plan',
  followUp: 'followup',
}

const JOIN_REQUEST_KIND_PREFIX = 'join.request.'
const JOIN_CANCEL_KIND = 'join.cancel'

const MAX_ALERT_SEQS = 10
export type JoinRequestPushKind = `${typeof JOIN_REQUEST_KIND_PREFIX}${string}`

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

function joinRequestKind(slotId: string): JoinRequestPushKind {
  const tag = sha256(utf8(`ww-buddies/v1/join-kind|${slotId}`)).slice(0, 6)
  return `${JOIN_REQUEST_KIND_PREFIX}${toHex(tag)}`
}

function shareTypeOfKind(kind: string): ShareType | null {
  const prefix = kind.split('.')[0]
  if (prefix === 'plan') return 'plan'
  if (prefix === 'followup') return 'followUp'
  return null
}

type PairKeys = { incoming: DirectionKeys; outgoing: DirectionKeys }

type OutgoingCarEventInput = Omit<OutgoingCarEvent, 'queuedAt' | 'attempted'>

type EventSource = { id: string; seq: number }
type PairParty = Pick<Buddy, 'inboxId' | 'dhPub' | 'inviteSecret'>

function unionBy<T>(local: T[], remote: T[], key: (item: T) => string) {
  const seen = new Set(local.map(key))
  return [...local, ...remote.filter((item) => !seen.has(key(item)))]
}

function rosterSignature(roster: Omit<Roster, 'v' | 'version'>) {
  const {
    photo,
    tenure,
    streak,
    updatedAt,
    badges,
    badgesUpdatedAt,
    pet,
    petUpdatedAt,
    plans,
    planTimes,
    pausedUntil,
    plansUpdatedAt,
    showOnCalendar,
    calendarUpdatedAt,
    petVisits,
    petVisitsUpdatedAt,
  } = roster.sharing
  return JSON.stringify([
    roster.buddies
      .map((b) => `${b.inboxId}:${b.status}:${b.prefsAt ?? 0}`)
      .sort(),
    roster.outgoingInvites.map((i) => i.inviteId).sort(),
    roster.incomingClaims.map((c) => c.inviteId).sort(),
    Object.keys(roster.closedInviteIds).sort(),
    Object.entries(roster.removedBuddies)
      .map(([inboxId, removedAt]) => `${inboxId}:${removedAt}`)
      .sort(),
    [photo, tenure, streak, updatedAt],

    [badges ?? true, badgesUpdatedAt ?? 0],

    [pet ?? true, petUpdatedAt ?? 0],

    [
      plans ?? true,
      planTimes ?? 'exact',
      pausedUntil ?? 0,
      plansUpdatedAt ?? 0,
    ],
    [showOnCalendar ?? true, calendarUpdatedAt ?? 0],
    [petVisits ?? true, petVisitsUpdatedAt ?? 0],
    Object.entries(roster.answers)
      .map(([key, { s, v, r, p }]) => `${key}:${s}:${v}:${r}:${p ?? 0}`)
      .sort(),
    Object.keys(roster.read).sort(),
    Object.keys(roster.dismissed).sort(),
    Object.keys(roster.reconnects).sort(),

    Object.entries(roster.cars)
      .map(([spaceId, { at }]) => `${spaceId}:${at}`)
      .sort(),
    Object.entries(roster.leftCars)
      .map(([spaceId, at]) => `${spaceId}:${at}`)
      .sort(),
    Object.entries(roster.territories)
      .map(([spaceId, { at }]) => `${spaceId}:${at}`)
      .sort(),
    Object.entries(roster.leftTerritories)
      .map(([spaceId, at]) => `${spaceId}:${at}`)
      .sort(),
  ])
}

function occurrenceStart(spec: OutgoingShareSpec) {
  if (!occurrenceKeyParts(spec.key)) return
  return `${spec.details.d}|${spec.details.s ?? 'anytime'}`
}

function shareTiming(details: OutgoingShareSpec['details']) {
  const { d, s, m, location } = details
  return toB64u(sha256(utf8(JSON.stringify({ d, s, m, location }))))
}

function adoptionHash(
  spec: OutgoingShareSpec,
  isActive: (inboxId: string) => unknown
) {
  const { key, type, details, noteDoc, endsAt, expiresAt } = spec
  const recipients = spec.recipients.filter((id) => isActive(id)).sort()
  return toB64u(
    sha256(
      utf8(
        JSON.stringify({
          key,
          type,
          rsvpRev: spec.rsvpRev,
          details,
          noteDoc,
          endsAt,
          expiresAt,
          recipients,
        })
      )
    )
  )
}

function compactAvatar(avatar: BuddyAvatar | undefined) {
  return avatar?.t === 'emoji' ? avatar : undefined
}

function compactProfile<
  T extends { avatar?: BuddyAvatar; badges?: SharedBadge[] },
>(value: T): T {
  const { badges, ...rest } = value
  return { ...rest, avatar: compactAvatar(value.avatar) } as T
}

function omitKey<T>(record: Record<string, T>, key: string) {
  return Object.fromEntries(
    Object.entries(record).filter(([entryKey]) => entryKey !== key)
  )
}

function releasingInviteSecrets(
  store: Store,
  secrets: InviteSecretStore
): Store {
  return {
    getState: () => store.getState(),
    setState: (partial) => {
      const before = store.getState()
      store.setState(partial)
      const after = store.getState()
      if (
        after.carEvents !== before.carEvents ||
        after.carInvites !== before.carInvites
      )
        secrets.retain(() => neededInviteSecrets(store.getState()))
    },
  }
}

function answeredCarInvite(
  invite: IncomingCarInvite,
  status: CarReply | 'cancelled',
  at: number
): IncomingCarInvite {
  const { join: _join, ...rest } = invite
  return {
    ...rest,
    status,
    ...(status === 'cancelled' ? {} : { answeredAt: at }),
  }
}

function settledCarInvites(
  carInvites: Record<string, IncomingCarInvite>,
  isOn: (invite: IncomingCarInvite) => boolean,
  now: number
): { carInvites: Record<string, IncomingCarInvite>; settled: string[] } {
  const settled = Object.entries(carInvites)
    .filter(
      ([, invite]) =>
        (invite.status === 'pending' || invite.status === 'declined') &&
        isOn(invite)
    )
    .map(([key]) => key)
  if (settled.length === 0) return { carInvites, settled }
  return {
    carInvites: {
      ...carInvites,
      ...Object.fromEntries(
        settled.map((key) => [
          key,
          answeredCarInvite(carInvites[key], 'joined', now),
        ])
      ),
    },
    settled,
  }
}

function carsNotLeft(
  cars:
    | Awaited<ReturnType<NonNullable<BuddiesCarsDeps['leaveAll']>>>
    | undefined
): string[] {
  if (!cars) return []
  const names = (cars.notLeft ?? []).map((car) => car.name)
  const unnamed = Math.max(0, cars.pending - names.length)
  return [...names, ...Array.from({ length: unnamed }, () => '')]
}

function endedPairing(
  state: BuddiesState,
  inboxId: string,
  removedAt?: number
) {
  const buddy = state.buddies.find((b) => b.inboxId === inboxId)
  if (!buddy) return state.removedBuddies
  return mergeRemovedBuddies(state.removedBuddies, {
    [inboxId]: Math.max(removedAt ?? buddy.pairedAt, buddy.pairedAt),
  })
}

function newPairedAt(state: BuddiesState, inboxId: string, now: number) {
  return Math.max(now, (state.removedBuddies[inboxId] ?? -1) + 1)
}

export function createBuddiesEngine(deps: BuddiesEngineDeps) {
  const { relay } = deps
  const inviteSecrets =
    deps.inviteSecrets ?? createInviteSecretStore(memoryInviteSecretStorage())
  const store = releasingInviteSecrets(deps.store, inviteSecrets)
  const limits = deps.limits ?? (() => DEFAULT_BUDDY_LIMITS)

  inviteSecrets.retain(() => neededInviteSecrets(store.getState()))
  let cachedIdentity: { seed: string; identity: BuddyIdentity } | null = null

  const accountKeys = new WeakMap<BuddyIdentity, Uint8Array>()
  let identityLoad: Promise<BuddyIdentity> | null = null
  let registering: Promise<BuddyIdentity> | null = null

  const deletedIdentities = new WeakSet<BuddyIdentity>()

  const leftInboxes = new Set<string>()
  const pairCache = new Map<string, PairKeys>()
  const confirmingClaims = new Map<string, Promise<void>>()
  let syncInFlight: Promise<SyncOutcome> | null = null

  let followUp: {
    promise: Promise<SyncOutcome>
    minSeq: number
    automatic: boolean
  } | null = null

  let coolDownUntil = 0

  const removalRetries = new Map<string, { failures: number; at: number }>()

  const recentEvents = new Map<number, SealedEvent>()

  let inboxRead: Promise<void> | null = null

  const shareSends = new Map<string, number[]>()

  const slotsAddedDuringSync = new Set<string>()

  let joinDelivery: Promise<void> = Promise.resolve()

  let badgeDelivery: Promise<void> = Promise.resolve()

  let badgeRetryAt: number | null = null

  let carDelivery: Promise<void> = Promise.resolve()

  const lastAlertSentAt = new Map<string, number>()

  const json = (value: unknown) => utf8(JSON.stringify(value))
  const nonce = () => deps.randomBytes(12)
  const newId = () => toB64u(deps.randomBytes(16))
  const decode = (bytes: Uint8Array): unknown => JSON.parse(fromUtf8(bytes))

  const isIdentityUnavailable = (inboxId: string) =>
    leftInboxes.has(inboxId) ||
    store.getState().refusedInboxIds.includes(inboxId)

  function identity({ fresh = false } = {}): Promise<BuddyIdentity> {
    if (!fresh && cachedIdentity) {
      const { inboxId } = cachedIdentity.identity
      return isIdentityUnavailable(inboxId)
        ? Promise.reject(new RelayError('cancelled', 0))
        : Promise.resolve(cachedIdentity.identity)
    }
    identityLoad ??= (async () => {
      try {
        const seed = await deps.getRootSeed()
        const key = toB64u(seed)
        if (cachedIdentity?.seed !== key) {
          cachedIdentity = { seed: key, identity: deriveIdentity(seed) }
          accountKeys.set(cachedIdentity.identity, seed)
          pairCache.clear()
        }
        const { inboxId } = cachedIdentity.identity
        if (isIdentityUnavailable(inboxId)) throw new RelayError('cancelled', 0)
        return cachedIdentity.identity
      } finally {
        identityLoad = null
      }
    })()
    return identityLoad
  }

  function dropIdentity() {
    cachedIdentity = null
    pairCache.clear()
    leftInboxes.clear()
  }

  function knownInboxId(): string | null {
    return (
      cachedIdentity?.identity.inboxId ?? store.getState().registeredInboxId
    )
  }

  const cancelled = (call?: RelayCallOptions) => {
    if (call?.signal?.aborted) throw new RelayError('cancelled', 0)
  }

  function ownerAuth(me: BuddyIdentity): OwnerAuth {
    return {
      inboxId: me.inboxId,
      ownerSeed: me.ownerSeed,
      ownerPub: me.ownerPub,
      link: {
        sign: (accountId) => {
          const accountKey = accountKeys.get(me)
          if (!accountKey) throw new Error('Buddies identity without its seed')
          return signInboxLink(
            deriveAccountSigningKey(accountKey),
            accountId,
            me.inboxId,
            me.ownerPub
          )
        },
        linked: () => {
          if (store.getState().accountLinkedInboxId !== me.inboxId)
            store.setState({ accountLinkedInboxId: me.inboxId })
        },
      },
    }
  }

  function writerAuth(buddyInboxId: string, keys: DirectionKeys): WriterAuth {
    return {
      inboxId: buddyInboxId,
      slotId: keys.slotId,
      writerSeed: keys.writerSeed,
    }
  }

  function pairKeys(me: BuddyIdentity, party: PairParty): PairKeys {
    const cacheKey = `${me.inboxId}|${party.inboxId}|${party.dhPub}|${party.inviteSecret}`
    const cached = pairCache.get(cacheKey)
    if (cached) return cached
    const pairSecret = derivePairSecret(
      me.dhPrivate,
      fromB64u(party.dhPub),
      fromB64u(party.inviteSecret),
      me.inboxId,
      party.inboxId
    )
    const keys = {
      incoming: deriveDirection(pairSecret, me.inboxId),
      outgoing: deriveDirection(pairSecret, party.inboxId),
    }
    pairCache.set(cacheKey, keys)
    return keys
  }

  function profile(): BuddyProfile {
    const current = deps.getProfile()
    const { sharing } = store.getState()
    return {
      name: current.name.trim(),
      avatar: sharing.photo ? current.avatar : undefined,
      tenure: sharing.tenure ? current.tenure : undefined,
      badges: sharesBadges() ? (current.badges ?? []) : [],
      ...(sharing.photo && current.photoUnavailable
        ? { photoUnavailable: true }
        : {}),
    }
  }

  function settingsFor(buddy: Pick<Buddy, 'overrides'>): BuddySettings {
    return buddySettings(store.getState().sharing, buddy).settings
  }

  function sharingPaused(): boolean {
    return isSharingPaused(store.getState().sharing, deps.now())
  }

  function badgesGoTo(buddy: Pick<Buddy, 'overrides'>): boolean {
    return (deps.showBadges?.() ?? true) && settingsFor(buddy).badges
  }

  function alertsFor(inboxId: string) {
    return buddyAlertSettings(store.getState(), inboxId).settings
  }

  function sharesBadges(): boolean {
    return (
      (deps.showBadges?.() ?? true) && store.getState().sharing.badges !== false
    )
  }

  function displayName(): string {
    return profile().name
  }

  function pairingCard(me: BuddyIdentity): PairingCard {
    return {
      v: 1,
      ...compactProfile(profile()),
      dhPub: me.dhPub,
      inboxId: me.inboxId,
      offer: { plans: 'daysTimes' },
      ...(deps.platform ? { platform: deps.platform } : {}),
    }
  }

  function nextColorIndex(
    used = new Set(store.getState().buddies.map((b) => b.colorIndex))
  ): number {
    return nextBuddyColorIndex(used)
  }

  async function registerInbox(me: BuddyIdentity, call?: RelayCallOptions) {
    if (deletedIdentities.has(me)) throw new RelayError('cancelled', 0)
    try {
      await relay.registerInbox(ownerAuth(me), call)
    } catch (error) {
      if (!deps.account || !isRelayError(error, 'unknown_account')) throw error
      deps.account.forget()
      await relay.registerInbox(ownerAuth(me), call)
    }
  }

  async function ensureInbox(call?: RelayCallOptions): Promise<BuddyIdentity> {
    const me = await identity()
    if (store.getState().registeredInboxId === me.inboxId) return me
    registering ??= registerInbox(me, call)
      .then(() => {
        store.setState({
          registeredInboxId: me.inboxId,
          syncSeq: 0,
          pushRegistrationKey: null,
        })
        return me
      })
      .finally(() => {
        registering = null
      })
    return registering
  }

  function eventIdFor(...parts: (string | number)[]): string {
    return toB64u(
      sha256(utf8(`ww-buddies/v1/event|${parts.join('|')}`)).slice(0, 16)
    )
  }

  let outboxTail: Promise<void> = Promise.resolve()
  const outboxQueued = new Map<string, Promise<void>>()
  function outbox(kind: string, run: () => Promise<void>): Promise<void> {
    const waiting = outboxQueued.get(kind)
    if (waiting) return waiting
    const next = outboxTail.then(() => {
      outboxQueued.delete(kind)
      return run()
    })
    outboxQueued.set(kind, next)
    outboxTail = next.catch(() => {})
    return next
  }

  async function addSlot(me: BuddyIdentity, keys: DirectionKeys) {
    await relay.addSlot(ownerAuth(me), keys.slotId, keys.writerPub)
    slotsAddedDuringSync.add(keys.slotId)
  }

  const isLocalInbox = (inboxId: string) =>
    store.getState().buddies.some((b) => b.inboxId === inboxId && b.local)

  function rosterContent(state: BuddiesState): Omit<Roster, 'v' | 'version'> {
    const now = deps.now()
    const localInboxes = new Set(
      state.buddies.filter((b) => b.local).map((b) => b.inboxId)
    )
    const marks = mergeNotificationMarks(
      state.notificationMarks,
      { read: {}, dismissed: {} },
      now
    )
    const isRemoteMarkId = (id: string) => !id.startsWith('dev-')
    const remoteAnswers = Object.fromEntries(
      Object.entries(state.answerMarks).filter(
        ([key]) => !localInboxes.has(key.split('|')[0])
      )
    )
    const content = {
      buddies: state.buddies
        .filter((b) => !b.local)
        .map(({ streak, pet, overrides, reconnect, local: _local, ...buddy }) =>
          compactProfile({
            ...buddy,
            showOnCalendar: buddySettings(state.sharing, { overrides }).settings
              .showOnCalendar,
            overrides: overrides ?? {},
          })
        ),
      outgoingInvites: state.outgoingInvites.map(
        ({ label, ...invite }) => invite
      ),
      incomingClaims: state.incomingClaims.map(compactProfile),
      closedInviteIds: state.closedInviteIds,
      removedBuddies: Object.fromEntries(
        Object.entries(state.removedBuddies).filter(
          ([inboxId]) => !localInboxes.has(inboxId)
        )
      ),
      sharing: state.sharing,
      answers: mergeAnswerMarks(remoteAnswers, {}, now),
      read: Object.fromEntries(
        Object.entries(marks.read).filter(([id]) => isRemoteMarkId(id))
      ),
      dismissed: Object.fromEntries(
        Object.entries(marks.dismissed).filter(([id]) => isRemoteMarkId(id))
      ),

      reconnects: Object.fromEntries(
        Object.entries(state.reconnectInvites).map(
          ([inviteId, { inboxId, dhPub, expiresAt }]) => [
            inviteId,
            { inboxId, dhPub, expiresAt },
          ]
        )
      ),
    }

    const room =
      MAX_ROSTER_PLAINTEXT_BYTES -
      json({
        v: 1,
        version: Number.MAX_SAFE_INTEGER,
        ...content,
        cars: {},
        leftCars: {},
        territories: {},
        leftTerritories: {},
      }).length
    const cars = rosterSharedCarMemberships(
      deps.cars?.memberships() ?? { cars: {}, leftCars: {} },
      room
    )
    return {
      ...content,
      ...cars,
      ...rosterTerritoryMemberships(
        deps.territories?.memberships() ?? {
          territories: {},
          leftTerritories: {},
        },
        room - json(cars).length
      ),
    }
  }

  async function saveRoster(me: BuddyIdentity) {
    const state = store.getState()
    const version = state.rosterVersion + 1
    const roster: Roster = { v: 1, version, ...rosterContent(state) }
    try {
      await relay.putRoster(
        ownerAuth(me),
        seal(me.rosterKey, json(roster), aad.roster(me.inboxId), nonce())
      )

      store.setState((current) => ({
        rosterVersion: Math.max(current.rosterVersion, version),
      }))
    } catch {}
  }

  let rosterSaveQueued = false

  function saveRosterSoon() {
    if (rosterSaveQueued || !deps.later) return
    if (store.getState().registeredInboxId === null) return
    rosterSaveQueued = true
    deps.later(() => {
      rosterSaveQueued = false

      if (store.getState().registeredInboxId === null) return
      void ensureInbox()
        .then(saveRoster)
        .catch(() => {})
    }, ROSTER_SAVE_DELAY_MS)
  }

  function forgetBuddy(
    inboxId: string,
    removedAt?: number,
    { quiet = false, local = false } = {}
  ) {
    const unsentTo = noteUnsentTo(inboxId)
    if (unsentTo && !quiet)
      deps.onSharesNotSent?.({ reason: 'gone', names: [unsentTo] })
    store.setState((state) => ({
      buddies: state.buddies.filter((b) => b.inboxId !== inboxId),
      removedBuddies: local
        ? state.removedBuddies
        : endedPairing(state, inboxId, removedAt),
      cards: omitKey(state.cards, inboxId),
      publishedCardHashes: omitKey(state.publishedCardHashes, inboxId),
      guestAvatars: omitKey(state.guestAvatars, inboxId),
      incomingShares: Object.fromEntries(
        Object.entries(state.incomingShares).filter(
          ([, share]) => share.from !== inboxId
        )
      ),
      outgoingShares: Object.fromEntries(
        Object.entries(state.outgoingShares).map(([key, share]) => [
          key,
          {
            ...share,
            sent: omitKey(share.sent, inboxId),
            sentTiming: omitKey(share.sentTiming ?? {}, inboxId),
          },
        ])
      ),
      shareReplies: Object.fromEntries(
        Object.entries(state.shareReplies).map(([shareId, replies]) => [
          shareId,
          omitKey(replies, inboxId),
        ])
      ),
      planSuggestions: Object.fromEntries(
        Object.entries(state.planSuggestions).filter(
          ([, item]) => item.from !== inboxId
        )
      ),
      joinRequests: Object.fromEntries(
        Object.entries(state.joinRequests).filter(
          ([, request]) => request.from !== inboxId
        )
      ),
      askedToJoin: Object.fromEntries(
        Object.entries(state.askedToJoin).filter(
          ([, request]) => request.to !== inboxId
        )
      ),
      alertOverrides: omitKey(state.alertOverrides, inboxId),
      notifications: state.notifications.filter((n) => n.from !== inboxId),

      badgeAnnouncements: state.badgeAnnouncements.map((announcement) => ({
        ...announcement,
        recipients: announcement.recipients.filter((id) => id !== inboxId),
      })),
      lastBadgeAlertAt: omitKey(state.lastBadgeAlertAt, inboxId),

      sentBadgeReactions: omitKey(state.sentBadgeReactions, inboxId),
      badgeReactions: Object.fromEntries(
        Object.entries(state.badgeReactions)
          .map(([key, reactions]): [string, typeof reactions] => [
            key,
            omitKey(reactions, inboxId),
          ])
          .filter(([, reactions]) => Object.keys(reactions).length > 0)
      ),
      lastBadgeReactionAlertAt: omitKey(
        state.lastBadgeReactionAlertAt,
        inboxId
      ),

      carInvites: Object.fromEntries(
        Object.entries(state.carInvites).filter(
          ([, invite]) => invite.from !== inboxId
        )
      ),
      carEvents: Object.fromEntries(
        Object.entries(state.carEvents).filter(
          ([, event]) => event.to !== inboxId
        )
      ),
    }))
    deps.cars?.onBuddyGone?.(inboxId)
    deps.territories?.onBuddyGone?.(inboxId)
  }

  function noteUnsentTo(inboxId: string): string | null {
    const state = store.getState()
    const buddy = state.buddies.find((b) => b.inboxId === inboxId)
    if (!buddy || !deps.getShares) return null
    const now = deps.now()
    const entry: UnsentShare = {
      reason: 'gone',
      name: buddy.nickname ?? buddy.name,
      at: now,
    }
    const keys = deps
      .getShares()
      .filter(
        (spec) =>
          spec.endsAt > now &&
          spec.recipients.includes(inboxId) &&
          state.outgoingShares[spec.key]?.sent[inboxId] === undefined &&
          state.unsentShares[spec.key]?.[inboxId] === undefined
      )
      .map((spec) => spec.key)
    if (keys.length === 0) return null
    setUnsent(keys.map((key) => [key, inboxId, entry]))
    return entry.name
  }

  function setUnsent(changes: [string, string, UnsentShare | null][]) {
    store.setState((state) => {
      const unsentShares = { ...state.unsentShares }
      for (const [key, inboxId, entry] of changes) {
        const recipients = entry
          ? { ...unsentShares[key], [inboxId]: entry }
          : omitKey(unsentShares[key] ?? {}, inboxId)
        if (Object.keys(recipients).length > 0) unsentShares[key] = recipients
        else delete unsentShares[key]
      }
      return { unsentShares }
    })
  }

  function notify(
    entry: Omit<BuddyNotification, 'at' | 'read'> & { at?: number },
    read = false
  ) {
    store.setState((state) => ({
      notifications: cappedQueue(
        [
          { ...entry, at: entry.at ?? deps.now(), read },
          ...state.notifications.filter((n) => n.id !== entry.id),
        ],
        state,
        deps.now()
      ),
    }))
  }

  function dropInvite(inviteId: string) {
    store.setState((state) => ({
      closedInviteIds: {
        ...state.closedInviteIds,
        [inviteId]:
          state.outgoingInvites.find((i) => i.inviteId === inviteId)
            ?.expiresAt ??
          state.incomingClaims.find((c) => c.inviteId === inviteId)
            ?.expiresAt ??
          deps.now() + INVITE_TTL_MS,
      },
      outgoingInvites: state.outgoingInvites.filter(
        (invite) => invite.inviteId !== inviteId
      ),
      incomingClaims: state.incomingClaims.filter(
        (claim) => claim.inviteId !== inviteId
      ),
      reconnectInvites: omitKey(state.reconnectInvites, inviteId),
      notifications: state.notifications.filter((n) => n.inviteId !== inviteId),
    }))
  }

  function requireName() {
    if (!displayName()) throw new BuddyInviteError('nameRequired')
  }

  async function confirmUnsureInvites(): Promise<OutgoingInvite | null> {
    let found: OutgoingInvite | null = null
    for (const invite of store.getState().unconfirmedInvites) {
      let open = false
      if (invite.expiresAt > deps.now()) {
        try {
          open = (await relay.fetchInvite(invite.inviteId)).status === 'open'
        } catch (error) {
          if (!isRelayError(error, 'not_found')) return found
        }
      }
      store.setState((state) => ({
        unconfirmedInvites: state.unconfirmedInvites.filter(
          (candidate) => candidate.inviteId !== invite.inviteId
        ),
        outgoingInvites:
          open &&
          !state.outgoingInvites.some((i) => i.inviteId === invite.inviteId)
            ? [...state.outgoingInvites, invite]
            : state.outgoingInvites,
      }))
      if (open) found = invite
    }
    return found
  }

  async function createInvite(): Promise<string> {
    requireName()
    if (occupiedBuddySpots(store.getState()) >= limits().maxBuddies)
      throw new BuddyInviteError('limit')
    const me = await ensureInbox()

    const unsure = await confirmUnsureInvites()
    if (unsure) {
      await saveRoster(me)
      return buildInviteLink(fromB64u(unsure.secret))
    }

    if (store.getState().outgoingInvites.length >= limits().maxOpenInvites)
      throw new BuddyInviteError('openInvites')
    const secret = deps.randomBytes(16)
    const invite = deriveInvite(secret)
    const createdAt = deps.now()
    const expiresAt = createdAt + INVITE_TTL_MS
    try {
      await relay.createInvite(ownerAuth(me), {
        inviteId: invite.inviteId,
        claimVerifier: invite.claimVerifier,
        blob: seal(
          invite.inviteKey,
          json(pairingCard(me)),
          aad.inviteCard(invite.inviteId),
          nonce()
        ),
        expiresAt,
      })
    } catch (error) {
      if (
        isRelayConnectivityError(error) ||
        isRelayError(error, 'cancelled') ||
        isRelayError(error, 'unknown')
      )
        store.setState((state) => ({
          unconfirmedInvites: [
            ...state.unconfirmedInvites,
            {
              inviteId: invite.inviteId,
              secret: toB64u(secret),
              createdAt,
              expiresAt,
            },
          ],
        }))
      if (!isRelayError(error, 'limit')) throw error

      throw new BuddyInviteError(
        occupiedBuddySpots(store.getState()) >= limits().maxBuddies
          ? 'limit'
          : 'openInvites'
      )
    }
    store.setState((state) => ({
      outgoingInvites: [
        ...state.outgoingInvites,
        {
          inviteId: invite.inviteId,
          secret: toB64u(secret),
          createdAt,
          expiresAt,
        },
      ],
    }))
    await saveRoster(me)
    return buildInviteLink(secret)
  }

  function inviteLinkFor(inviteId: string): string | null {
    const invite = store
      .getState()
      .outgoingInvites.find((candidate) => candidate.inviteId === inviteId)
    return invite ? buildInviteLink(fromB64u(invite.secret)) : null
  }

  async function cancelInvite(inviteId: string) {
    const me = await ensureInbox()
    try {
      await relay.deleteInvite(ownerAuth(me), inviteId)
    } catch (error) {
      if (!isRelayError(error, 'not_found')) throw error
    }
    dropInvite(inviteId)
    await saveRoster(me)
  }

  async function readInvite(
    link: string,
    { replacing }: { replacing?: string } = {}
  ) {
    const secret = parseInviteSecret(link)
    if (!secret) throw new BuddyInviteError('invalid')
    const invite = deriveInvite(secret)
    let fetched: Awaited<ReturnType<RelayClient['fetchInvite']>>
    try {
      fetched = await relay.fetchInvite(invite.inviteId)
    } catch (error) {
      if (isRelayError(error, 'not_found'))
        throw new BuddyInviteError('unavailable')
      throw error
    }
    let card: PairingCard
    try {
      card = pairingCardSchema.parse(
        decode(
          open(invite.inviteKey, fetched.blob, aad.inviteCard(invite.inviteId))
        )
      )
    } catch {
      throw new BuddyInviteError('invalid')
    }

    const me = await identity()
    const current = store.getState()
    const state = replacing
      ? {
          ...current,
          buddies: current.buddies.filter((b) => b.inboxId !== replacing),
        }
      : current
    if (card.inboxId === me.inboxId) throw new BuddyInviteError('own')
    if (state.buddies.some((buddy) => buddy.inboxId === card.inboxId))
      throw new BuddyInviteError('alreadyBuddies')
    if (fetched.status !== 'open') throw new BuddyInviteError('unavailable')
    if (occupiedBuddySpots(state) >= limits().maxBuddies)
      throw new BuddyInviteError('limit')
    return { secret, invite, card, expiresAt: fetched.expiresAt }
  }

  async function previewInvite(link: string) {
    const { card, expiresAt } = await readInvite(link)
    return {
      name: card.name,
      avatar: compactAvatar(card.avatar),
      tenure: card.tenure,
      expiresAt,
    }
  }

  async function acceptInvite(link: string) {
    requireName()
    return acceptRead(await readInvite(link))
  }

  async function acceptRead(
    { secret, invite, card, expiresAt }: Awaited<ReturnType<typeof readInvite>>,
    carried: Partial<
      Pick<
        Buddy,
        | 'nickname'
        | 'color'
        | 'colorIndex'
        | 'overrides'
        | 'prefsAt'
        | 'reconnect'
      >
    > = {},
    replacing?: PairParty
  ) {
    const me = await ensureInbox()
    const party: PairParty = {
      inboxId: card.inboxId,
      dhPub: card.dhPub,
      inviteSecret: toB64u(secret),
    }
    const { incoming } = pairKeys(me, party)

    if (replacing)
      await relay
        .removeSlot(ownerAuth(me), pairKeys(me, replacing).incoming.slotId)
        .catch((error) => {
          if (!isRelayError(error, 'not_found') && !isRelayError(error, 'gone'))
            throw error
        })
    try {
      await addSlot(me, incoming)
      const claim = seal(
        invite.inviteKey,
        json(pairingCard(me)),
        aad.claim(invite.inviteId),
        nonce()
      )
      try {
        await claimOnce(invite.inviteId, invite.claimSecret, claim)
      } catch (error) {
        await relay.removeSlot(ownerAuth(me), incoming.slotId).catch(() => {})
        if (isRelayError(error, 'conflict') || isRelayError(error, 'not_found'))
          throw new BuddyInviteError('unavailable')
        throw error
      }
    } catch (error) {
      if (replacing) {
        queueRemoval([replacing], deps.now())
        await saveRoster(me).catch(() => {})
      }
      throw error
    }
    const colorIndex = nextColorIndex()
    store.setState((state) => ({
      buddies: [
        ...state.buddies,
        {
          ...party,
          name: card.name,
          avatar: compactAvatar(card.avatar),
          tenure: card.tenure,
          status: 'awaitingConfirm',
          pairedAt: newPairedAt(state, card.inboxId, deps.now()),
          colorIndex,
          expiresAt,
          ...carried,
        },
      ],

      removedBuddies: omitKey(state.removedBuddies, card.inboxId),

      onboardingComplete: true,
    }))
    await saveRoster(me)
    return { name: card.name }
  }

  async function claimOnce(
    inviteId: string,
    claimSecret: string,
    blob: string
  ) {
    try {
      await relay.claimInvite(inviteId, claimSecret, blob)
      return
    } catch (error) {
      if (!isRelayConnectivityError(error)) throw error
    }
    let retryError: unknown
    try {
      await relay.claimInvite(inviteId, claimSecret, blob)
      return
    } catch (error) {
      retryError = error
    }
    const fetched = await relay.fetchInvite(inviteId).catch(() => null)
    if (fetched?.status === 'claimed') return
    throw retryError
  }

  function confirmClaim(inviteId: string): Promise<void> {
    const pending = confirmingClaims.get(inviteId)
    if (pending) return pending
    const task = confirmClaimOnce(inviteId).finally(() => {
      confirmingClaims.delete(inviteId)
    })
    confirmingClaims.set(inviteId, task)
    return task
  }

  async function confirmClaimOnce(inviteId: string) {
    const state = store.getState()
    const claim = state.incomingClaims.find(
      (candidate) => candidate.inviteId === inviteId
    )
    if (!claim) return

    if (state.buddies.some((b) => b.inboxId === claim.inboxId)) {
      dropInvite(inviteId)
      return
    }
    if (claim.expiresAt <= deps.now()) {
      dropInvite(inviteId)
      throw new BuddyInviteError('unavailable')
    }
    requireName()
    const me = await ensureInbox()

    const returning = reconnectFor(inviteId, claim)
    const used = new Set(state.buddies.map((b) => b.colorIndex))
    const buddy: Buddy = {
      inboxId: claim.inboxId,
      name: claim.name,
      avatar: claim.avatar,
      tenure: claim.tenure,
      dhPub: claim.dhPub,
      inviteSecret: claim.secret,
      status: 'active',
      pairedAt: newPairedAt(state, claim.inboxId, deps.now()),
      colorIndex:
        returning?.colorIndex !== undefined && !used.has(returning.colorIndex)
          ? returning.colorIndex
          : nextColorIndex(used),
      ...(returning && carriedPrefs(returning)),
    }
    const { incoming, outgoing } = pairKeys(me, buddy)
    await addSlot(me, incoming)

    const eventId = eventIdFor('pair', me.inboxId, buddy.inboxId, inviteId)
    try {
      await relay.putEvent(writerAuth(buddy.inboxId, outgoing), {
        eventId,
        kind: 'pair.confirmed',
        blob: seal(
          outgoing.contentKey,
          json({
            v: 1,
            ...compactProfile(profile()),
            ...(deps.platform ? { platform: deps.platform } : {}),
          }),
          aad.event(buddy.inboxId, outgoing.slotId, eventId),
          nonce()
        ),
        push: true,
      })
      lastAlertSentAt.set(buddy.inboxId, deps.now())
    } catch (error) {
      if (!isRelayError(error, 'gone')) throw error

      await relay.removeSlot(ownerAuth(me), incoming.slotId).catch(() => {})
      await relay.deleteInvite(ownerAuth(me), inviteId).catch(() => {})
      dropInvite(inviteId)
      await saveRoster(me)
      throw new BuddyInviteError('unavailable')
    }
    let added = false
    store.setState((current) => {
      if (current.buddies.some((b) => b.inboxId === buddy.inboxId)) return {}
      added = true
      const currentUsed = new Set(current.buddies.map((b) => b.colorIndex))
      return {
        buddies: [
          ...current.buddies,
          {
            ...buddy,
            pairedAt: newPairedAt(current, buddy.inboxId, deps.now()),
            colorIndex:
              returning?.colorIndex !== undefined &&
              !currentUsed.has(returning.colorIndex)
                ? returning.colorIndex
                : nextColorIndex(currentUsed),
          },
        ],

        removedBuddies: omitKey(current.removedBuddies, buddy.inboxId),
      }
    })
    dropInvite(inviteId)
    if (added) {
      deps.onPaired?.({
        role: 'inviter',
        buddyPlatform: claim.platform,
        ...(returning ? { reconnect: true as const } : {}),
      })
    }
    await relay.deleteInvite(ownerAuth(me), inviteId).catch(() => {})
    await saveRoster(me)
    if (added) {
      addCardEdits(new Set([buddy.inboxId]))
      await publishCards().catch(() => {})
    }
  }

  async function rejectClaim(inviteId: string) {
    const me = await ensureInbox()
    try {
      await relay.deleteInvite(ownerAuth(me), inviteId)
    } catch (error) {
      if (!isRelayError(error, 'not_found')) throw error
    }
    dropInvite(inviteId)
    await saveRoster(me)
  }

  function reconnectFor(
    inviteId: string,
    claim: Pick<PairingCard, 'inboxId' | 'dhPub'>
  ): ReconnectInvite | undefined {
    const returning = store.getState().reconnectInvites[inviteId]
    return returning?.inboxId === claim.inboxId &&
      returning.dhPub === claim.dhPub
      ? returning
      : undefined
  }

  function carriedPrefs(
    from: Pick<ReconnectInvite, 'nickname' | 'color' | 'overrides'>
  ): Partial<Buddy> {
    const { nickname, color, overrides } = from
    return nickname || color || overrides
      ? {
          ...(nickname ? { nickname } : {}),
          ...(color ? { color } : {}),
          ...(overrides ? { overrides } : {}),
          prefsAt: deps.now(),
        }
      : {}
  }

  async function confirmReconnects() {
    for (const claim of store.getState().incomingClaims) {
      if (!reconnectFor(claim.inviteId, claim)) continue
      await confirmClaim(claim.inviteId).catch(() => {})
    }
  }

  async function createReconnectInvite(
    secret: Uint8Array,
    former: Omit<ReconnectInvite, 'expiresAt'>
  ): Promise<{ created: false } | { created: true; expiresAt: number }> {
    const me = await ensureInbox()
    const invite = deriveInvite(secret)
    const known = store
      .getState()
      .outgoingInvites.find((i) => i.inviteId === invite.inviteId)
    const createdAt = known?.createdAt ?? deps.now()
    const expiresAt = known?.expiresAt ?? createdAt + INVITE_TTL_MS
    if (!known) {
      try {
        await relay.createInvite(ownerAuth(me), {
          inviteId: invite.inviteId,
          claimVerifier: invite.claimVerifier,
          blob: seal(
            invite.inviteKey,
            json(pairingCard(me)),
            aad.inviteCard(invite.inviteId),
            nonce()
          ),
          expiresAt,
        })
      } catch (error) {
        if (isRelayError(error, 'limit')) return { created: false }

        if (!isRelayError(error, 'conflict')) throw error
      }
    }
    store.setState((state) => ({
      outgoingInvites: state.outgoingInvites.some(
        (i) => i.inviteId === invite.inviteId
      )
        ? state.outgoingInvites
        : [
            ...state.outgoingInvites,
            {
              inviteId: invite.inviteId,
              secret: toB64u(secret),
              createdAt,
              expiresAt,
            },
          ],
      reconnectInvites: {
        ...state.reconnectInvites,
        [invite.inviteId]: { ...former, expiresAt },
      },
    }))
    await saveRoster(me)
    return { created: true, expiresAt }
  }

  async function startNewInbox(inboxId: string, call?: RelayCallOptions) {
    const me = await currentIdentity()
    if (me.inboxId !== inboxId)
      throw new Error('Buddies: the new account key is not stored yet')
    await ensureInbox(call)
  }

  function knownPairings(inboxId: string): {
    buddies: Buddy[]
    pendingRemovals: PendingRemoval[]
  } | null {
    const { registeredInboxId, buddies, pendingRemovals } = store.getState()
    return registeredInboxId === inboxId ? { buddies, pendingRemovals } : null
  }

  function retireInbox(inboxId: string) {
    leftInboxes.add(inboxId)
  }

  async function ownerKeyRefused(
    inboxId: string
  ): Promise<OwnerKeyRefusedOutcome> {
    if (store.getState().registeredInboxId !== inboxId) return 'ignored'
    if (await deps.paused?.()) return 'later'
    await syncInFlight?.catch(() => undefined)
    if (store.getState().registeredInboxId !== inboxId) return 'ignored'
    cachedIdentity = null
    pairCache.clear()
    await resetLocalState()
    const me = await identity({ fresh: true })
    if (me.inboxId !== inboxId) return 'moved'
    store.setState(({ refusedInboxIds }) => ({
      refusedInboxIds: [
        ...refusedInboxIds.filter((id) => id !== inboxId),
        inboxId,
      ].slice(-MAX_REFUSED_INBOXES),
    }))
    return 'retired'
  }

  async function applyReconnectEvent(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number]
  ) {
    const buddy = senderOf(me, event.slotId)
    if (!buddy) return
    const state = store.getState()
    if (
      event.eventId in state.notificationMarks.dismissed ||
      Object.values(state.reconnectOffers).some((offer) =>
        offer.invites.some((invite) => invite.eventId === event.eventId)
      )
    )
      return
    let body: ReturnType<typeof pairReconnectSchema.parse>
    try {
      body = pairReconnectSchema.parse(openEvent(me, buddy, event))
    } catch {
      return
    }
    const now = deps.now()
    if (
      body.expiresAt <= now ||
      body.inboxId === buddy.inboxId ||
      body.inboxId === me.inboxId ||
      state.buddies.some((b) => b.inboxId === body.inboxId)
    )
      return
    const invite = {
      inboxId: body.inboxId,
      secret: body.secret,

      expiresAt: Math.min(body.expiresAt, now + INVITE_TTL_MS),
      eventId: event.eventId,
    }

    const known = state.reconnectOffers[buddy.inboxId]
    if (known) {
      if (known.invites.some((other) => other.inboxId === invite.inboxId))
        return
      let invites = [...known.invites, invite]

      if (invites.length > MAX_RECONNECT_INVITES) {
        const successor = await relay
          .inboxSuccessor(buddy.inboxId)
          .catch(() => null)
        invites =
          successor === null
            ? invites.slice(-MAX_RECONNECT_INVITES)
            : invites.filter((other) => other.inboxId === successor)
      }
      if (invites.length === 0) {
        dropReconnect(buddy.inboxId)
        return
      }
      store.setState((current) => ({
        reconnectOffers: {
          ...current.reconnectOffers,
          [buddy.inboxId]: {
            ...known,
            invites,
            expiresAt: Math.max(...invites.map((other) => other.expiresAt)),
          },
        },
      }))
      return
    }
    store.setState((current) => ({
      reconnectOffers: {
        ...current.reconnectOffers,
        [buddy.inboxId]: {
          invites: [invite],
          expiresAt: invite.expiresAt,
          name: buddy.name,
          avatar: buddy.avatar,
          nickname: buddy.nickname,
          color: buddy.color,
          colorIndex: buddy.colorIndex,
          overrides: buddy.overrides,
        },
      },
    }))
    notify({
      id: event.eventId,
      kind: 'reconnect',
      name: buddy.name,
      reconnect: buddy.inboxId,
      seq: event.seq,
    })
  }

  function dropReconnect(from: string) {
    store.setState((state) => ({
      reconnectOffers: omitKey(state.reconnectOffers, from),
      notifications: state.notifications.filter((n) => n.reconnect !== from),
    }))
  }

  function endPairing(inboxId: string, { quiet = true } = {}) {
    const buddy = store.getState().buddies.find((b) => b.inboxId === inboxId)
    if (!buddy) return
    queueRemoval([buddy], deps.now(), { quiet })
  }

  function endedByWrite(error: unknown, inboxId: string): boolean {
    if (
      !isRelayError(error, 'gone') &&
      !isRelayError(error, 'not_found') &&
      !isRelayError(error, 'sealed')
    )
      return false
    endPairing(inboxId, { quiet: false })
    return true
  }

  async function endLapsedReconnects() {
    for (const from of Object.keys(store.getState().lapsedReconnects)) {
      const buddy = store.getState().buddies.find((b) => b.inboxId === from)
      let successor: string | null = null
      if (buddy) {
        try {
          successor = await relay.inboxSuccessor(from)
        } catch {
          continue
        }
        if (successor !== null) endPairing(from)
      }
      store.setState((state) => ({
        lapsedReconnects: omitKey(state.lapsedReconnects, from),
      }))
    }
  }

  async function acceptReconnect(from: string): Promise<{ claimed: boolean }> {
    const offer = store.getState().reconnectOffers[from]
    if (!offer || offer.expiresAt <= deps.now()) {
      dropReconnect(from)
      throw new BuddyInviteError('unavailable')
    }
    requireName()
    const successor = await relay.inboxSuccessor(from)
    if (successor === null) throw new BuddyInviteError('reconnectUnverified')
    const invite = offer.invites.find(
      (candidate) =>
        candidate.inboxId === successor && candidate.expiresAt > deps.now()
    )
    if (!invite) {
      logger.warn('[buddies] reconnect: not the successor')

      dropReconnect(from)
      throw new BuddyInviteError('invalid')
    }
    let read: Awaited<ReturnType<typeof readInvite>>
    try {
      read = await readInvite(buildInviteLink(fromB64u(invite.secret)), {
        replacing: from,
      })
    } catch (error) {
      if (
        error instanceof BuddyInviteError &&
        error.reason === 'alreadyBuddies'
      ) {
        await finishReconnect(from)
        return { claimed: false }
      }
      if (
        error instanceof BuddyInviteError &&
        (error.reason === 'unavailable' || error.reason === 'invalid')
      )
        dropReconnect(from)
      throw error
    }

    if (read.card.inboxId !== invite.inboxId) {
      dropReconnect(from)
      throw new BuddyInviteError('invalid')
    }
    try {
      await acceptRead(
        read,
        {
          colorIndex: offer.colorIndex,
          ...carriedPrefs(offer),
          reconnect: true,
        },
        store.getState().buddies.find((b) => b.inboxId === from)
      )
    } catch (error) {
      if (error instanceof BuddyInviteError && error.reason === 'unavailable')
        dropReconnect(from)
      throw error
    }
    await finishReconnect(from)
    return { claimed: true }
  }

  async function finishReconnect(from: string) {
    dropReconnect(from)
    const old = store.getState().buddies.find((b) => b.inboxId === from)
    const me = await ensureInbox()
    if (old) {
      queueRemoval([old], deps.now())
      await flushRemovals(me, { force: true })
    }
    await saveRoster(me)
  }

  function queueRemoval(
    parties: PendingRemoval[],
    removedAt?: number,
    { quiet = true } = {}
  ) {
    const inboxIds = new Set(parties.map((party) => party.inboxId))
    for (const inboxId of inboxIds) forgetBuddy(inboxId, removedAt, { quiet })
    store.setState((state) => ({
      pendingRemovals: [
        ...state.pendingRemovals.filter((p) => !inboxIds.has(p.inboxId)),
        ...parties.map(({ inboxId, dhPub, inviteSecret }) => ({
          inboxId,
          dhPub,
          inviteSecret,
        })),
      ],
    }))
  }

  async function flushRemovals(me: BuddyIdentity, { force = false } = {}) {
    const missing = (error: unknown) =>
      isRelayError(error, 'not_found') || isRelayError(error, 'gone')
    for (const party of store.getState().pendingRemovals) {
      const retry = removalRetries.get(party.inboxId)
      if (!force && retry && retry.at > deps.now()) continue
      const { incoming, outgoing } = pairKeys(me, party)
      try {
        await relay
          .removeSlot(ownerAuth(me), incoming.slotId)
          .catch((error) => {
            if (!missing(error)) throw error
          })
        await relay
          .leaveSlot(writerAuth(party.inboxId, outgoing))
          .catch((error) => {
            if (!missing(error)) throw error
          })
      } catch {
        const failures = (retry?.failures ?? 0) + 1
        removalRetries.set(party.inboxId, {
          failures,
          at:
            deps.now() +
            Math.min(
              REMOVAL_RETRY_MAX_MS,
              REMOVAL_RETRY_BASE_MS * 2 ** (failures - 1)
            ),
        })
        continue
      }
      removalRetries.delete(party.inboxId)
      store.setState((state) => ({
        pendingRemovals: state.pendingRemovals.filter(
          (p) => p.inboxId !== party.inboxId
        ),
      }))
    }
  }

  const isPendingRemoval = (inboxId: string) =>
    store.getState().pendingRemovals.some((p) => p.inboxId === inboxId)

  async function removeBuddy(inboxId: string) {
    const buddy = store.getState().buddies.find((b) => b.inboxId === inboxId)
    if (!buddy) return
    if (buddy.local) {
      forgetBuddy(inboxId, undefined, { quiet: true, local: true })
      return
    }
    const me = await ensureInbox()
    if (buddy.status === 'active') {
      queueCarCancelsTo(me, inboxId)
      await deliverCarEvents().catch(() => {})
    }

    queueRemoval([buddy], deps.now())
    await flushRemovals(me, { force: true })
    await saveRoster(me)
    if (isPendingRemoval(inboxId)) throw new BuddyRemovalPendingError('buddy')
  }

  function setBuddyPrefs(
    inboxId: string,
    prefs:
      | Partial<Pick<Buddy, 'nickname' | 'color'>>
      | ((buddy: Buddy) => Partial<Pick<Buddy, 'overrides'>>)
  ) {
    const prefsAt = deps.now()
    store.setState((state) => ({
      buddies: state.buddies.map((b) =>
        b.inboxId === inboxId
          ? {
              ...b,
              ...(typeof prefs === 'function' ? prefs(b) : prefs),
              prefsAt,
            }
          : b
      ),
    }))
  }

  function setShowOnCalendar(inboxId: string, showOnCalendar: boolean) {
    const followsAll =
      store.getState().sharing.showOnCalendar === showOnCalendar
    void setBuddySetting(
      inboxId,
      'showOnCalendar',
      followsAll ? undefined : showOnCalendar
    ).catch(() => {})
  }

  function setPetVisits(inboxId: string, petVisits: boolean) {
    const followsAll = store.getState().sharing.petVisits === petVisits
    void setBuddySetting(
      inboxId,
      'petVisits',
      followsAll ? undefined : petVisits
    ).catch(() => {})
  }

  async function setBuddySetting<K extends BuddySettingKey>(
    inboxId: string,
    key: K,
    value: BuddySettings[K] | undefined
  ) {
    await setBuddyOverrides(inboxId, (overrides) =>
      withOverride(overrides, key, value)
    )
  }

  async function setBuddyOverrides(
    inboxId: string,
    change: (overrides: Buddy['overrides']) => Buddy['overrides'] | undefined
  ) {
    setBuddyPrefs(inboxId, (buddy) => ({ overrides: change(buddy.overrides) }))
    if (isLocalInbox(inboxId) || store.getState().registeredInboxId === null)
      return
    addCardEdits(new Set([inboxId]))
    const me = await ensureInbox()
    await saveRoster(me)
    await publishCards()
  }

  function setBuddyAlert(
    inboxId: string,
    key: BuddyAlertKey,
    value: boolean | undefined
  ) {
    setBuddyAlerts(inboxId, (alerts) => withOverride(alerts, key, value))
  }

  function setBuddyAlerts(
    inboxId: string,
    change: (
      alerts: BuddiesState['alertOverrides'][string] | undefined
    ) => BuddiesState['alertOverrides'][string] | undefined
  ) {
    store.setState((state) => {
      const next = change(state.alertOverrides[inboxId])
      return {
        alertOverrides: next
          ? { ...state.alertOverrides, [inboxId]: next }
          : omitKey(state.alertOverrides, inboxId),
      }
    })
  }

  async function setColor(inboxId: string, color: string | null) {
    setBuddyPrefs(inboxId, { color: color ?? undefined })
    if (isLocalInbox(inboxId)) return
    await saveRoster(await ensureInbox())
  }

  async function setNickname(inboxId: string, nickname: string) {
    const trimmed = nickname.trim().slice(0, 60) || undefined
    setBuddyPrefs(inboxId, { nickname: trimmed })
    if (isLocalInbox(inboxId)) return
    await saveRoster(await ensureInbox())
  }

  async function setSharing(
    change: Partial<
      Omit<
        BuddySharing,
        | 'updatedAt'
        | 'badgesUpdatedAt'
        | 'petUpdatedAt'
        | 'plansUpdatedAt'
        | 'calendarUpdatedAt'
        | 'petVisitsUpdatedAt'
      >
    >
  ) {
    const now = deps.now()
    store.setState((state) => ({
      sharing: {
        ...state.sharing,
        ...change,

        ...('photo' in change || 'tenure' in change || 'streak' in change
          ? { updatedAt: now }
          : {}),
        ...('badges' in change ? { badgesUpdatedAt: now } : {}),
        ...('pet' in change ? { petUpdatedAt: now } : {}),
        ...('plans' in change ||
        'planTimes' in change ||
        'pausedUntil' in change
          ? { plansUpdatedAt: now }
          : {}),
        ...('showOnCalendar' in change ? { calendarUpdatedAt: now } : {}),
        ...('petVisits' in change ? { petVisitsUpdatedAt: now } : {}),
      },
    }))

    if (change.badges === false) pruneBadgeAnnouncements()
    if (store.getState().registeredInboxId === null) return
    const me = await ensureInbox()
    await saveRoster(me)
    await publishCards({ edited: true })
  }

  let cardEdits: 'all' | Set<string> = new Set()

  function addCardEdits(edits: 'all' | Set<string>) {
    cardEdits =
      edits === 'all' || cardEdits === 'all'
        ? 'all'
        : new Set([...cardEdits, ...edits])
  }

  function publishCards({ edited = false } = {}): Promise<void> {
    if (edited) addCardEdits('all')
    return outbox('cards', sendCards)
  }

  async function sendCards() {
    const current = deps.getProfile()
    const name = displayName()
    const edits = cardEdits
    cardEdits = new Set()
    const active = store
      .getState()
      .buddies.filter((b) => b.status === 'active' && !b.local)
    if (active.length === 0 || !name) return

    const photoUnavailable =
      current.photoUnavailable && active.some((b) => settingsFor(b).photo)
    const targets = photoUnavailable
      ? active.filter((b) => edits === 'all' || edits.has(b.inboxId))
      : active
    if (targets.length === 0) return
    try {
      await sendCardsTo(targets, current)
    } catch (error) {
      addCardEdits(edits)
      throw error
    }
  }

  async function sendCardsTo(targets: Buddy[], current: BuddyProfile) {
    const me = await identity()

    const name = displayName()
    const each = targets.map((buddy) => ({
      buddy,
      settings: settingsFor(buddy),
    }))

    const avatar = await withFullPhoto(
      me,
      each.some(({ settings }) => settings.photo) ? current.avatar : undefined
    )
    const { dayPlans, recurringPlans } = deps.getPlans()
    const cardDays = buildBuddyCardDays(
      dayPlans,
      recurringPlans,
      new Date(deps.now())
    )
    const streak = each.some(({ settings }) => settings.streak)
      ? deps.getStreak?.()
      : undefined
    const shared = (deps.showBadges?.() ?? true) ? (current.badges ?? []) : []
    const pet = each.some(({ settings }) => settings.pet)
      ? deps.getPet?.()
      : undefined

    const badges = shared.length > 0 ? shared : undefined

    const paused = sharingPaused()
    const content = (settings: BuddySettings) => ({
      name,
      avatar: settings.photo ? avatar : undefined,
      tenure: settings.tenure ? current.tenure : undefined,
      streak: settings.streak && !paused ? streak : undefined,
      days:
        settings.plans && !paused
          ? withPlanTimes(cardDays, settings.planTimes)
          : [],
      badges: settings.badges && !paused ? badges : undefined,
      pet: settings.pet && !paused ? pet : undefined,
    })
    for (const { buddy, settings } of each) {
      const payload = content(settings)
      const contentHash = toB64u(sha256(json(payload)))
      if (store.getState().publishedCardHashes[buddy.inboxId] === contentHash)
        continue
      const { outgoing } = pairKeys(me, buddy)
      const card = {
        v: 1,
        name: payload.name,
        avatar: payload.avatar,
        tenure: payload.tenure,
        streak: payload.streak,
        updatedAt: deps.now(),
        level: 'daysTimes',
        days: payload.days,
        badges: payload.badges,
        pet: payload.pet,
      }
      try {
        await relay.putCard(
          writerAuth(buddy.inboxId, outgoing),
          seal(
            outgoing.contentKey,
            json(card),
            aad.card(buddy.inboxId, outgoing.slotId),
            nonce()
          )
        )
        store.setState((state) => ({
          publishedCardHashes: {
            ...state.publishedCardHashes,
            [buddy.inboxId]: contentHash,
          },
        }))
      } catch (error) {
        if (!endedByWrite(error, buddy.inboxId)) throw error
      }
    }
  }

  async function withFullPhoto(
    me: BuddyIdentity,
    avatar: BuddyAvatar | undefined
  ): Promise<BuddyAvatar | undefined> {
    const uploaded = store.getState().profilePhoto
    if (avatar?.t !== 'image') {
      if (uploaded) await deleteProfilePhoto(me, uploaded)
      return avatar
    }
    if (!deps.readProfilePhoto || !store.getState().photosAvailable)
      return avatar
    const now = deps.now()
    const thumbnail = toB64u(sha256(utf8(avatar.v)))
    const current = (photo: UploadedProfilePhoto | null) =>
      photo?.thumbnail === thumbnail && photo.expiresAt > now ? photo : null
    let photo = current(uploaded)
    if (!photo || photo.expiresAt - now <= SHARED_PHOTO_REFRESH_MS) {
      try {
        photo = current(await uploadProfilePhoto(me, thumbnail)) ?? photo
      } catch (error) {
        if (isRelayError(error, 'photos_disabled'))
          store.setState({ photosAvailable: false })
        if (isRelayError(error, 'cancelled')) throw error
      }
    }
    if (!photo) return avatar
    const { blob, token, key } = photo
    return { ...avatar, full: { blob, token, key } }
  }

  async function uploadProfilePhoto(
    me: BuddyIdentity,
    thumbnail: string
  ): Promise<UploadedProfilePhoto | null> {
    const bytes = await deps.readProfilePhoto?.()
    if (!bytes) return null
    const key = deps.randomBytes(32)
    const token = deps.randomBytes(32)
    const { sealed, blobId } = sealSharedPhoto(
      bytes,
      key,
      deps.randomBytes(12),
      PROFILE_PHOTO_AAD
    )
    const expiresAt = deps.now() + SHARED_PHOTO_MAX_LIFETIME_MS
    await relay.putBlob(ownerAuth(me), {
      blobId,
      data: sealed,
      expiresAt,
      readTokenHash: toB64u(sha256(token)),
    })
    const previous = store.getState().profilePhoto
    const uploaded: UploadedProfilePhoto = {
      thumbnail,
      blob: blobId,
      key: toB64u(key),
      token: toB64u(token),
      expiresAt,
    }
    store.setState({ profilePhoto: uploaded })
    if (
      previous &&
      previous.blob !== blobId &&
      previous.expiresAt > deps.now()
    ) {
      await relay.deleteBlobs(ownerAuth(me), [previous.blob]).catch(() => {})
    }
    return uploaded
  }

  async function deleteProfilePhoto(
    me: BuddyIdentity,
    photo: UploadedProfilePhoto
  ) {
    if (photo.expiresAt > deps.now()) {
      try {
        await relay.deleteBlobs(ownerAuth(me), [photo.blob])
      } catch (error) {
        if (
          !isRelayError(error, 'not_found') &&
          !isRelayError(error, 'photos_disabled')
        )
          return
      }
    }
    store.setState({ profilePhoto: null })
  }

  async function fetchBuddyPhoto(
    inboxId: string,
    photo: ProfilePhoto,
    call: RelayCallOptions = {}
  ): Promise<Uint8Array | null> {
    try {
      const sealed = await relay.getBlob(
        { inboxId, blobId: photo.blob, token: photo.token },
        call
      )
      return openSharedPhoto(sealed, photo, PROFILE_PHOTO_AAD)
    } catch (error) {
      if (isRelayError(error, 'not_found')) return null
      throw error
    }
  }

  async function keepBuddyPhotos() {
    const linked = store
      .getState()
      .buddies.flatMap((buddy) =>
        buddy.avatar?.t === 'image' && buddy.avatar.full
          ? [buddy.avatar.full.blob]
          : []
      )
    await deps.keepBuddyPhotos?.(linked).catch(() => {})
  }

  function applyClaim(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number]
  ) {
    const state = store.getState()
    const invite = state.outgoingInvites.find(
      (i) => i.inviteId === event.eventId
    )
    if (
      !invite ||
      state.incomingClaims.some((c) => c.inviteId === invite.inviteId)
    )
      return
    let card: PairingCard
    try {
      const { inviteKey } = deriveInvite(fromB64u(invite.secret))
      card = pairingCardSchema.parse(
        decode(open(inviteKey, event.blob, aad.claim(invite.inviteId)))
      )
    } catch {
      return
    }
    if (
      card.inboxId === me.inboxId ||
      state.buddies.some((buddy) => buddy.inboxId === card.inboxId)
    )
      return

    const returning = reconnectFor(invite.inviteId, card) !== undefined
    store.setState((current) => ({
      incomingClaims: [
        ...current.incomingClaims,
        {
          inviteId: invite.inviteId,
          secret: invite.secret,
          name: card.name,
          avatar: compactAvatar(card.avatar),
          tenure: card.tenure,
          dhPub: card.dhPub,
          inboxId: card.inboxId,
          ...(card.platform ? { platform: card.platform } : {}),
          receivedAt: deps.now(),
          expiresAt: invite.expiresAt,
        },
      ],
    }))
    if (returning) return
    notify({
      id: event.eventId,
      kind: 'claim',
      name: card.name,
      inviteId: invite.inviteId,
      seq: event.seq,
    })
  }

  function applyConfirmation(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number]
  ): boolean {
    const buddy = store
      .getState()
      .buddies.find(
        (candidate) =>
          candidate.status === 'awaitingConfirm' &&
          pairKeys(me, candidate).incoming.slotId === event.slotId
      )
    if (!buddy) return false
    try {
      const { incoming } = pairKeys(me, buddy)
      const body = pairConfirmedSchema.parse(
        decode(
          open(
            incoming.contentKey,
            event.blob,
            aad.event(me.inboxId, event.slotId, event.eventId)
          )
        )
      )
      store.setState((state) => ({
        buddies: state.buddies.map((b) =>
          b.inboxId === buddy.inboxId
            ? {
                ...b,
                name: body.name,
                avatar: body.avatar ?? b.avatar,
                tenure: body.tenure,
                status: 'active',
                expiresAt: undefined,
                reconnect: undefined,
              }
            : b
        ),
      }))
      notify({
        id: event.eventId,
        kind: 'paired',
        from: buddy.inboxId,
        name: body.name,
        seq: event.seq,
      })
      deps.onPaired?.({
        role: 'invitee',
        buddyPlatform: body.platform,
        ...(buddy.reconnect ? { reconnect: true as const } : {}),
      })

      addCardEdits(new Set([buddy.inboxId]))
      return true
    } catch {
      return false
    }
  }

  function applyCard(
    me: BuddyIdentity,
    card: RelaySyncResponse['cards'][number]
  ) {
    const buddy = store
      .getState()
      .buddies.find(
        (candidate) =>
          candidate.status === 'active' &&
          pairKeys(me, candidate).incoming.slotId === card.slotId
      )
    if (!buddy) return
    try {
      const { incoming } = pairKeys(me, buddy)
      const parsed = buddyCardSchema.parse(
        decode(
          open(
            incoming.contentKey,
            card.blob,
            aad.card(me.inboxId, card.slotId)
          )
        )
      )

      withdrawJoinRequests(
        Object.values(store.getState().askedToJoin)
          .filter(
            (request) =>
              request.to === buddy.inboxId &&
              !request.withdrawn &&
              !parsed.days.some(
                (day) =>
                  day.d === request.d &&
                  day.p.some((plan) => sameCardSlot(plan, request))
              )
          )
          .map((request) => request.id)
      )
      store.setState((state) => ({
        cards: {
          ...state.cards,
          [buddy.inboxId]: {
            name: parsed.name,
            updatedAt: parsed.updatedAt,
            receivedAt: deps.now(),
            days: parsed.days,
          },
        },
        buddies: state.buddies.map((b) =>
          b.inboxId === buddy.inboxId
            ? {
                ...b,
                name: parsed.name,
                avatar: parsed.avatar,
                tenure: parsed.tenure,
                streak: parsed.streak,

                badges: knownBadges(parsed.badges),

                pet: parsed.pet,
              }
            : b
        ),
      }))
    } catch {}
  }

  function shareIdFor(inboxId: string, key: string): string {
    return toB64u(
      sha256(utf8(`ww-buddies/v1/share|${inboxId}|${key}`)).slice(0, 16)
    )
  }

  function hasShareBudget(inboxId: string): boolean {
    const since = deps.now() - HOUR_MS
    const recent = (shareSends.get(inboxId) ?? []).filter((at) => at > since)
    shareSends.set(inboxId, recent)
    return recent.length < SHARE_EVENTS_PER_HOUR
  }

  function spendShareBudget(inboxId: string) {
    shareSends.set(inboxId, [...(shareSends.get(inboxId) ?? []), deps.now()])
  }

  async function sendEvent(
    me: BuddyIdentity,
    buddy: Buddy,
    kind: string,
    body: unknown,
    push = true,
    eventId = newId()
  ) {
    const { outgoing } = pairKeys(me, buddy)
    await relay.putEvent(writerAuth(buddy.inboxId, outgoing), {
      eventId,
      kind,
      blob: seal(
        outgoing.contentKey,
        json(body),
        aad.event(buddy.inboxId, outgoing.slotId, eventId),
        nonce()
      ),
      push,
    })
    if (push) lastAlertSentAt.set(buddy.inboxId, deps.now())
  }

  function fitEvent(invite: ShareInvite): ShareInvite {
    let fitted = invite
    const withDetails = (details: Partial<ShareInvite['details']>) => {
      fitted = { ...fitted, details: { ...fitted.details, ...details } }
    }
    for (;;) {
      const over = json(fitted).length - MAX_EVENT_PLAINTEXT_BYTES
      if (over <= 0) return fitted

      const pictured = fitted.people?.findLastIndex((guest) => guest.a)
      if (fitted.people && pictured !== undefined && pictured >= 0) {
        fitted = {
          ...fitted,
          people: fitted.people.map((guest, index) =>
            index === pictured ? { t: guest.t, n: guest.n } : guest
          ),
        }
        continue
      }
      const { photos, noteDoc, note } = fitted.details
      if (photos?.length) {
        withDetails({
          photos: photos.length > 1 ? photos.slice(0, -1) : undefined,
        })
        continue
      }
      if (noteDoc) {
        withDetails({ noteDoc: undefined })
        continue
      }
      if (!note) return fitted

      const kept = note
        .slice(0, Math.max(0, note.length - Math.ceil(over / 6)))
        .replace(/[\uD800-\uDBFF]$/, '')
      withDetails({ note: kept || undefined })
    }
  }

  async function uploadSharedPhoto(
    me: BuddyIdentity,
    image: RichTextImageAttrs,
    spec: OutgoingShareSpec
  ): Promise<SharedPhoto | null> {
    const now = deps.now()
    const until = spec.expiresAt
    const cached = store.getState().sharedPhotos[image.id]
    const ref = (photo: UploadedSharedPhoto): SharedPhoto => ({
      id: image.id,
      blob: photo.blob,
      token: photo.token,
      key: photo.key,
      w: photo.w,
      h: photo.h,
    })
    if (cached && sharedPhotoCovers(cached.expiresAt, until, now)) {
      return ref(cached)
    }
    const expiresAt = sharedPhotoExpiry(until, now)
    const file = await deps.readSharedPhoto?.(image)
    if (!file) return null
    const key = deps.randomBytes(32)
    const token = deps.randomBytes(32)
    const { sealed, blobId } = sealSharedPhoto(
      file.bytes,
      key,
      deps.randomBytes(12)
    )
    await relay.putBlob(ownerAuth(me), {
      blobId,
      data: sealed,
      expiresAt,
      readTokenHash: toB64u(sha256(token)),
    })
    const uploaded: UploadedSharedPhoto = {
      blob: blobId,
      key: toB64u(key),
      token: toB64u(token),
      expiresAt,
      w: file.width,
      h: file.height,
    }
    store.setState((state) => ({
      sharedPhotos: { ...state.sharedPhotos, [image.id]: uploaded },
    }))
    if (cached && cached.blob !== blobId && cached.expiresAt > now) {
      await relay.deleteBlobs(ownerAuth(me), [cached.blob]).catch(() => {})
    }
    return ref(uploaded)
  }

  async function sharedDetails(
    me: BuddyIdentity,
    spec: OutgoingShareSpec
  ): Promise<ShareInvite['details']> {
    if (!spec.noteDoc) return spec.details
    const photos: SharedPhoto[] = []
    if (store.getState().photosAvailable) {
      const images = new Map(
        richTextImages(spec.noteDoc).map((image) => [image.id, image])
      )
      for (const image of [...images.values()].slice(0, MAX_SHARED_PHOTOS)) {
        try {
          const photo = await uploadSharedPhoto(me, image, spec)
          if (photo) photos.push(photo)
        } catch (error) {
          if (isRelayError(error, 'photos_disabled')) {
            store.setState({ photosAvailable: false })
            break
          }

          if (isRelayError(error, 'no_buddies')) break
          if (isRelayError(error, 'cancelled')) throw error
        }
      }
    }
    const shared = new Set(photos.map((photo) => photo.id))
    const doc = mapRichTextImages(spec.noteDoc, (image) =>
      shared.has(image.id) ? image : null
    )
    return {
      ...spec.details,
      noteDoc: encodeSharedNoteDoc(doc),
      ...(photos.length ? { photos } : {}),
    }
  }

  async function pruneSharedPhotos(
    me: BuddyIdentity,
    specs: OutgoingShareSpec[]
  ) {
    const used = new Set(
      specs.flatMap((spec) =>
        spec.noteDoc
          ? richTextImages(spec.noteDoc).map((image) => image.id)
          : []
      )
    )
    const now = deps.now()
    const unused = Object.entries(store.getState().sharedPhotos).filter(
      ([id, photo]) => !used.has(id) || photo.expiresAt <= now
    )
    if (!unused.length) return
    const live = unused
      .filter(([, photo]) => photo.expiresAt > now)
      .map(([, photo]) => photo.blob)
    for (let start = 0; start < live.length; start += 50) {
      await relay
        .deleteBlobs(ownerAuth(me), live.slice(start, start + 50))
        .catch(() => {})
    }
    const gone = new Set(unused.map(([id]) => id))
    store.setState((state) => ({
      sharedPhotos: Object.fromEntries(
        Object.entries(state.sharedPhotos).filter(([id]) => !gone.has(id))
      ),
    }))
  }

  async function downloadSharedPhotos(call: RelayCallOptions) {
    const { hasSharedPhoto, saveSharedPhoto } = deps
    if (!hasSharedPhoto || !saveSharedPhoto) return
    const now = deps.now()
    const wanted = new Map<string, { from: string; photo: SharedPhoto }>()
    for (const share of Object.values(store.getState().incomingShares)) {
      if (share.expiresAt <= now) continue
      if (share.status === 'cancelled' || share.status === 'declined') continue
      for (const photo of share.details.photos ?? []) {
        wanted.set(localSharedPhotoId(photo.blob), { from: share.from, photo })
      }
    }
    let saved = 0
    for (const [localId, { from, photo }] of wanted) {
      cancelled(call)
      if (await hasSharedPhoto(localId)) continue
      try {
        const sealed = await relay.getBlob(
          { inboxId: from, blobId: photo.blob, token: photo.token },
          call
        )
        const bytes = openSharedPhoto(sealed, photo)
        if (!bytes) continue
        await saveSharedPhoto(localId, bytes)
        saved++
      } catch (error) {
        if (isRelayError(error, 'cancelled')) throw error
      }
    }
    if (saved) deps.onSharedPhotosSaved?.()
  }

  function shareRevs(
    previous: OutgoingShare | undefined,
    hash: string,
    now: number,
    version?: number
  ) {
    const kept = previous?.pending?.hash === hash ? previous.pending.revs : {}
    const floor = (previous?.lastRev ?? 0) + 1
    const fresh = Math.max(now, floor)

    const settled =
      version !== undefined && version >= MIN_SHARE_VERSION
        ? Math.max(version, floor)
        : fresh
    let lastRev = previous?.lastRev ?? 0
    const undone: Record<string, number> = {}
    return {
      fresh,

      take(inboxId: string, kind: string, alerts = false) {
        const rev = kept[`${inboxId}|${kind}`] ?? (alerts ? settled : fresh)
        lastRev = Math.max(lastRev, rev)
        return rev
      },
      leave(inboxId: string, kind: string, rev: number) {
        undone[`${inboxId}|${kind}`] = rev
      },
      saved(): Pick<OutgoingShare, 'lastRev' | 'pending'> {
        return {
          ...(lastRev > 0 ? { lastRev } : {}),
          ...(Object.keys(undone).length > 0
            ? { pending: { hash, revs: undone } }
            : {}),
        }
      },
    }
  }

  function adoptShares(keys?: readonly string[]) {
    const inboxId = knownInboxId()
    if (!inboxId || !deps.getShares || keys?.length === 0) return
    const now = deps.now()
    const state = store.getState()
    const isActive = (id: string) =>
      state.buddies.some((b) => b.inboxId === id && b.status === 'active')
    const adopted: Record<string, OutgoingShare> = {}
    for (const spec of deps.getShares()) {
      if (keys && !keys.includes(spec.key)) continue
      if (spec.expiresAt <= now || state.outgoingShares[spec.key]) continue
      const recipients = spec.recipients.filter(isActive)
      if (recipients.length === 0) continue
      const timing = shareTiming(spec.details)
      adopted[spec.key] = {
        shareId: shareIdFor(inboxId, spec.key),
        rsvpRev: spec.rsvpRev,
        occurrenceStart: occurrenceStart(spec),
        type: spec.type,
        endsAt: spec.endsAt,
        expiresAt: spec.expiresAt,
        sent: Object.fromEntries(
          recipients.map((id) => [id, ADOPTED_SHARE_HASH])
        ),
        sentTiming: Object.fromEntries(recipients.map((id) => [id, timing])),
        ...(spec.version !== undefined && spec.version >= MIN_SHARE_VERSION
          ? { lastRev: spec.version }
          : {}),
        adopted: adoptionHash(spec, isActive),
      }
    }
    if (Object.keys(adopted).length === 0) return
    store.setState((current) => ({
      outgoingShares: { ...current.outgoingShares, ...adopted },
    }))
  }

  const suggestions = createPlanSuggestions(
    deps,
    notify,
    shareIdForKey,
    deliverSuggestions,
    publishShares
  )

  function deliverSuggestions() {
    return outbox('suggestions', () =>
      suggestions.sendPending(async (buddy, body) => {
        if (buddy.local) return true
        if (!hasShareBudget(buddy.inboxId)) return false
        const me = await ensureInbox()
        try {
          await sendEvent(
            me,
            buddy,
            'share.reply',
            body,
            false,
            eventIdFor(
              'suggestion',
              me.inboxId,
              buddy.inboxId,
              body.id,
              body.rev
            )
          )
          spendShareBudget(buddy.inboxId)
          return true
        } catch (error) {
          endedByWrite(error, buddy.inboxId)
          return false
        }
      })
    )
  }

  function publishShares(): Promise<void> {
    return outbox('shares', sendShares)
  }

  async function guestList(
    shareId: string,
    going: string[],
    replies: Record<string, ReceivedReply>
  ): Promise<{ inboxId: string; guest?: ShareGuest }[]> {
    const list: { inboxId: string; guest?: ShareGuest }[] = []
    for (const inboxId of going) {
      const buddy = store
        .getState()
        .buddies.find((b) => b.inboxId === inboxId && b.status === 'active')
      const name = buddy?.name.trim().slice(0, 60)
      if (!buddy || !name || !replies[inboxId]?.listed) {
        list.push({ inboxId })
        continue
      }
      const avatar = replies[inboxId].photo
        ? await guestAvatar(buddy)
        : undefined
      list.push({
        inboxId,
        guest: {
          t: guestTag(shareId, inboxId),
          n: name,
          ...(avatar ? { a: avatar } : {}),
        },
      })
    }

    return list.sort((a, b) =>
      (a.guest?.n ?? '') + a.inboxId < (b.guest?.n ?? '') + b.inboxId ? -1 : 1
    )
  }

  async function guestAvatar(buddy: Buddy): Promise<ShareGuest['a']> {
    const { avatar } = buddy
    if (!avatar) return undefined
    if (avatar.t === 'emoji') return { t: 'emoji', v: avatar.v }
    if (!deps.shrinkAvatar) return undefined
    const source = toB64u(sha256(utf8(avatar.v))).slice(0, 22)
    const kept = store.getState().guestAvatars[buddy.inboxId]
    if (kept?.source === source) return { t: 'image', v: kept.data }
    const data = await deps.shrinkAvatar(avatar.v).catch(() => undefined)
    if (!data || data.length > MAX_GUEST_AVATAR_CHARS) return undefined
    store.setState((state) => ({
      guestAvatars: {
        ...state.guestAvatars,
        [buddy.inboxId]: { source, data },
      },
    }))
    return { t: 'image', v: data }
  }

  function invalidateGoing(shareId: string, rsvpRev: number) {
    const replies = store.getState().shareReplies[shareId]
    if (!replies) return
    const stale = new Set(
      Object.keys(replies).filter((id) => {
        const reply = replies[id]
        return reply.status === 'going' && (reply.rsvpRev ?? 0) < rsvpRev
      })
    )
    if (!stale.size) return
    store.setState((state) => ({
      shareReplies: {
        ...state.shareReplies,
        [shareId]: Object.fromEntries(
          Object.entries(replies).filter(([id]) => !stale.has(id))
        ),
      },
      notifications: state.notifications.filter(
        (n) =>
          n.kind !== 'shareReply' ||
          n.shareKey !== shareId ||
          !stale.has(n.from ?? '')
      ),
    }))
  }

  async function sendShares() {
    if (!deps.getShares || !displayName()) return
    const now = deps.now()
    const specs = deps.getShares().filter((spec) => spec.expiresAt > now)
    resolveJoinRequests(specs)
    suggestions.prune()
    const state = store.getState()
    if (
      specs.length === 0 &&
      Object.keys(state.outgoingShares).length === 0 &&
      Object.keys(state.unsentShares).length === 0
    )
      return
    const me = await identity()
    const activeBuddy = (inboxId: string) =>
      store
        .getState()
        .buddies.find((b) => b.inboxId === inboxId && b.status === 'active')
    let failure: unknown = null

    const notSent: Record<UnsentShareReason, Set<string>> = {
      suspended: new Set(),
      gone: new Set(),
    }

    const alerted = new Set<string>()
    const deliver = async (
      key: string,
      inboxId: string,
      kind: string,
      body: { id: string; rev: number },
      push = true,
      refused?: (reason: UnsentShareReason, name: string) => void
    ): Promise<'sent' | 'retry' | 'dropped'> => {
      const buddy = activeBuddy(inboxId)
      if (!buddy) return 'dropped'
      if (buddy.local) return 'sent'
      if (!hasShareBudget(inboxId)) return 'retry'
      const eventId = eventIdFor(
        'share',
        me.inboxId,
        inboxId,
        body.id,
        kind,
        body.rev
      )
      try {
        const series = occurrenceKeyParts(key)?.seriesId
        const group = series && `${inboxId}|${series}`
        const alert = push && (!group || !alerted.has(group))
        await sendEvent(me, buddy, kind, body, alert, eventId)
        if (alert && group) alerted.add(group)
        if (
          series &&
          kind === 'plan.cancel' &&
          store.getState().shareReplies[body.id]?.[inboxId]
        )
          store.setState((state) => ({
            shareReplies: {
              ...state.shareReplies,
              [body.id]: omitKey(state.shareReplies[body.id], inboxId),
            },
          }))
        spendShareBudget(inboxId)
        return 'sent'
      } catch (error) {
        if (isRelayError(error, 'gone') || isRelayError(error, 'sealed')) {
          endedByWrite(error, inboxId)
          return 'dropped'
        }
        const name = buddy.nickname ?? buddy.name

        if (isRelayError(error, 'not_found')) {
          if (refused) {
            refused('gone', name)
            notSent.gone.add(name)
          }
          endPairing(inboxId)
          return 'dropped'
        }
        failure ??= error
        if (refused && isRelayError(error, 'suspended')) {
          refused('suspended', name)
          notSent.suspended.add(name)
          return 'dropped'
        }
        return 'retry'
      }
    }

    const saveSent = (
      key: string,
      share: BuddiesState['outgoingShares'][string] | null
    ) =>
      store.setState((current) => ({
        outgoingShares: share
          ? { ...current.outgoingShares, [key]: share }
          : omitKey(current.outgoingShares, key),
      }))

    for (const source of specs) {
      const previous = store.getState().outgoingShares[source.key]
      const spec = { ...source }
      if (previous?.occurrenceStart) {
        const moved = previous.occurrenceStart !== occurrenceStart(spec)
        spec.rsvpRev =
          Math.max(
            previous.rsvpRev ?? 0,
            spec.rsvpRev ?? 0,
            moved && deps.planningEnabled?.() ? (spec.version ?? now) : 0
          ) || undefined
      }
      const shareId = shareIdFor(me.inboxId, spec.key)
      const recipients = new Set(spec.recipients.filter(activeBuddy))
      if (spec.rsvpRev && spec.endsAt > now)
        invalidateGoing(shareId, spec.rsvpRev)
      const replies =
        spec.type === 'plan' ? store.getState().shareReplies[shareId] : {}

      const going = [...recipients].filter(
        (inboxId) => replies?.[inboxId]?.status === 'going'
      )
      const listed = going.length > 0
      const ended = spec.endsAt <= now
      const suggestFor =
        spec.type === 'plan' &&
        !spec.recurring &&
        !ended &&
        deps.planningEnabled?.()
          ? (spec.version ?? 0)
          : undefined
      const decisions = store.getState().planSuggestions
      const decisionFor = (id: string) => {
        if (suggestFor === undefined) return
        const suggestion = decisions[incomingShareKey(id, shareId)]
        return suggestion?.base === suggestFor ? suggestion.decision : undefined
      }
      const personalized = listed || [...recipients].some(decisionFor)

      if (
        previous?.adopted !== undefined &&
        previous.adopted === adoptionHash(spec, activeBuddy) &&
        !personalized
      )
        continue

      if (ended && !Object.keys(previous?.sent ?? {}).length) continue
      const prefix = SHARE_KIND_PREFIX[spec.type]
      const details = await sharedDetails(me, spec)
      const content = {
        type: spec.type,
        details,
        expiresAt: spec.expiresAt,
        suggestFor,
        rsvpRev: spec.rsvpRev,
      }
      const hashOf = (value: unknown) => toB64u(sha256(json(value)))
      const hash = hashOf(content)
      const guests = listed
        ? await guestList(shareId, going, replies ?? {})
        : []

      const contentFor = (inboxId: string) => {
        const decision = decisionFor(inboxId)
        if (!listed && !decision) return content
        const others = guests.filter((guest) => guest.inboxId !== inboxId)
        const people = others.flatMap(({ guest }) => (guest ? [guest] : []))
        const more = others.length - people.length
        return {
          ...content,
          decision,
          ...(people.length > 0 ? { people } : {}),
          ...(more > 0 ? { more } : {}),
        }
      }

      const revs = shareRevs(
        previous,
        personalized
          ? hashOf([...recipients].sort().map((id) => [id, contentFor(id)]))
          : hash,
        now,
        spec.version
      )

      const timing = shareTiming(details)
      const sent = { ...previous?.sent }
      const sentTiming = { ...previous?.sentTiming }
      const unsent = store.getState().unsentShares[spec.key] ?? {}
      const unsentChanges: [string, string, UnsentShare | null][] = []
      const body = {
        v: 1 as const,
        id: shareId,
        type: spec.type,
        ...shareEventExpiry(spec),
        rsvpRev: spec.rsvpRev,
        details,
      }
      for (const inboxId of recipients) {
        const theirs = contentFor(inboxId)
        const theirHash = theirs === content ? hash : hashOf(theirs)
        if (sent[inboxId] === theirHash) continue

        if (unsent[inboxId]?.hash === theirHash) continue
        const update = sent[inboxId] !== undefined
        if (ended && !update) continue
        const kind = `${prefix}.${update ? 'update' : 'invite'}`
        const push = !ended && (!update || sentTiming[inboxId] !== timing)
        const rev = revs.take(inboxId, kind, push)
        const { people, more, decision } = theirs as {
          decision?: ShareInvite['decision']
          people?: ShareGuest[]
          more?: number
        }
        const outcome = await deliver(
          spec.key,
          inboxId,
          kind,
          fitEvent({ ...body, rev, people, more, suggestFor, decision }),
          push,
          (reason, name) =>
            unsentChanges.push([
              spec.key,
              inboxId,
              { reason, name, hash: theirHash, at: now },
            ])
        )
        if (outcome === 'sent') {
          sent[inboxId] = theirHash
          sentTiming[inboxId] = timing
          if (unsent[inboxId]) unsentChanges.push([spec.key, inboxId, null])
        } else if (outcome === 'retry') revs.leave(inboxId, kind, rev)
      }

      for (const [inboxId, entry] of Object.entries(unsent))
        if (
          !spec.recipients.includes(inboxId) &&
          (entry.reason !== 'gone' || activeBuddy(inboxId))
        )
          unsentChanges.push([spec.key, inboxId, null])
      for (const inboxId of Object.keys(sent)) {
        if (recipients.has(inboxId)) continue
        const kind = `${prefix}.cancel`
        const rev = revs.take(inboxId, kind, !ended)
        const cancel = { v: 1, id: shareId, rev, removed: true }

        const going =
          store.getState().shareReplies[shareId]?.[inboxId]?.status === 'going'
        if (
          (await deliver(spec.key, inboxId, kind, cancel, going && !ended)) !==
          'retry'
        ) {
          delete sent[inboxId]
          delete sentTiming[inboxId]
        } else revs.leave(inboxId, kind, rev)
      }
      setUnsent(unsentChanges)
      saveSent(spec.key, {
        shareId,
        rsvpRev: spec.rsvpRev,
        occurrenceStart: occurrenceStart(spec),
        type: spec.type,
        endsAt: spec.endsAt,
        expiresAt: spec.expiresAt,
        sent,
        sentTiming,
        ...revs.saved(),
      })
    }

    const wanted = new Set(specs.map((spec) => spec.key))
    for (const [key, share] of Object.entries(
      store.getState().outgoingShares
    )) {
      if (wanted.has(key)) continue
      const sent = { ...share.sent }
      const revs = shareRevs(share, 'deleted', now, deps.withdrawnAt?.(key))
      if (share.expiresAt > now) {
        const kind = `${SHARE_KIND_PREFIX[share.type]}.cancel`

        const ended =
          (share.endsAt ?? share.expiresAt - LEGACY_SHARE_RETENTION_MS) <= now
        for (const inboxId of Object.keys(sent)) {
          const rev = revs.take(inboxId, kind, !ended)
          const cancel = { v: 1, id: share.shareId, rev }
          if ((await deliver(key, inboxId, kind, cancel, !ended)) !== 'retry')
            delete sent[inboxId]
          else revs.leave(inboxId, kind, rev)
        }
      }
      const { pending: _pending, ...rest } = share
      saveSent(
        key,
        share.expiresAt > now && Object.keys(sent).length > 0
          ? { ...rest, sent, ...revs.saved() }
          : null
      )
    }

    const unsentChanges: [string, string, UnsentShare | null][] = []
    for (const [key, recipients] of Object.entries(
      store.getState().unsentShares
    )) {
      const spec = specs.find((candidate) => candidate.key === key)
      const endsAt = spec ? spec.endsAt : deps.shareEndsAt?.(key)
      for (const [inboxId, entry] of Object.entries(recipients))
        if (
          endsAt === undefined ||
          endsAt <= now ||
          (!spec && (entry.reason !== 'gone' || activeBuddy(inboxId)))
        )
          unsentChanges.push([key, inboxId, null])
    }
    if (unsentChanges.length > 0) setUnsent(unsentChanges)
    for (const reason of ['suspended', 'gone'] as const)
      if (notSent[reason].size > 0)
        deps.onSharesNotSent?.({ reason, names: [...notSent[reason]] })
    await pruneSharedPhotos(me, specs)
    if (failure) throw failure
  }

  function senderOf(me: BuddyIdentity, slotId: string): Buddy | undefined {
    return store
      .getState()
      .buddies.find(
        (candidate) =>
          candidate.status === 'active' &&
          pairKeys(me, candidate).incoming.slotId === slotId
      )
  }

  function openEvent(
    me: BuddyIdentity,
    buddy: Buddy,
    event: RelaySyncResponse['events'][number]
  ): unknown {
    return decode(
      open(
        pairKeys(me, buddy).incoming.contentKey,
        event.blob,
        aad.event(me.inboxId, event.slotId, event.eventId)
      )
    )
  }

  function applyShareEvent(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number]
  ) {
    const buddy = senderOf(me, event.slotId)
    if (!buddy) return
    const action = event.kind.split('.')[1]
    try {
      const body = openEvent(me, buddy, event)
      const source = { id: event.eventId, seq: event.seq }
      if (event.kind === 'share.reply') {
        const reply = shareReplySchema.safeParse(body)
        if (reply.success) applyReply(buddy, source, reply.data)
        else
          suggestions.receive(buddy, source, planSuggestionSchema.parse(body))
      } else if (action === 'cancel') {
        const cancel = shareCancelSchema.parse(body)
        applyCancel(buddy, source, cancel)
      } else if (action === 'invite' || action === 'update') {
        const invite = shareInviteSchema.parse(body)
        if (invite.type !== shareTypeOfKind(event.kind)) return
        applyInvite(buddy, source, invite)
      }
    } catch {}
  }

  function applyInvite(buddy: Buddy, source: EventSource, invite: ShareInvite) {
    const expiresAt = Math.max(invite.expiresAt, invite.keepUntil ?? 0)
    if (expiresAt <= deps.now()) return
    const key = incomingShareKey(buddy.inboxId, invite.id)
    const existing = store.getState().incomingShares[key]
    const reopened = !existing || existing.status === 'cancelled'
    const rsvpRev = invite.type === 'plan' ? invite.rsvpRev : undefined
    const scheduleChange = (rsvpRev ?? 0) - (existing?.rsvpRev ?? 0)
    if (!reopened && scheduleChange < 0) return
    if (
      existing &&
      existing.rev >= invite.rev &&
      (reopened || scheduleChange === 0)
    )
      return
    const reset =
      !reopened &&
      scheduleChange > 0 &&
      !hasSharedEventEnded(invite, deps.now())
    const reconfirm = reset && existing.status === 'going'
    const changed =
      reopened ||
      reset ||
      JSON.stringify(existing.details) !== JSON.stringify(invite.details)
    const share: IncomingShare = {
      from: buddy.inboxId,
      shareId: invite.id,
      type: invite.type,
      rev: invite.rev,
      details: invite.details,
      expiresAt,
      receivedAt: deps.now(),
      rsvpRev,
      status: reopened || reconfirm ? 'pending' : existing.status,
      cancelledRev: existing?.cancelledRev,
      unsentReplyRev:
        reopened || reconfirm ? undefined : existing.unsentReplyRev,
      replySendAt: reopened || reconfirm ? undefined : existing.replySendAt,
      ...(!reopened && invite.type === 'plan'
        ? {
            planChange: changed
              ? planChange(existing, invite.details, reset)
              : existing.planChange,
            personal: reset
              ? personalSettings(existing, deps.getPlans().dayPlans)
              : existing.personal,
          }
        : {}),
      ...suggestionOnUpdate(existing, invite),
      ...(invite.people ? { people: invite.people } : {}),
      ...(invite.more ? { more: invite.more } : {}),
      alertSeqs: [...(existing?.alertSeqs ?? []), source.seq].slice(
        -MAX_ALERT_SEQS
      ),
    }
    store.setState((state) => ({
      incomingShares: { ...state.incomingShares, [key]: share },

      askedToJoin:
        invite.type === 'plan'
          ? Object.fromEntries(
              Object.entries(state.askedToJoin).filter(
                ([, request]) =>
                  request.to !== buddy.inboxId ||
                  request.d !== invite.details.d ||
                  !matchesSharedSlot(request, invite.details)
              )
            )
          : state.askedToJoin,
    }))

    const result =
      share.suggestion?.result !== existing?.suggestion?.result
        ? share.suggestion?.result
        : undefined
    if ((!changed && !result) || hasSharedEventEnded(share, deps.now())) return

    if (reconfirm) deps.onPlanReconfirmation?.()

    const unseenInvite = store
      .getState()
      .notifications.some(
        (n) => n.shareKey === key && n.kind === 'shareInvite' && !n.read
      )

    store.setState((state) => ({
      notifications: state.notifications.filter(
        (n) => n.shareKey !== key || n.kind === 'shareReply'
      ),
    }))
    notify({
      ...source,
      kind:
        reopened || (unseenInvite && !reset) ? 'shareInvite' : 'shareUpdate',
      ...(result ? { suggestion: result } : {}),
      from: buddy.inboxId,
      name: buddy.name,
      shareKey: key,
      shareType: invite.type,
    })
  }

  function applyCancel(
    buddy: Buddy,
    source: EventSource,
    { id: shareId, rev, removed }: ShareCancel
  ) {
    const key = incomingShareKey(buddy.inboxId, shareId)
    const existing = store.getState().incomingShares[key]

    if (!existing || existing.rev > rev || existing.status === 'cancelled')
      return
    store.setState((state) => ({
      incomingShares: {
        ...state.incomingShares,
        [key]: {
          ...existing,
          rev,
          status: 'cancelled',
          cancelledRev: rev,
          suggestion: undefined,
        },
      },
      notifications: state.notifications.filter((n) => n.shareKey !== key),
    }))

    if (store.getState().answerMarks[key])
      markAnswer(key, { s: 'none', v: rev, r: 0, x: existing.expiresAt })

    if (removed && existing.status !== 'going') {
      if (existing.alertSeqs?.length) deps.dismissAlerts?.(existing.alertSeqs)
      return
    }
    if (hasSharedEventEnded(existing, deps.now())) return
    notify({
      ...source,
      kind: 'shareCancel',
      from: buddy.inboxId,
      name: buddy.name,
      shareKey: key,
      shareType: existing.type,
    })
  }

  function applyReply(
    buddy: Buddy,
    source: EventSource,
    reply: {
      id: string
      rev: number
      status: ShareReply
      rsvpRev?: number
      listed?: true
      photo?: true
    }
  ) {
    const previous = store.getState().shareReplies[reply.id]?.[buddy.inboxId]
    const share = Object.values(store.getState().outgoingShares).find(
      (candidate) => candidate.shareId === reply.id
    )
    const revision = reply.rsvpRev ?? 0
    if (revision < (share?.rsvpRev ?? 0)) return
    if (
      previous &&
      ((previous.rsvpRev ?? 0) > revision ||
        ((previous.rsvpRev ?? 0) === revision && previous.rev >= reply.rev))
    )
      return
    store.setState((state) => ({
      shareReplies: {
        ...state.shareReplies,
        [reply.id]: {
          ...state.shareReplies[reply.id],
          [buddy.inboxId]: {
            status: reply.status,
            rev: reply.rev,
            rsvpRev: reply.rsvpRev,
            at: deps.now(),
            ...(reply.status === 'going' && reply.listed
              ? { listed: true, ...(reply.photo ? { photo: true } : {}) }
              : {}),
          },
        },
      },
      notifications: state.notifications.filter(
        (n) =>
          !(
            n.kind === 'shareReply' &&
            !n.suggestion &&
            n.shareKey === reply.id &&
            n.from === buddy.inboxId
          )
      ),
    }))
    notify({
      ...source,
      kind: 'shareReply',
      from: buddy.inboxId,
      name: buddy.name,
      shareKey: reply.id,
      shareType: share?.type,
      reply: reply.status,
    })
  }

  async function replyToShare(
    key: string,
    status: ShareReply,
    { holdMs = 0 }: { holdMs?: number } = {}
  ) {
    const share = store.getState().incomingShares[key]
    if (!share || share.status === 'cancelled') return
    const now = deps.now()

    if (hasSharedEventEnded(share, now)) return
    const replyRev = Math.max(
      now,
      (store.getState().answerMarks[key]?.r ?? 0) + 1
    )
    store.setState((state) => ({
      incomingShares: {
        ...state.incomingShares,
        [key]: {
          ...share,
          status,
          planChange: undefined,
          unsentReplyRev: replyRev,
          replySendAt: holdMs > 0 ? now + holdMs : undefined,
        },
      },
      notifications: state.notifications.map((n) =>
        n.shareKey === key ? { ...n, read: true } : n
      ),
    }))

    markAnswer(key, {
      s: status,
      p: share.rsvpRev,
      v: share.rev,
      r: replyRev,
      x: share.expiresAt,
    })
    markNotifications(
      store
        .getState()
        .notifications.filter((n) => n.shareKey === key)
        .map((n) => n.id),
      'read'
    )
    if (holdMs > 0) return
    await deliverReplies().catch(() => {})
  }

  async function sendHeldReplies() {
    store.setState((state) => ({
      incomingShares: Object.fromEntries(
        Object.entries(state.incomingShares).map(([key, share]) => [
          key,
          share.replySendAt === undefined
            ? share
            : { ...share, replySendAt: undefined },
        ])
      ),
    }))
    await deliverReplies()
  }

  function deliverReplies(): Promise<void> {
    return outbox('replies', sendReplies)
  }

  async function sendReplies() {
    const now = deps.now()
    const unsent = Object.entries(store.getState().incomingShares).filter(
      ([, share]) =>
        share.unsentReplyRev !== undefined &&
        (share.replySendAt === undefined || share.replySendAt <= now)
    )
    if (unsent.length === 0) return
    const markSent = (key: string, rev: number) =>
      store.setState((state) => {
        const current = state.incomingShares[key]

        if (current?.unsentReplyRev !== rev) return state
        return {
          incomingShares: {
            ...state.incomingShares,
            [key]: {
              ...current,
              unsentReplyRev: undefined,
              replySendAt: undefined,
            },
          },
        }
      })
    const remoteUnsent: typeof unsent = []
    for (const entry of unsent) {
      const [key, share] = entry
      if (isLocalInbox(share.from)) markSent(key, share.unsentReplyRev!)
      else remoteUnsent.push(entry)
    }
    if (remoteUnsent.length === 0) return
    const me = await ensureInbox()
    let failure: unknown = null
    for (const [key, share] of remoteUnsent) {
      const rev = share.unsentReplyRev!
      const buddy = store
        .getState()
        .buddies.find((b) => b.inboxId === share.from && b.status === 'active')
      if (
        !buddy ||
        share.status === 'pending' ||
        share.status === 'cancelled'
      ) {
        markSent(key, rev)
        continue
      }

      if (!hasShareBudget(buddy.inboxId)) continue
      try {
        await sendEvent(
          me,
          buddy,
          'share.reply',
          {
            v: 1,
            id: share.shareId,
            rev,
            status: share.status,
            rsvpRev: share.rsvpRev,

            ...(share.status === 'going'
              ? {
                  listed: true,
                  ...(store.getState().sharing.photo ? { photo: true } : {}),
                }
              : {}),
          },
          true,

          eventIdFor('reply', me.inboxId, buddy.inboxId, share.shareId, rev)
        )
        spendShareBudget(buddy.inboxId)
        markSent(key, rev)
      } catch (error) {
        if (!endedByWrite(error, buddy.inboxId)) failure ??= error
      }
    }
    if (failure) throw failure
  }

  function joinRequestIdFor(
    inboxId: string,
    to: string,
    d: string,
    plan: BuddyCardDay['p'][number]
  ): string {
    const s = plan.s ?? `${plan.t ?? 'day'}-${plan.m}`
    return toB64u(
      sha256(utf8(`ww-buddies/v1/join|${inboxId}|${to}|${d}|${s ?? ''}`)).slice(
        0,
        16
      )
    )
  }

  async function askToJoin(
    to: string,
    d: string,
    plan: BuddyCardDay['p'][number],
    expiresAt: number
  ) {
    if (expiresAt - deps.now() < JOIN_REQUEST_LEAD_MS) return
    const local = isLocalInbox(to)
    const senderInboxId = local
      ? (knownInboxId() ?? 'local')
      : (await ensureInbox()).inboxId
    const id = joinRequestIdFor(senderInboxId, to, d, plan)
    store.setState((state) => {
      const existing = state.askedToJoin[id]
      if (existing && !existing.withdrawn) return state
      const open = Object.values(state.askedToJoin).filter(
        (request) => request.to === to && !request.withdrawn
      )
      if (open.length >= MAX_OPEN_JOIN_REQUESTS) return state
      const rev = nextRev(existing)
      return {
        askedToJoin: {
          ...state.askedToJoin,
          [id]: existing
            ? {
                ...existing,
                withdrawn: undefined,
                rev,
                ...(local
                  ? { sentRev: rev, attempted: true, pushed: true }
                  : {}),
              }
            : {
                to,
                id,
                d,
                ...(plan.s === undefined ? {} : { s: plan.s }),
                ...(plan.t ? { t: plan.t } : {}),
                m: plan.m,
                expiresAt,
                askedAt: rev,
                rev,
                ...(local ? { sentRev: rev } : {}),
                attempted: local,
                pushed: local,
              },
        },
      }
    })
    if (local) return
    await deliverJoinRequests().catch(() => {})
  }

  function nextRev(request: OutgoingJoinRequest | undefined) {
    return Math.max(deps.now(), (request?.rev ?? 0) + 1)
  }

  async function withdrawJoinRequest(id: string) {
    withdrawJoinRequests([id])
    await deliverJoinRequests().catch(() => {})
  }

  function withdrawJoinRequests(ids: string[]) {
    store.setState((state) => {
      const askedToJoin = { ...state.askedToJoin }
      for (const id of ids) {
        const request = askedToJoin[id]
        if (request && !request.withdrawn)
          askedToJoin[id] = {
            ...request,
            withdrawn: true,
            rev: nextRev(request),
          }
      }
      return { askedToJoin }
    })
  }

  function shouldAlert(request: OutgoingJoinRequest): boolean {
    if (request.pushed) return false
    if (request.alertRev !== undefined) return request.alertRev === request.rev
    const since = deps.now() - DAY_MS
    const alerted = Object.values(store.getState().askedToJoin).filter(
      (other) =>
        other.to === request.to &&
        other.id !== request.id &&
        other.alertRev !== undefined &&
        other.alertRev > since
    )
    return alerted.length < JOIN_REQUEST_ALERTS_PER_DAY
  }

  function deliverJoinRequests(): Promise<void> {
    const run = joinDelivery.then(sendJoinRequests)
    joinDelivery = run.catch(() => {})
    return run
  }

  async function sendJoinRequests() {
    const waiting = Object.values(store.getState().askedToJoin).filter(
      (request) => request.sentRev !== request.rev
    )
    if (waiting.length === 0) return
    const update = (
      id: string,
      change: (current: OutgoingJoinRequest) => Partial<OutgoingJoinRequest>
    ) =>
      store.setState((state) => {
        const current = state.askedToJoin[id]
        if (!current) return state
        return {
          askedToJoin: {
            ...state.askedToJoin,
            [id]: { ...current, ...change(current) },
          },
        }
      })

    const markSent = (id: string, rev: number) =>
      update(id, (current) => (current.rev === rev ? { sentRev: rev } : {}))
    const remoteWaiting: OutgoingJoinRequest[] = []
    for (const request of waiting) {
      if (isLocalInbox(request.to)) markSent(request.id, request.rev)
      else remoteWaiting.push(request)
    }
    if (remoteWaiting.length === 0) return
    const me = await ensureInbox()
    let failure: unknown = null
    for (const waitingRequest of remoteWaiting) {
      let request = waitingRequest
      const buddy = store
        .getState()
        .buddies.find((b) => b.inboxId === request.to && b.status === 'active')
      if (!buddy) {
        store.setState((state) => ({
          askedToJoin: omitKey(state.askedToJoin, request.id),
        }))
        continue
      }

      if (
        !request.withdrawn &&
        request.expiresAt - deps.now() < JOIN_REQUEST_LEAD_MS
      ) {
        withdrawJoinRequests([request.id])
        request = store.getState().askedToJoin[request.id]
      }

      if (request.withdrawn && !request.attempted) {
        markSent(request.id, request.rev)
        continue
      }

      if (!hasShareBudget(buddy.inboxId)) continue
      try {
        if (request.withdrawn) {
          const cancel = { v: 1, id: request.id, rev: request.rev }
          await sendEvent(me, buddy, JOIN_CANCEL_KIND, cancel, false)
        } else {
          const alert = shouldAlert(request)
          const eventId = alert ? (request.alertEventId ?? newId()) : newId()

          update(request.id, () => ({
            attempted: true,
            ...(alert ? { alertEventId: eventId, alertRev: request.rev } : {}),
          }))
          const { slotId } = pairKeys(me, buddy).outgoing
          await sendEvent(
            me,
            buddy,
            joinRequestKind(slotId),
            {
              v: 1,
              id: request.id,
              rev: request.rev,
              d: request.d,
              ...(request.s === undefined ? {} : { s: request.s }),
              m: request.m,
              ...(request.t ? { t: request.t } : {}),
              expiresAt: request.expiresAt,
            },
            alert,
            eventId
          )
          if (alert) update(request.id, () => ({ pushed: true }))
        }
        spendShareBudget(buddy.inboxId)
        markSent(request.id, request.rev)
      } catch (error) {
        if (!endedByWrite(error, buddy.inboxId)) failure ??= error
      }
    }
    if (failure) throw failure
  }

  function applyJoinEvent(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number]
  ) {
    const buddy = senderOf(me, event.slotId)
    if (!buddy) return
    try {
      const body = openEvent(me, buddy, event)
      if (event.kind === JOIN_CANCEL_KIND) {
        const cancel = shareCancelSchema.parse(body)
        const key = incomingJoinRequestKey(buddy.inboxId, cancel.id)
        const existing = store.getState().joinRequests[key]

        if (!existing || existing.rev > cancel.rev) return

        store.setState((state) => ({
          joinRequests: {
            ...state.joinRequests,
            [key]: { ...existing, rev: cancel.rev, withdrawn: true },
          },
          notifications: state.notifications.filter((n) => n.shareKey !== key),
        }))
        return
      }
      const request = joinRequestSchema.parse(body)

      const start = atMinutesOfDay(
        moment(request.d, 'YYYY-MM-DD'),
        request.s ?? DEFAULT_START_TIME_IN_MINUTES
      ).valueOf()
      const expiresAt = Math.min(request.expiresAt, start + DAY_MS)
      if (expiresAt <= deps.now()) return
      if (start > deps.now() + (BUDDY_CARD_HORIZON_DAYS + 1) * DAY_MS) return
      const key = incomingJoinRequestKey(buddy.inboxId, request.id)
      const existing = store.getState().joinRequests[key]
      if (existing && existing.rev >= request.rev) return
      store.setState((state) => ({
        joinRequests: {
          ...state.joinRequests,
          [key]: {
            from: buddy.inboxId,
            id: request.id,
            rev: request.rev,
            d: request.d,
            ...(request.s === undefined ? {} : { s: request.s }),
            ...(request.t ? { t: request.t } : {}),
            ...(request.m === undefined ? {} : { m: request.m }),
            expiresAt,
            receivedAt: existing?.receivedAt ?? deps.now(),
            ...(existing?.dismissed ? { dismissed: true } : {}),
          },
        },
      }))

      if (existing && !existing.withdrawn) return
      if (existing?.dismissed) return
      notify(
        {
          id: event.eventId,
          seq: event.seq,
          kind: 'joinRequest',
          from: buddy.inboxId,
          name: buddy.name,
          shareKey: key,
        },

        !!existing || !alertsFor(buddy.inboxId).joinRequests
      )
    } catch {}
  }

  function dismissJoinRequest(key: string) {
    const request = store.getState().joinRequests[key]
    if (!request) return
    const entries = store
      .getState()
      .notifications.filter((n) => n.shareKey === key)
      .map((n) => n.id)
    store.setState((state) => ({
      joinRequests: {
        ...state.joinRequests,
        [key]: { ...request, dismissed: true },
      },
      notifications: state.notifications.filter((n) => n.shareKey !== key),
    }))
    markNotifications(entries, 'dismissed')
  }

  function resolveJoinRequests(specs: OutgoingShareSpec[]) {
    const answered = Object.entries(store.getState().joinRequests)
      .filter(([, request]) =>
        specs.some(
          (spec) =>
            spec.type === 'plan' &&
            spec.details.d === request.d &&
            matchesSharedSlot(request, spec.details) &&
            spec.recipients.includes(request.from)
        )
      )
      .map(([key]) => key)
    if (answered.length === 0) return
    store.setState((state) => ({
      joinRequests: Object.fromEntries(
        Object.entries(state.joinRequests).filter(
          ([key]) => !answered.includes(key)
        )
      ),
      notifications: state.notifications.filter(
        (n) => n.kind !== 'joinRequest' || !answered.includes(n.shareKey ?? '')
      ),
    }))
  }

  async function joinRequestPushKinds(): Promise<JoinRequestPushKind[]> {
    const { buddies } = store.getState()
    const alerting = buddies.filter(
      (buddy) =>
        buddy.status === 'active' &&
        !buddy.local &&
        alertsFor(buddy.inboxId).joinRequests
    )
    if (alerting.length === 0) return []
    const me = await identity()
    return alerting.map((buddy) =>
      joinRequestKind(pairKeys(me, buddy).incoming.slotId)
    )
  }

  function badgeEventId(
    me: BuddyIdentity,
    to: string,
    badges: readonly SharedBadge[]
  ): string {
    const keys = badges.map(sharedBadgeKey).sort().join(',')
    return toB64u(
      sha256(utf8(`ww-buddies/v1/badge|${me.inboxId}|${to}|${keys}`)).slice(
        0,
        16
      )
    )
  }

  async function announceBadges(keys: readonly BadgeKey[]) {
    if (!(deps.isEnabled?.() ?? true)) return
    const best = new Map<string, SharedBadge>()
    for (const key of keys) {
      const parsed = parseBadgeKey(key)
      if (!parsed?.level) continue
      const held = best.get(parsed.art)
      if (!held || (held.l ?? 0) < parsed.level)
        best.set(parsed.art, { c: parsed.art, l: parsed.level })
    }
    if (best.size === 0 || sharingPaused()) return
    const state = store.getState()

    if (state.registeredInboxId === null) return
    const recipients = state.buddies
      .filter(
        (buddy) =>
          buddy.status === 'active' && !buddy.local && badgesGoTo(buddy)
      )
      .map((buddy) => buddy.inboxId)
    if (recipients.length === 0) return
    const badges = sortedForAnnouncement([...best.values()])
    const id = badges.map(sharedBadgeKey).sort().join(',')
    if (state.badgeAnnouncements.some((announcement) => announcement.id === id))
      return
    store.setState((current) => ({
      badgeAnnouncements: [
        ...current.badgeAnnouncements,
        {
          id,
          badges,
          createdAt: deps.now(),
          recipients,
          sent: {},
          alerted: {},
        },
      ].slice(-MAX_BADGE_ANNOUNCEMENTS),
    }))
    await deliverBadgeAnnouncements().catch(() => {})
  }

  function dropBadgeAnnouncements() {
    if (store.getState().badgeAnnouncements.length > 0)
      store.setState({ badgeAnnouncements: [] })
  }

  function pruneBadgeAnnouncements() {
    const now = deps.now()
    const { badgeAnnouncements, buddies } = store.getState()
    const owed = (inboxId: string) => {
      const buddy = buddies.find((b) => b.inboxId === inboxId)
      return !!buddy && badgesGoTo(buddy)
    }
    const kept = badgeAnnouncements.filter(
      (announcement) =>
        announcement.createdAt + BADGE_ANNOUNCEMENT_TTL_MS > now &&
        announcement.recipients.some((id) => !announcement.sent[id] && owed(id))
    )
    if (kept.length !== badgeAnnouncements.length)
      store.setState({ badgeAnnouncements: kept })
  }

  function deliverBadgeAnnouncements(): Promise<void> {
    const run = badgeDelivery.then(sendBadgeAnnouncements)
    badgeDelivery = run.catch(() => {})
    return run
  }

  function retryBadgesAt(at: number) {
    if (!deps.later || (badgeRetryAt !== null && badgeRetryAt <= at)) return
    badgeRetryAt = at
    deps.later(
      () => {
        if (badgeRetryAt === at) badgeRetryAt = null
        void deliverBadgeAnnouncements().catch(() => {})
        void deliverBadgeReactions().catch(() => {})
      },
      Math.max(0, at - deps.now())
    )
  }

  function shouldDeferBadgeAlert(inboxId: string, alert: boolean): boolean {
    const lastSent = lastAlertSentAt.get(inboxId)
    if (lastSent === undefined) return false
    const sinceLastSent = deps.now() - lastSent
    if (alert && sinceLastSent >= 0 && sinceLastSent < RELAY_ALERT_SPACING_MS) {
      retryBadgesAt(lastSent + RELAY_ALERT_SPACING_MS)
      return true
    }
    return false
  }

  async function sendBadgeAnnouncements() {
    pruneBadgeAnnouncements()
    if (store.getState().badgeAnnouncements.length === 0) return

    if (!(deps.isEnabled?.() ?? true)) return
    const me = await ensureInbox()
    const current = (id: string) =>
      store.getState().badgeAnnouncements.find((a) => a.id === id)
    const update = (
      id: string,
      change: (announcement: BadgeAnnouncement) => Partial<BadgeAnnouncement>
    ) =>
      store.setState((state) => ({
        badgeAnnouncements: state.badgeAnnouncements.map((announcement) =>
          announcement.id === id
            ? { ...announcement, ...change(announcement) }
            : announcement
        ),
      }))
    let failure: unknown = null
    for (const { id, recipients } of store.getState().badgeAnnouncements) {
      for (const inboxId of recipients) {
        const announcement = current(id)
        if (
          !announcement ||
          announcement.sent[inboxId] ||
          !announcement.recipients.includes(inboxId)
        )
          continue
        const buddy = store
          .getState()
          .buddies.find((b) => b.inboxId === inboxId && b.status === 'active')

        if (
          !buddy ||
          !badgesGoTo(buddy) ||
          sharingPaused() ||
          !hasShareBudget(inboxId)
        )
          continue
        const lastAlert = store.getState().lastBadgeAlertAt[inboxId]
        const alert =
          !!announcement.alerted[inboxId] ||
          lastAlert === undefined ||
          deps.now() - lastAlert >= BADGE_ALERT_INTERVAL_MS

        if (shouldDeferBadgeAlert(inboxId, alert)) continue
        if (alert && !announcement.alerted[inboxId]) {
          store.setState((state) => ({
            lastBadgeAlertAt: {
              ...state.lastBadgeAlertAt,
              [inboxId]: deps.now(),
            },
          }))
          update(id, (a) => ({ alerted: { ...a.alerted, [inboxId]: true } }))
        }
        try {
          await sendEvent(
            me,
            buddy,
            BADGE_PUSH_KIND,
            { v: 1, badges: announcement.badges },
            alert,
            badgeEventId(me, inboxId, announcement.badges)
          )
          spendShareBudget(inboxId)
          update(id, (a) => ({ sent: { ...a.sent, [inboxId]: true } }))
        } catch (error) {
          if (!endedByWrite(error, inboxId)) failure ??= error
        }
      }
    }
    pruneBadgeAnnouncements()
    if (failure) throw failure
  }

  function applyBadgeEvent(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number],

    firstSync: boolean
  ) {
    const buddy = senderOf(me, event.slotId)
    if (!buddy) return

    if (store.getState().seenBadgeEvents[event.eventId] !== undefined) return
    let badges: SharedBadge[]
    try {
      const body = badgeNewSchema.parse(openEvent(me, buddy, event))
      badges = sortedForAnnouncement(knownBadges(body.badges))
    } catch {
      return
    }
    const now = deps.now()
    store.setState((state) => ({
      seenBadgeEvents: {
        ...Object.fromEntries(
          Object.entries(state.seenBadgeEvents).filter(
            ([, at]) => at + SEEN_BADGE_EVENT_TTL_MS > now
          )
        ),
        [event.eventId]: now,
      },
      buddies:
        badges.length === 0
          ? state.buddies
          : state.buddies.map((b) =>
              b.inboxId === buddy.inboxId
                ? { ...b, badges: withNewBadges(b.badges ?? [], badges) }
                : b
            ),
    }))
    if (badges.length === 0 || !(deps.showBadges?.() ?? true)) return

    const at = Number.isFinite(event.createdAt)
      ? Math.min(event.createdAt, now)
      : now
    notify(
      {
        id: event.eventId,
        seq: event.seq,
        kind: 'badge',
        from: buddy.inboxId,
        name: buddy.name,
        badges,
        at,
      },

      !alertsFor(buddy.inboxId).badges || firstSync || at <= now - DAY_MS
    )
  }

  function badgePushKinds(): BadgePushKind[] {
    return badgeAlertsOn() ? [BADGE_PUSH_KIND, BADGE_REACTION_PUSH_KIND] : []
  }

  function badgeAlertsOn(): boolean {
    const { badgeNotifications, alertOverrides } = store.getState()
    return (
      (deps.showBadges?.() ?? true) &&
      (badgeNotifications ||
        Object.values(alertOverrides).some((alerts) => alerts.badges))
    )
  }

  function badgeReactionEventId(
    me: BuddyIdentity,
    to: string,
    key: string,
    rev: number
  ): string {
    return toB64u(
      sha256(
        utf8(`ww-buddies/v1/badge-reaction|${me.inboxId}|${to}|${key}|${rev}`)
      ).slice(0, 16)
    )
  }

  async function reactToBadge(
    inboxId: string,
    badge: SharedBadge,
    emoji: BadgeReactionEmoji
  ) {
    if (!(deps.showBadges?.() ?? true)) return
    if (!isBadgeReactionEmoji(emoji)) return
    const [known] = knownBadges([badge])
    const state = store.getState()
    const buddy = state.buddies.find(
      (b) => b.inboxId === inboxId && b.status === 'active'
    )
    if (!known || !buddy || !holdsBadge(buddy.badges, known)) return
    if (
      !buddy.local &&
      (!(deps.isEnabled?.() ?? true) || state.registeredInboxId === null)
    )
      return
    const key = sharedBadgeKey(known)
    const existing = state.sentBadgeReactions[inboxId]?.[key]
    if (existing?.e !== emoji) {
      const now = deps.now()
      const rev = Math.max(now, (existing?.rev ?? 0) + 1)
      const reaction: SentBadgeReaction = {
        ...existing,
        e: emoji,

        rev,
        ...(buddy.local ? { sentRev: rev } : {}),
        at: now,
      }
      store.setState((current) => ({
        sentBadgeReactions: {
          ...current.sentBadgeReactions,
          [inboxId]: {
            ...current.sentBadgeReactions[inboxId],
            [key]: reaction,
          },
        },
      }))
    }
    if (buddy.local) return
    await deliverBadgeReactions().catch(() => {})
  }

  function deliverBadgeReactions(): Promise<void> {
    const run = badgeDelivery.then(sendBadgeReactions)
    badgeDelivery = run.catch(() => {})
    return run
  }

  async function sendBadgeReactions() {
    const now = deps.now()
    const waiting = Object.entries(store.getState().sentBadgeReactions).flatMap(
      ([inboxId, reactions]) =>
        Object.entries(reactions)
          .filter(
            ([, reaction]) =>
              reaction.sentRev !== reaction.rev &&
              reaction.at + BADGE_ANNOUNCEMENT_TTL_MS > now
          )
          .map(([key]) => ({ inboxId, key }))
    )
    if (waiting.length === 0) return

    const update = (
      inboxId: string,
      key: string,
      change: (reaction: SentBadgeReaction) => Partial<SentBadgeReaction>
    ) =>
      store.setState((state) => {
        const current = state.sentBadgeReactions[inboxId]?.[key]
        if (!current) return state
        return {
          sentBadgeReactions: {
            ...state.sentBadgeReactions,
            [inboxId]: {
              ...state.sentBadgeReactions[inboxId],
              [key]: { ...current, ...change(current) },
            },
          },
        }
      })
    const remoteWaiting: typeof waiting = []
    for (const item of waiting) {
      const reaction =
        store.getState().sentBadgeReactions[item.inboxId]?.[item.key]
      if (reaction && isLocalInbox(item.inboxId))
        update(item.inboxId, item.key, () => ({ sentRev: reaction.rev }))
      else remoteWaiting.push(item)
    }
    if (remoteWaiting.length === 0) return

    if (!(deps.isEnabled?.() ?? true)) return
    const me = await ensureInbox()
    let failure: unknown = null
    for (const { inboxId, key } of remoteWaiting) {
      const reaction = store.getState().sentBadgeReactions[inboxId]?.[key]
      const parsed = parseBadgeKey(key)
      if (!reaction || !parsed || reaction.sentRev === reaction.rev) continue
      const buddy = store
        .getState()
        .buddies.find((b) => b.inboxId === inboxId && b.status === 'active')

      if (!buddy || !hasShareBudget(inboxId)) continue
      const { rev } = reaction

      const lastAlert = store.getState().lastBadgeReactionAlertAt[inboxId]
      const alert =
        reaction.alertRev === rev ||
        lastAlert === undefined ||
        deps.now() - lastAlert >= BADGE_ALERT_INTERVAL_MS

      if (shouldDeferBadgeAlert(inboxId, alert)) continue
      if (alert && reaction.alertRev !== rev) {
        store.setState((state) => ({
          lastBadgeReactionAlertAt: {
            ...state.lastBadgeReactionAlertAt,
            [inboxId]: deps.now(),
          },
        }))
        update(inboxId, key, () => ({ alertRev: rev }))
      }
      try {
        await sendEvent(
          me,
          buddy,
          BADGE_REACTION_PUSH_KIND,
          {
            v: 1,
            badge: parsed.level
              ? { c: parsed.art, l: parsed.level }
              : { c: parsed.art },
            e: reaction.e,
            rev,
          },
          alert,
          badgeReactionEventId(me, inboxId, key, rev)
        )
        spendShareBudget(inboxId)

        update(inboxId, key, (current) =>
          current.rev === rev ? { sentRev: rev } : {}
        )
      } catch (error) {
        if (!endedByWrite(error, inboxId)) failure ??= error
      }
    }
    if (failure) throw failure
  }

  function applyBadgeReactionEvent(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number],

    firstSync: boolean
  ) {
    const buddy = senderOf(me, event.slotId)
    if (!buddy) return
    let body: { badge: SharedBadge; e: BadgeReactionEmoji; rev: number }
    try {
      const parsed = badgeReactionSchema.parse(openEvent(me, buddy, event))
      const [badge] = knownBadges([parsed.badge])
      if (!badge) return
      body = { ...parsed, badge }
    } catch {
      return
    }
    if (!(deps.showBadges?.() ?? true)) return
    if (!holdsBadge(deps.getProfile().badges, body.badge)) return
    const key = sharedBadgeKey(body.badge)
    const existing = store.getState().badgeReactions[key]?.[buddy.inboxId]

    if (existing && existing.rev >= body.rev) return
    const now = deps.now()
    const at = Number.isFinite(event.createdAt)
      ? Math.min(event.createdAt, now)
      : now

    const same = existing !== undefined && existing.e === body.e
    store.setState((state) => ({
      badgeReactions: {
        ...state.badgeReactions,
        [key]: {
          ...state.badgeReactions[key],
          [buddy.inboxId]: {
            e: body.e,
            at: same ? existing.at : at,
            rev: body.rev,
          },
        },
      },

      notifications: same
        ? state.notifications
        : state.notifications.filter(
            (n) =>
              !(
                n.kind === 'badgeReaction' &&
                n.from === buddy.inboxId &&
                n.badges?.some((b) => sharedBadgeKey(b) === key)
              )
          ),
    }))
    if (same) return
    notify(
      {
        id: event.eventId,
        seq: event.seq,
        kind: 'badgeReaction',
        from: buddy.inboxId,
        name: buddy.name,
        badges: [body.badge],
        reaction: body.e,
        at,
      },

      !alertsFor(buddy.inboxId).badges || firstSync || at <= now - DAY_MS
    )
  }

  const activeBuddy = (inboxId: string) =>
    store
      .getState()
      .buddies.find(
        (b) => b.inboxId === inboxId && b.status === 'active' && !b.local
      )

  const spaceDeps = (family: SpaceFamily): BuddiesSpaceDeps | undefined =>
    family === 'territory' ? deps.territories : deps.cars

  const isOnInvite = (invite: IncomingCarInvite) =>
    spaceDeps(familyOfInvite(invite))?.isOnCar?.(invite.spaceId) ?? false

  function queueCarEvent(
    me: BuddyIdentity,
    event: Omit<OutgoingCarEventInput, 'eventId'>
  ) {
    const eventId = (
      familyOfKind(event.kind) === 'territory'
        ? territoryEventId
        : inviteEventId
    )(event.kind, me.inboxId, event.to, event.inviteId)
    store.setState((state) => ({
      carEvents: {
        ...state.carEvents,
        [eventId]: {
          ...event,
          eventId,
          queuedAt: deps.now(),

          ...(state.carEvents[eventId]?.attempted ? { attempted: true } : {}),
        },
      },
    }))
  }

  const customEventListeners = new Set<(event: CustomRelayEvent) => void>()

  function onCustomEvent(
    listener: (event: CustomRelayEvent) => void
  ): () => void {
    customEventListeners.add(listener)
    return () => {
      customEventListeners.delete(listener)
    }
  }

  async function sendCustomEvent(
    to: string,
    kind: string,
    body: unknown,
    options?: { push?: boolean; eventId?: string }
  ): Promise<boolean> {
    const buddy = activeBuddy(to)
    if (!buddy) return false
    const me = await ensureInbox()
    const current = activeBuddy(to)
    if (!current) return false
    await sendEvent(
      me,
      current,
      kind,
      body,
      options?.push ?? true,
      options?.eventId ?? newId()
    )
    return true
  }

  function markCarEventSeen(eventId: string, now = deps.now()) {
    store.setState((state) => ({
      seenCarEvents: {
        ...Object.fromEntries(
          Object.entries(state.seenCarEvents).filter(
            ([, seenAt]) => seenAt + SEEN_CAR_EVENT_TTL_MS > now
          )
        ),
        [eventId]: now,
      },
    }))
  }

  function applyCustomRelayEvent(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number]
  ) {
    const buddy = senderOf(me, event.slotId)
    if (!buddy) return
    if (store.getState().seenCarEvents[event.eventId] !== undefined) return
    let body: unknown
    try {
      body = openEvent(me, buddy, event)
    } catch {
      return
    }
    const now = deps.now()
    markCarEventSeen(event.eventId, now)
    const payload: CustomRelayEvent = {
      from: buddy.inboxId,
      fromName: buddy.nickname || buddy.name,
      kind: event.kind,
      eventId: event.eventId,
      createdAt: Number.isFinite(event.createdAt)
        ? Math.min(event.createdAt, now)
        : now,
      seq: event.seq,
      body,
    }
    for (const listener of customEventListeners) listener(payload)
  }

  async function sendCarInvite(
    to: string,
    invite: CarInvitePayload
  ): Promise<boolean> {
    if (!activeBuddy(to)) return false
    const me = await ensureInbox()

    if (!activeBuddy(to)) return false

    inviteSecrets.put(sentInviteSecretId(invite.inviteId), {
      joinSecret: invite.joinSecret,
      key: invite.key,
    })
    queueCarEvent(me, {
      kind: 'car.invite',
      to,
      spaceId: invite.spaceId,
      inviteId: invite.inviteId,
      body: {
        v: 1,
        id: invite.spaceId,
        rev: deps.now(),
        inviteId: invite.inviteId,
        epoch: invite.epoch,
        name: invite.name,
        people: invite.people,
        expiresAt: invite.expiresAt,
      },
      push: true,
      expiresAt: invite.expiresAt,
    })
    await deliverCarEvents().catch(() => {})
    return true
  }

  async function sendTerritoryInvite(
    to: string,
    invite: TerritoryInviteSend
  ): Promise<boolean> {
    if (!activeBuddy(to)) return false
    const me = await ensureInbox()
    if (!activeBuddy(to)) return false
    inviteSecrets.put(sentInviteSecretId(invite.inviteId), {
      joinSecret: invite.joinSecret,
      key: invite.key,
    })
    queueCarEvent(me, {
      kind: 'territory.invite',
      to,
      spaceId: invite.spaceId,
      inviteId: invite.inviteId,
      body: {
        v: 1,
        id: invite.spaceId,
        rev: deps.now(),
        inviteId: invite.inviteId,
        epoch: invite.epoch,
        title: invite.title,
        streets: invite.streets,
        handoff: invite.handoff,
        people: invite.people,
        expiresAt: invite.expiresAt,
      },
      push: true,
      expiresAt: invite.expiresAt,
    })
    await deliverCarEvents().catch(() => {})
    return true
  }

  async function sendTerritoryCancel(
    to: string,
    invite: Pick<OpenCarInvite, 'spaceId' | 'inviteId' | 'expiresAt'>
  ) {
    if (!activeBuddy(to)) return
    const me = await ensureInbox()
    if (!queueCarCancel(me, to, invite, 'territory')) return
    await deliverCarEvents().catch(() => {})
  }

  async function sendTerritoryHandoff(
    to: string,
    handoff: TerritoryHandoffSend
  ): Promise<boolean> {
    if (!activeBuddy(to)) return false
    const me = await ensureInbox()
    if (!activeBuddy(to)) return false
    const now = deps.now()
    queueCarEvent(me, {
      kind: 'territory.handoff',
      to,
      spaceId: handoff.spaceId,
      inviteId: `${handoff.scopeId}|${handoff.since}`,
      body: {
        v: 1,
        id: handoff.spaceId,
        rev: now,
        scopeId: handoff.scopeId,
        street: handoff.street,
      },
      push: true,
      expiresAt: now + CAR_REPLY_TTL_MS,
    })
    await deliverCarEvents().catch(() => {})
    return true
  }

  async function carInviteSecrets(key: string): Promise<InviteSecrets | null> {
    if (!(await inviteSecrets.ready()))
      throw new Error('Car invitation secrets unreadable')
    const invite = store.getState().carInvites[key]
    if (invite?.status !== 'pending') return null
    const secrets = inviteSecrets.get(receivedInviteSecretId(key))
    if (!secrets) dropUnjoinableCarInvites()
    return secrets
  }

  function dropUnjoinableCarInvites() {
    const lost = Object.entries(store.getState().carInvites).filter(
      ([key, invite]) =>
        invite.status === 'pending' &&
        !inviteSecrets.get(receivedInviteSecretId(key))
    )
    if (lost.length === 0) return
    const keys = new Set(lost.map(([key]) => key))
    store.setState((state) => ({
      carInvites: Object.fromEntries(
        Object.entries(state.carInvites).filter(([key]) => !keys.has(key))
      ),
      notifications: state.notifications.filter(
        (n) => !isSpaceInviteNotification(n) || !keys.has(n.shareKey ?? '')
      ),
    }))
    const alerts = lost.flatMap(([, invite]) => invite.alertSeqs ?? [])
    if (alerts.length > 0) deps.dismissAlerts?.(alerts)
  }

  async function sendCarCancel(
    to: string,
    invite: Pick<OpenCarInvite, 'spaceId' | 'inviteId' | 'expiresAt'>
  ) {
    if (!activeBuddy(to)) return
    const me = await ensureInbox()
    if (!queueCarCancel(me, to, invite)) return
    await deliverCarEvents().catch(() => {})
  }

  function queueCarCancel(
    me: BuddyIdentity,
    to: string,
    {
      spaceId,
      inviteId,
      expiresAt,
    }: Pick<OpenCarInvite, 'spaceId' | 'inviteId' | 'expiresAt'>,
    family: SpaceFamily = 'car'
  ): boolean {
    const inviteEvent =
      family === 'territory'
        ? territoryEventId('territory.invite', me.inboxId, to, inviteId)
        : inviteEventId('car.invite', me.inboxId, to, inviteId)
    const waiting = store.getState().carEvents[inviteEvent]
    if (waiting)
      store.setState((state) => ({
        carEvents: omitKey(state.carEvents, inviteEvent),
      }))
    if (waiting && !waiting.attempted) return false
    queueCarEvent(me, {
      kind: family === 'territory' ? 'territory.cancel' : 'car.cancel',
      to,
      spaceId,
      inviteId,
      body: { v: 1, id: spaceId, rev: deps.now(), inviteId },
      push: false,
      expiresAt,
    })
    return true
  }

  async function answerCarInvite(
    key: string,
    answer: CarReply,
    options: { confirmedJoin?: boolean } = {}
  ): Promise<boolean> {
    const answerable = (invite: IncomingCarInvite | undefined) =>
      invite?.status === 'pending' ||
      (options.confirmedJoin === true &&
        answer === 'joined' &&
        invite?.status === 'joined' &&
        !store.getState().answerMarks[key])
    if (!answerable(store.getState().carInvites[key])) return false
    const me = await ensureInbox()
    const now = deps.now()

    const answered = store.getState().carInvites[key]
    if (!answered || !answerable(answered)) return false
    store.setState((state) => ({
      carInvites: {
        ...state.carInvites,
        [key]: answeredCarInvite(answered, answer, now),
      },
      notifications: state.notifications.map((n) =>
        n.shareKey === key && !n.read ? { ...n, read: true } : n
      ),
    }))
    markAnswer(key, {
      s: answer === 'joined' ? 'going' : 'declined',
      v: answered.rev,
      r: now,
      x: answered.expiresAt,
    })
    markNotifications(
      store
        .getState()
        .notifications.filter((n) => n.shareKey === key)
        .map((n) => n.id),
      'read'
    )
    if (!activeBuddy(answered.from)) return true
    queueCarEvent(me, {
      kind:
        familyOfInvite(answered) === 'territory'
          ? 'territory.reply'
          : 'car.reply',
      to: answered.from,
      spaceId: answered.spaceId,
      inviteId: answered.inviteId,
      body: {
        v: 1,
        id: answered.spaceId,
        rev: now,
        inviteId: answered.inviteId,
        status: answer,
      },
      push: answer === 'joined',
      expiresAt: now + CAR_REPLY_TTL_MS,
    })
    await deliverCarEvents().catch(() => {})
    return true
  }

  function deliverCarEvents(): Promise<void> {
    const run = carDelivery.then(sendCarEvents)
    carDelivery = run.catch(() => {})
    return run
  }

  async function sendCarEvents() {
    const now = deps.now()
    store.setState((state) => {
      const carEvents = unexpiredCarEvents(state.carEvents, now)
      return carEvents === state.carEvents ? state : { carEvents }
    })
    if (Object.keys(store.getState().carEvents).length === 0) return
    const me = await ensureInbox()
    await dropLostCarInvites(me)
    const waiting = Object.values(store.getState().carEvents).sort(
      (a, b) => a.queuedAt - b.queuedAt || a.eventId.localeCompare(b.eventId)
    )
    const drop = (eventId: string) =>
      store.setState((state) => ({
        carEvents: omitKey(state.carEvents, eventId),
      }))

    const notSent: Record<UnsentShareReason, Set<string>> = {
      suspended: new Set(),
      gone: new Set(),
    }
    let failure: unknown = null
    for (const { eventId } of waiting) {
      const event = store.getState().carEvents[eventId]
      if (!event) continue
      const buddy = activeBuddy(event.to)
      if (!buddy) {
        drop(eventId)
        continue
      }
      const invitation = isSpaceInviteKind(event.kind)

      if (
        invitation &&
        spaceDeps(familyOfKind(event.kind))?.inviteOpen?.(
          event.spaceId,
          event.inviteId
        ) === false
      ) {
        drop(eventId)
        continue
      }
      let body = event.body
      if (invitation) {
        const secrets = inviteSecrets.get(sentInviteSecretId(event.inviteId))
        if (!secrets) continue
        body = { ...body, ...secrets }
      }

      if (!hasShareBudget(buddy.inboxId)) continue

      store.setState((state) => ({
        carEvents: state.carEvents[eventId]
          ? {
              ...state.carEvents,
              [eventId]: { ...state.carEvents[eventId], attempted: true },
            }
          : state.carEvents,
      }))
      try {
        await sendEvent(me, buddy, event.kind, body, event.push, event.eventId)
        spendShareBudget(buddy.inboxId)
        drop(eventId)
      } catch (error) {
        const name = buddy.nickname ?? buddy.name

        if (isRelayError(error, 'gone')) {
          if (invitation) notSent.gone.add(name)
          forgetBuddy(buddy.inboxId)
        } else if (isRelayError(error, 'not_found')) {
          if (invitation) notSent.gone.add(name)
          drop(eventId)
        } else if (invitation && isRelayError(error, 'suspended')) {
          notSent.suspended.add(name)
          drop(eventId)
        } else failure ??= error
      }
    }
    for (const reason of ['suspended', 'gone'] as const)
      if (notSent[reason].size > 0)
        deps.onSharesNotSent?.({ reason, names: [...notSent[reason]] })
    if (failure) throw failure
  }

  async function dropLostCarInvites(me: BuddyIdentity) {
    const invites = () =>
      Object.values(store.getState().carEvents).filter((event) =>
        isSpaceInviteKind(event.kind)
      )
    if (invites().length === 0 || !(await inviteSecrets.ready())) return
    const lost = invites().filter(
      (event) =>
        !inviteSecrets.get(sentInviteSecretId(event.inviteId)) &&
        activeBuddy(event.to) &&
        spaceDeps(familyOfKind(event.kind))?.inviteOpen?.(
          event.spaceId,
          event.inviteId
        ) !== false
    )
    for (const event of lost)
      queueCarCancel(me, event.to, event, familyOfKind(event.kind))
    for (const { to, spaceId, inviteId, kind } of lost)
      spaceDeps(familyOfKind(kind))?.onInviteLost?.({ to, spaceId, inviteId })
  }

  function applyCarEvent(
    me: BuddyIdentity,
    event: RelaySyncResponse['events'][number],
    firstSync: boolean
  ) {
    const family = familyOfKind(event.kind)
    if (!spaceDeps(family)) return
    const buddy = senderOf(me, event.slotId)
    if (!buddy) return
    if (store.getState().seenCarEvents[event.eventId] !== undefined) return
    let notice: SpaceEventNotice | null
    try {
      const body = openEvent(me, buddy, event)
      const source = { id: event.eventId, seq: event.seq }
      const now = deps.now()
      const at = Number.isFinite(event.createdAt)
        ? Math.min(event.createdAt, now)
        : now
      const timing = { at, read: firstSync }
      notice =
        event.kind === 'car.invite'
          ? applyCarInvite(
              buddy,
              source,
              carInviteEventSchema.parse(body),
              timing
            )
          : event.kind === 'territory.invite'
            ? applyCarInvite(
                buddy,
                source,
                territoryInviteOf(territoryInviteEventSchema.parse(body)),
                timing
              )
            : event.kind === 'territory.handoff'
              ? applyTerritoryHandoff(
                  buddy,
                  source,
                  territoryHandoffEventSchema.parse(body),
                  timing
                )
              : event.kind === 'car.cancel' || event.kind === 'territory.cancel'
                ? applyCarCancel(
                    buddy,
                    carCancelEventSchema.parse(body),
                    family
                  )
                : applyCarReply(
                    buddy,
                    source,
                    carReplyEventSchema.parse(body),
                    timing,
                    family
                  )
    } catch {
      return
    }
    markCarEventSeen(event.eventId)
    if (!notice) return
    if (family === 'territory')
      deps.territories?.onEvent?.(notice as TerritoryEventNotice)
    else deps.cars?.onEvent?.(notice as CarEventNotice)
  }

  function territoryInviteOf(invite: TerritoryInviteEvent): SpaceInvite {
    return {
      ...invite,
      name: invite.title,
      family: 'territory',
      territory: {
        title: Array.from(invite.title.trim()).slice(0, 100).join(''),
        streets: invite.streets.map((street) =>
          Array.from(street.trim()).slice(0, 80).join('')
        ),
        handoff: invite.handoff,
      },
    }
  }

  function applyTerritoryHandoff(
    buddy: Buddy,
    source: EventSource,
    handoff: TerritoryHandoffEvent,
    { at, read }: { at: number; read: boolean }
  ): SpaceEventNotice {
    const street = Array.from(handoff.street.trim()).slice(0, 80).join('')
    notify(
      {
        ...source,
        kind: 'territoryHandoff',
        from: buddy.inboxId,
        name: buddy.name,
        spaceId: handoff.id,
        street,
        at,
      },
      read
    )
    return {
      kind: 'territory.handoff',
      from: buddy.inboxId,
      spaceId: handoff.id,
      inviteId: '',
      scopeId: handoff.scopeId,
      street,
    }
  }

  function applyCarInvite(
    buddy: Buddy,
    source: EventSource,
    invite: SpaceInvite,
    { at, read }: { at: number; read: boolean }
  ): SpaceEventNotice | null {
    const family = familyOfInvite(invite)
    const now = deps.now()
    const expiresAt = Math.min(
      invite.expiresAt,
      now + INCOMING_CAR_INVITE_MAX_MS
    )
    if (expiresAt <= now) return null
    const key = incomingCarInviteKey(buddy.inboxId, invite.inviteId)
    const state = store.getState()

    if (state.carInvites[key]) return null
    const onCar = spaceDeps(family)?.isOnCar?.(invite.id) ?? false
    const replaced = Object.entries(state.carInvites).filter(
      ([, other]) =>
        other.from === buddy.inboxId &&
        other.spaceId === invite.id &&
        other.status === 'pending'
    )
    const replacedKeys = new Set(replaced.map(([other]) => other))
    const wasRead = state.notifications.some(
      (n) => n.shareKey !== undefined && replacedKeys.has(n.shareKey) && n.read
    )

    if (!onCar)
      inviteSecrets.put(receivedInviteSecretId(key), {
        joinSecret: invite.joinSecret,
        key: invite.key,
      })
    store.setState((current) => ({
      carInvites: {
        ...Object.fromEntries(
          Object.entries(current.carInvites).map(([other, candidate]) => [
            other,
            replacedKeys.has(other)
              ? answeredCarInvite(candidate, 'cancelled', now)
              : candidate,
          ])
        ),
        [key]: {
          from: buddy.inboxId,
          spaceId: invite.id,
          inviteId: invite.inviteId,
          rev: invite.rev,
          name: Array.from(invite.name.trim())
            .slice(0, CAR_INVITE_NAME_MAX)
            .join(''),
          people: invite.people,
          expiresAt,
          receivedAt: now,
          ...(onCar
            ? { status: 'joined', answeredAt: now }
            : { status: 'pending', join: { epoch: invite.epoch } }),
          alertSeqs: [source.seq],
          ...(invite.family
            ? { family: invite.family, territory: invite.territory }
            : {}),
        },
      },
      notifications: current.notifications.filter(
        (n) => n.shareKey === undefined || !replacedKeys.has(n.shareKey)
      ),
    }))
    for (const [, other] of replaced)
      if (other.alertSeqs?.length) deps.dismissAlerts?.(other.alertSeqs)
    notify(
      {
        ...source,
        kind: family === 'territory' ? 'territoryInvite' : 'carInvite',
        from: buddy.inboxId,
        name: buddy.name,
        shareKey: key,
        at,
      },
      read || wasRead || onCar
    )
    return {
      kind: family === 'territory' ? 'territory.invite' : 'car.invite',
      from: buddy.inboxId,
      spaceId: invite.id,
      inviteId: invite.inviteId,
    }
  }

  function applyCarCancel(
    buddy: Buddy,
    cancel: CarCancelEvent,
    family: SpaceFamily
  ): SpaceEventNotice {
    const now = deps.now()
    const key = incomingCarInviteKey(buddy.inboxId, cancel.inviteId)
    const existing = store.getState().carInvites[key]
    const notice: SpaceEventNotice = {
      kind: family === 'territory' ? 'territory.cancel' : 'car.cancel',
      from: buddy.inboxId,
      spaceId: cancel.id,
      inviteId: cancel.inviteId,
    }
    if (existing?.status === 'joined' || existing?.status === 'cancelled')
      return notice
    store.setState((state) => ({
      carInvites: {
        ...state.carInvites,
        [key]: existing
          ? answeredCarInvite(existing, 'cancelled', now)
          : {
              from: buddy.inboxId,
              spaceId: cancel.id,
              inviteId: cancel.inviteId,
              rev: cancel.rev,
              name: '',
              people: 0,

              expiresAt: now + INCOMING_CAR_INVITE_MAX_MS,
              receivedAt: now,
              status: 'cancelled',
              ...(family === 'territory' ? { family } : {}),
            },
      },
      notifications: state.notifications.filter((n) => n.shareKey !== key),
    }))
    if (existing?.alertSeqs?.length) deps.dismissAlerts?.(existing.alertSeqs)
    return notice
  }

  function applyCarReply(
    buddy: Buddy,
    source: EventSource,
    reply: CarReplyEvent,
    { at, read }: { at: number; read: boolean },
    family: SpaceFamily
  ): SpaceEventNotice | null {
    const ref = {
      from: buddy.inboxId,
      spaceId: reply.id,
      inviteId: reply.inviteId,
    }
    if (!spaceDeps(family)?.replyApplies(ref)) return null
    if (reply.status === 'joined')
      notify(
        {
          ...source,
          kind: family === 'territory' ? 'territoryJoined' : 'carJoined',
          from: buddy.inboxId,
          name: buddy.name,
          spaceId: reply.id,
          at,
        },
        read
      )
    return {
      kind: family === 'territory' ? 'territory.reply' : 'car.reply',
      ...ref,
      status: reply.status,
    }
  }

  function noteCarMemberships() {
    saveRosterSoon()
  }

  function queueCarCancelsTo(me: BuddyIdentity, inboxId: string) {
    for (const invite of deps.cars?.openInvitesTo(inboxId) ?? [])
      queueCarCancel(me, inboxId, invite)
    for (const invite of deps.territories?.openInvitesTo(inboxId) ?? [])
      queueCarCancel(me, inboxId, invite, 'territory')
  }

  function markNotificationsRead() {
    const unread = store
      .getState()
      .notifications.filter((n) => !n.read)
      .map((n) => n.id)
    if (unread.length === 0) return
    store.setState((state) => ({
      notifications: state.notifications.map((n) =>
        n.read ? n : { ...n, read: true }
      ),
    }))
    markNotifications(unread, 'read')
  }

  function markNotificationRead(id: string) {
    const entry = store.getState().notifications.find((n) => n.id === id)
    if (!entry || entry.read) return
    store.setState((state) => ({
      notifications: state.notifications.map((n) =>
        n.id === id ? { ...n, read: true } : n
      ),
    }))
    markNotifications([id], 'read')
  }

  function dismissNotification(id: string) {
    settleCarInvites()
    const state = store.getState()
    const entry = state.notifications.find((n) => n.id === id)
    if (!entry || awaitsAnswer(entry, state, deps.now())) return
    if (entry.kind === 'joinRequest' && entry.shareKey) {
      dismissJoinRequest(entry.shareKey)
      return
    }
    if (entry.kind === 'reconnect' && entry.reconnect)
      dismissReconnect(entry.reconnect)
    store.setState((current) => ({
      notifications: current.notifications.filter((n) => n.id !== id),
    }))
    markNotifications([id], 'dismissed')
  }

  function dismissReconnect(from: string) {
    const ids = store
      .getState()
      .notifications.filter((n) => n.reconnect === from)
      .map((n) => n.id)
    dropReconnect(from)
    endPairing(from)
    if (ids.length > 0) markNotifications(ids, 'dismissed')
  }

  function shareIdForKey(key: string): string {
    const inboxId = knownInboxId()
    if (inboxId) return shareIdFor(inboxId, key)
    return store.getState().outgoingShares[key]?.shareId ?? ''
  }

  function readRoster(me: BuddyIdentity, blob: string): Roster | null {
    try {
      return rosterSchema.parse(
        decode(open(me.rosterKey, blob, aad.roster(me.inboxId)))
      )
    } catch {
      return null
    }
  }

  function isStaleRoster(roster: Roster): boolean {
    return (
      roster.version !== undefined &&
      roster.version < store.getState().rosterVersion
    )
  }

  function mergeRoster(me: BuddyIdentity, remote: Roster): string[] {
    const state = store.getState()
    const now = deps.now()
    const closedInviteIds = {
      ...remote.closedInviteIds,
      ...state.closedInviteIds,
    }
    const removedBuddies = mergeRemovedBuddies(
      state.removedBuddies,
      remote.removedBuddies
    )
    const ended = (buddy: Buddy) => pairingEnded(removedBuddies, buddy)
    const sharing = mergeSharing(state.sharing, remote.sharing)
    const shownByDefault = calendarShownByDefault(remote.sharing)
    const known = new Set(state.buddies.map((b) => b.inboxId))
    const usedColors = new Set(state.buddies.map((b) => b.colorIndex))
    const added: Buddy[] = []
    for (const { showOnCalendar, overrides, ...buddy } of remote.buddies) {
      if (
        known.has(buddy.inboxId) ||
        buddy.inboxId === me.inboxId ||
        isPendingRemoval(buddy.inboxId) ||
        ended(buddy)
      )
        continue
      const colorIndex = usedColors.has(buddy.colorIndex)
        ? nextColorIndex(usedColors)
        : buddy.colorIndex
      usedColors.add(colorIndex)
      const own = rosterOverrides(
        { showOnCalendar, overrides },
        sharing,
        {},
        shownByDefault
      )
      added.push({ ...buddy, colorIndex, ...(own && { overrides: own }) })
    }

    const endedHere = state.buddies.filter(ended)

    for (const buddy of endedHere) noteUnsentTo(buddy.inboxId)
    const buddies = [
      ...state.buddies
        .filter((local) => !ended(local))
        .map((local): Buddy => {
          const theirs = remote.buddies.find((b) => b.inboxId === local.inboxId)

          const confirmed =
            local.status === 'awaitingConfirm' &&
            theirs?.status === 'active' &&
            theirs.inviteSecret === local.inviteSecret
              ? {
                  ...local,
                  name: theirs.name,
                  tenure: theirs.tenure,
                  status: 'active' as const,
                  expiresAt: undefined,
                }
              : local

          return theirs?.prefsAt !== undefined &&
            theirs.prefsAt > (local.prefsAt ?? 0)
            ? {
                ...confirmed,
                nickname: theirs.nickname,
                color: theirs.color,
                overrides: rosterOverrides(
                  theirs,
                  sharing,
                  local.overrides,
                  shownByDefault
                ),
                prefsAt: theirs.prefsAt,
              }
            : confirmed
        }),
      ...added,
    ]
    const isOpen = (invite: { inviteId: string; expiresAt: number }) =>
      !(invite.inviteId in closedInviteIds) && invite.expiresAt > now
    store.setState({
      buddies,

      onboardingComplete: state.onboardingComplete || buddies.length > 0,
      outgoingInvites: unionBy(
        state.outgoingInvites,
        remote.outgoingInvites,
        (invite) => invite.inviteId
      ).filter(isOpen),
      incomingClaims: unionBy(
        state.incomingClaims,
        remote.incomingClaims,
        (claim) => claim.inviteId
      ).filter(
        (claim) =>
          isOpen(claim) && !buddies.some((b) => b.inboxId === claim.inboxId)
      ),
      closedInviteIds,
      reconnectInvites: Object.fromEntries(
        Object.entries({
          ...remote.reconnects,
          ...state.reconnectInvites,
        }).filter(
          ([inviteId, invite]) =>
            !(inviteId in closedInviteIds) && invite.expiresAt > now
        )
      ),

      removedBuddies: Object.fromEntries(
        Object.entries(removedBuddies).filter(
          ([inboxId, removedAt]) =>
            !buddies.some(
              (b) => b.inboxId === inboxId && b.pairedAt > removedAt
            )
        )
      ),
      rosterVersion: Math.max(state.rosterVersion, remote.version ?? 0),
      sharing,
      answerMarks: mergeAnswerMarks(state.answerMarks, remote.answers, now),
      notificationMarks: mergeNotificationMarks(
        state.notificationMarks,
        { read: remote.read, dismissed: remote.dismissed },
        now
      ),
    })

    deps.cars?.mergeMemberships({
      cars: remote.cars,
      leftCars: remote.leftCars,
    })
    deps.territories?.mergeMemberships({
      territories: remote.territories,
      leftTerritories: remote.leftTerritories,
    })
    applyMarks()

    if (endedHere.length > 0) queueRemoval(endedHere)
    return added.map((b) => b.inboxId)
  }

  function applyMarks() {
    const state = store.getState()
    const { answerMarks, notificationMarks } = state
    let incomingShares = state.incomingShares
    const answered = new Set<string>()
    for (const [key, mark] of Object.entries(answerMarks)) {
      const share = incomingShares[key]
      if (!share || !answerApplies(share, mark)) continue
      const superseded =
        share.unsentReplyRev !== undefined && mark.r > share.unsentReplyRev
      if (share.status === mark.s && !superseded) continue
      answered.add(key)
      incomingShares = {
        ...incomingShares,
        [key]: {
          ...share,
          status: mark.s,
          planChange: undefined,
          ...(share.unsentReplyRev === undefined || superseded
            ? { unsentReplyRev: undefined, replySendAt: undefined }
            : {}),
        },
      }
    }

    let carInvites = state.carInvites
    let carEvents = state.carEvents
    for (const [key, mark] of Object.entries(answerMarks)) {
      const invite = carInvites[key]
      if (!invite || invite.status === 'cancelled' || mark.s === 'none')
        continue
      if (invite.status !== 'pending' && mark.r <= (invite.answeredAt ?? 0))
        continue
      const status = mark.s === 'going' ? 'joined' : 'declined'
      if (status === 'declined' && isOnInvite(invite)) continue
      answered.add(key)
      carInvites = {
        ...carInvites,
        [key]: answeredCarInvite(invite, status, mark.r),
      }
      const waiting = Object.values(carEvents).find(
        (event) =>
          (event.kind === 'car.reply' || event.kind === 'territory.reply') &&
          event.to === invite.from &&
          event.inviteId === invite.inviteId
      )
      if (waiting) carEvents = omitKey(carEvents, waiting.eventId)
    }

    const onCars = settledCarInvites(carInvites, isOnInvite, deps.now())
    carInvites = onCars.carInvites
    for (const key of onCars.settled) answered.add(key)
    const { read, dismissed } = notificationMarks
    const answerState = {
      incomingClaims: state.incomingClaims,
      incomingShares,
      carInvites,
    }
    const now = deps.now()

    const passedOver = new Set(
      state.notifications
        .filter(
          (n) => n.id in dismissed && n.kind === 'joinRequest' && !!n.shareKey
        )
        .map((n) => n.shareKey!)
    )
    const notifications = state.notifications
      .filter((n) => !(n.id in dismissed) || awaitsAnswer(n, answerState, now))
      .filter((n) => !n.shareKey || !passedOver.has(n.shareKey))
      .map((n) =>
        !n.read &&
        (n.id in read ||
          n.id in dismissed ||
          (n.shareKey !== undefined &&
            n.kind !== 'shareReply' &&
            answered.has(n.shareKey)))
          ? { ...n, read: true }
          : n
      )
    let joinRequests = state.joinRequests
    for (const key of passedOver) {
      const request = joinRequests[key]
      if (request && !request.dismissed)
        joinRequests = {
          ...joinRequests,
          [key]: { ...request, dismissed: true },
        }
    }
    const changed =
      incomingShares !== state.incomingShares ||
      joinRequests !== state.joinRequests ||
      carInvites !== state.carInvites ||
      carEvents !== state.carEvents ||
      notifications.length !== state.notifications.length ||
      notifications.some((n, index) => n !== state.notifications[index])
    if (changed)
      store.setState({
        incomingShares,
        notifications,
        joinRequests,
        carInvites,
        carEvents,
      })
  }

  function settleCarInvites() {
    const state = store.getState()
    const { carInvites, settled } = settledCarInvites(
      state.carInvites,
      isOnInvite,
      deps.now()
    )
    if (settled.length === 0) return
    const keys = new Set(settled)
    store.setState({
      carInvites,
      notifications: state.notifications.map((n) =>
        !n.read && n.shareKey !== undefined && keys.has(n.shareKey)
          ? { ...n, read: true }
          : n
      ),
    })
  }

  function markAnswer(key: string, mark: AnswerMark) {
    const now = deps.now()
    store.setState((state) => ({
      answerMarks: mergeAnswerMarks(state.answerMarks, { [key]: mark }, now),
    }))
    saveRosterSoon()
  }

  function markNotifications(ids: string[], how: 'read' | 'dismissed') {
    if (ids.length === 0) return
    const now = deps.now()
    const stamps = Object.fromEntries(
      ids.map((id) => [id, now + NOTIFICATION_MARK_TTL_MS])
    )
    store.setState((state) => ({
      notificationMarks: mergeNotificationMarks(
        state.notificationMarks,
        how === 'read'
          ? { read: stamps, dismissed: {} }
          : { read: {}, dismissed: stamps },
        now
      ),
    }))
    saveRosterSoon()
  }

  function expireLocal() {
    settleCarInvites()
    const now = deps.now()
    const lapsedAlerts = Object.values(store.getState().carInvites)
      .filter(
        (invite) => invite.status === 'pending' && invite.expiresAt <= now
      )
      .flatMap((invite) => invite.alertSeqs ?? [])
    store.setState((state) => {
      const unexpired = withoutExpired(state, now)
      return {
        ...unexpired,
        notifications: withPendingInvitesQueued(
          { ...state, ...unexpired },
          now
        ),
      }
    })
    if (lapsedAlerts.length > 0) deps.dismissAlerts?.(lapsedAlerts)
  }

  function expireStale() {
    const now = deps.now()
    const lapsed = store
      .getState()
      .buddies.filter(
        (b) => b.status === 'awaitingConfirm' && (b.expiresAt ?? 0) <= now
      )
    if (lapsed.length > 0) queueRemoval(lapsed)
    expireLocal()
    return lapsed.length > 0
  }

  async function restoreInbox(me: BuddyIdentity, call?: RelayCallOptions) {
    store.setState({ slotsNeedRestore: true })

    recentEvents.clear()
    await registerInbox(me, call)
    store.setState({ syncSeq: 0, pushRegistrationKey: null })
    for (const buddy of store.getState().buddies)
      await addSlot(me, pairKeys(me, buddy).incoming)
    store.setState({ slotsNeedRestore: false })
    await saveRoster(me)
  }

  async function fetchInbox(
    me: BuddyIdentity,
    since: number,
    call?: RelayCallOptions
  ) {
    let response: RelaySyncResponse
    try {
      response = await relay.syncInbox(ownerAuth(me), since, call)
    } catch (error) {
      if (!isRelayError(error, 'not_found')) throw error
      if (deletedIdentities.has(me)) throw new RelayError('cancelled', 0)

      await restoreInbox(me, call)
      response = await relay.syncInbox(ownerAuth(me), 0, call)
    }
    for (const event of response.events) {
      recentEvents.set(event.seq, event)
      if (recentEvents.size > RECENT_EVENTS)
        recentEvents.delete(recentEvents.keys().next().value!)
    }
    const photosAvailable = response.capabilities?.photos === true
    if (store.getState().photosAvailable !== photosAvailable)
      store.setState({ photosAvailable })
    return response
  }

  async function runSync(call: RelayCallOptions) {
    let markRead = () => {}
    inboxRead = new Promise((resolve) => {
      markRead = resolve
    })
    try {
      await readAndSend(call, () => markRead())
    } finally {
      markRead()
      inboxRead = null
    }
  }

  async function readAndSend(call: RelayCallOptions, onRead: () => void) {
    perf.count('buddies:sync')
    if (await deps.paused?.()) throw new RelayError('cancelled', 0)
    expireLocal()
    const firstSync = store.getState().lastSyncAt === 0

    const current = await identity({ fresh: true })
    const registered = store.getState().registeredInboxId

    if (registered !== null && registered !== current.inboxId)
      await resetLocalState()
    const me = await ensureInbox(call)
    slotsAddedDuringSync.clear()
    if (store.getState().slotsNeedRestore) await restoreInbox(me, call)
    const since = store.getState().syncSeq
    let response = await fetchInbox(me, since, call)

    const readBack = response.roster
      ? readRoster(me, response.roster.blob)
      : null

    const staleRoster = readBack !== null && isStaleRoster(readBack)
    const remoteRoster = staleRoster ? null : readBack
    if (remoteRoster) {
      const learned = mergeRoster(me, remoteRoster)

      if (learned.length > 0 && since > 0)
        response = await fetchInbox(me, 0, call)
    }

    let rosterChanged = staleRoster
    for (const event of [...response.events].sort((a, b) => a.seq - b.seq)) {
      if (event.kind === 'invite.claimed' && event.slotId === '') {
        applyClaim(me, event)
      } else if (event.kind === 'pair.confirmed') {
        rosterChanged = applyConfirmation(me, event) || rosterChanged
      } else if (CUSTOM_RELAY_EVENT_KINDS.includes(event.kind)) {
        applyCustomRelayEvent(me, event)
      } else if (
        event.kind === 'share.reply' ||
        shareTypeOfKind(event.kind) !== null
      ) {
        applyShareEvent(me, event)
      } else if (
        event.kind === JOIN_CANCEL_KIND ||
        event.kind.startsWith(JOIN_REQUEST_KIND_PREFIX)
      ) {
        applyJoinEvent(me, event)
      } else if (event.kind === BADGE_PUSH_KIND) {
        applyBadgeEvent(me, event, firstSync)
      } else if (event.kind === BADGE_REACTION_PUSH_KIND) {
        applyBadgeReactionEvent(me, event, firstSync)
      } else if (SPACE_EVENT_KINDS.includes(event.kind)) {
        applyCarEvent(me, event, firstSync)
      } else if (event.kind === RECONNECT_KIND) {
        await applyReconnectEvent(me, event)
      }
    }
    for (const card of response.cards) applyCard(me, card)

    applyMarks()

    if (
      Object.values(store.getState().carInvites).some(
        (invite) => invite.status === 'pending'
      ) &&
      (await inviteSecrets.ready())
    )
      dropUnjoinableCarInvites()

    const liveSlots = new Set(response.slots.map((slot) => slot.slotId))
    for (const buddy of store.getState().buddies) {
      if (buddy.local) continue
      const { slotId } = pairKeys(me, buddy).incoming
      if (!liveSlots.has(slotId) && !slotsAddedDuringSync.has(slotId)) {
        forgetBuddy(buddy.inboxId)
        rosterChanged = true
      }
    }

    rosterChanged = expireStale() || rosterChanged

    if (firstSync) adoptShares()

    store.setState({ syncSeq: response.seq, lastSyncAt: deps.now() })
    onRead()

    coolDownUntil = 0
    cancelled(call)
    await endLapsedReconnects()
    await flushRemovals(me)
    await confirmReconnects()
    if (await confirmUnsureInvites()) rosterChanged = true
    await deliverReplies().catch(() => {})
    await deliverJoinRequests().catch(() => {})
    await deliverSuggestions().catch(() => {})
    await deliverBadgeAnnouncements().catch(() => {})
    await deliverBadgeReactions().catch(() => {})
    await deliverCarEvents().catch(() => {})

    if (
      remoteRoster &&
      rosterSignature(remoteRoster) !==
        rosterSignature(rosterContent(store.getState()))
    )
      rosterChanged = true
    if (rosterChanged) await saveRoster(me)
    cancelled(call)
    await publishCards()
    cancelled(call)
    await publishShares()
    cancelled(call)
    await downloadSharedPhotos(call)
    await keepBuddyPhotos()
  }

  function noteBackPressure(error: unknown) {
    if (!(error instanceof RelayError)) return
    const wait =
      error.code === 'disabled' || error.code === 'upgrade_required'
        ? Math.max(error.retryAfterMs ?? 0, DISABLED_COOL_DOWN_MS)
        : error.code === 'suspended'
          ? Math.max(error.retryAfterMs ?? 0, SUSPENDED_COOL_DOWN_MS)
          : error.code === 'rate_limited'
            ? (error.retryAfterMs ?? RATE_LIMIT_COOL_DOWN_MS)
            : error.code === 'limit'
              ? null
              : error.retryAfterMs
    if (wait === null) return
    coolDownUntil = Math.max(coolDownUntil, deps.now() + wait)
  }

  function coolingDown(): boolean {
    return deps.now() < coolDownUntil
  }

  function sync(options: BuddiesSyncOptions = {}): Promise<SyncOutcome> {
    const { minSeq, automatic = false, ...call } = options
    if (automatic && coolingDown()) {
      perf.count('buddies:syncCoolingDown')
      return Promise.resolve('skipped')
    }
    const reached = (seq: number) => store.getState().syncSeq >= seq
    if (!syncInFlight) {
      if (minSeq !== undefined && reached(minSeq)) {
        perf.count('buddies:syncSkipped')
        return Promise.resolve('skipped')
      }
      syncInFlight = runSync(call)
        .then((): SyncOutcome => 'synced')
        .catch((error: unknown) => {
          noteBackPressure(error)
          throw error
        })
        .finally(() => {
          syncInFlight = null
        })
      return syncInFlight
    }
    const wanted = minSeq ?? Infinity
    if (followUp) {
      followUp.minSeq = Math.max(followUp.minSeq, wanted)
      followUp.automatic &&= automatic
      return followUp.promise
    }
    const next = {
      promise: Promise.resolve<SyncOutcome>('skipped'),
      minSeq: wanted,
      automatic,
    }
    next.promise = syncInFlight
      .catch(() => {})
      .then((): Promise<SyncOutcome> | SyncOutcome => {
        followUp = null
        if (reached(next.minSeq)) {
          perf.count('buddies:syncSkipped')
          return 'skipped'
        }
        return sync({ ...call, automatic: next.automatic })
      })
    followUp = next
    return next.promise
  }

  async function openLive() {
    return relay.openLive(ownerAuth(await ensureInbox()))
  }

  async function probeInbox() {
    const me = await ensureInbox()
    const since = store.getState().syncSeq
    const response = await relay.syncInbox(ownerAuth(me), since)
    return {
      since,
      seq: response.seq,
      slots: response.slots.length,
      cards: response.cards.length,
      events: response.events.length,
      rosterChanged: response.roster !== null,
    }
  }

  function alertContext(): BuddyAlertContext | null | undefined {
    const state = store.getState()
    if (state.registeredInboxId === null) return null
    const me = cachedIdentity?.identity
    if (!me) return undefined
    const now = deps.now()
    const sharesFrom = (inboxId: string) =>
      Object.fromEntries(
        Object.values(state.incomingShares)
          .filter((share) => share.from === inboxId && share.expiresAt > now)
          .map((share) => [share.shareId, shareWhen(share.type, share.details)])
      )
    return {
      v: 1,
      inboxId: me.inboxId,
      ownerSeed: toB64u(me.ownerSeed),
      buddies: state.buddies.map((buddy) => {
        const { incoming } = pairKeys(me, buddy)
        const shares = sharesFrom(buddy.inboxId)
        return {
          slot: incoming.slotId,
          key: toB64u(incoming.contentKey),
          name: buddy.nickname ?? buddy.name,
          ...(!alertsFor(buddy.inboxId).joinRequests
            ? { joinMuted: true as const }
            : {}),
          ...(!alertsFor(buddy.inboxId).badges
            ? { badgeMuted: true as const }
            : {}),
          ...(Object.keys(shares).length > 0 ? { shares } : {}),
        }
      }),
      invites: state.outgoingInvites
        .filter((invite) => invite.expiresAt > now)
        .map((invite) => ({
          id: invite.inviteId,
          key: toB64u(deriveInvite(fromB64u(invite.secret)).inviteKey),
        })),
      myShares: Object.fromEntries(
        (deps.getShares?.() ?? [])
          .filter((spec) => spec.expiresAt > now)
          .map((spec) => [
            shareIdFor(me.inboxId, spec.key),
            shareWhen(spec.type, spec.details),
          ])
      ),
      badgeAlerts: badgeAlertsOn(),
      joinAlerts: state.buddies.some(
        (buddy) => alertsFor(buddy.inboxId).joinRequests
      ),
      catalog: {
        order: [...ANNOUNCE_ORDER],
        oneTime: [...ONE_TIME_BADGE_IDS],
      },
    }
  }

  async function describePush(
    marker: BuddiesPushMarker,
    call?: RelayCallOptions
  ): Promise<DescribedPush> {
    if (store.getState().registeredInboxId === null)
      return { failed: 'noContext' }
    const me = await identity()
    const context = alertContext()
    if (!context) return { failed: 'noContext' }
    let event: SealedEvent | undefined =
      marker.kind !== undefined &&
      marker.eventId !== undefined &&
      marker.blob !== undefined
        ? { eventId: marker.eventId, kind: marker.kind, blob: marker.blob }
        : undefined
    const seq = marker.seq
    if (!event && seq !== undefined && seq > 0) {
      event = recentEvents.get(seq)
      if (!event && inboxRead) {
        await inboxRead
        event = recentEvents.get(seq)
      }
      if (!event) {
        perf.count('buddies:describeFetch')
        const { events } = await relay.syncInbox(ownerAuth(me), seq - 1, call)
        event = events.find((candidate) => candidate.seq === seq)
      }
    }
    if (!event) return { failed: 'noEvent' }
    const outcome = describeBuddyEvent(context, event)
    const invitation =
      'alert' in outcome &&
      outcome.alert.type === 'share' &&
      outcome.alert.action === 'invite'
    return {
      ...outcome,
      kind: event.kind,
      ...(invitation ? { invitationEventId: event.eventId } : {}),
    }
  }

  async function registerPush(
    device: PushAddress & {
      kindSealed?: true
      templates: Partial<
        Record<BuddyPushKind | BadgePushKind | CarPushKind, PushTemplate>
      > &
        Record<JoinRequestPushKind, PushTemplate>
    },
    call?: RelayCallOptions
  ): Promise<PushRegistrationOutcome> {
    const me = await ensureInbox(call)
    let deviceId = store.getState().deviceId
    if (!deviceId) {
      deviceId = newId()
      store.setState({ deviceId })
    }
    const registrationKey = toB64u(
      sha256(json({ inboxId: me.inboxId, deviceId, ...device }))
    )
    const { pushRegistrationKey, pushRegisteredAt } = store.getState()
    const unchanged = pushRegistrationKey === registrationKey
    const age = deps.now() - pushRegisteredAt
    if (unchanged && age >= 0 && age < PUSH_REGISTRATION_REFRESH_MS)
      return 'unchanged'
    try {
      await relay.registerDevice(ownerAuth(me), { deviceId, ...device }, call)
    } catch (error) {
      store.setState({ pushRegistrationKey: null })
      throw error
    }
    store.setState({
      pushRegistrationKey: registrationKey,
      pushRegisteredAt: deps.now(),
    })
    return unchanged ? 'refreshed' : 'registered'
  }

  async function currentIdentity(): Promise<BuddyIdentity> {
    const me = await identity({ fresh: true })
    const registered = store.getState().registeredInboxId
    if (registered !== null && registered !== me.inboxId) {
      if (await deps.paused?.()) throw new RelayError('cancelled', 0)
      await syncInFlight?.catch(() => undefined)
      await resetLocalState()
    }
    return me
  }

  async function deleteEverything() {
    const me = await currentIdentity()
    const cars = await deps.cars?.leaveAll?.()
    const territories = await deps.territories?.leaveAll?.()
    const notLeft = [...carsNotLeft(cars), ...carsNotLeft(territories)]
    if (notLeft.length > 0)
      throw new BuddyRemovalPendingError('everything', notLeft)
    queueRemoval(store.getState().buddies)
    await flushRemovals(me, { force: true })
    if (store.getState().pendingRemovals.length > 0)
      throw new BuddyRemovalPendingError('everything')

    deletedIdentities.add(me)
    try {
      try {
        await relay.deleteInbox(ownerAuth(me))
      } catch (error) {
        if (
          !isRelayError(error, 'not_found') &&
          !isRelayError(error, 'forbidden')
        )
          throw error
      }
      await deps.deleteRootSeed()
    } catch (error) {
      deletedIdentities.delete(me)
      throw error
    }
    cachedIdentity = null
    pairCache.clear()
    await resetLocalState()
  }

  async function leaveSharedSpacesForDeletion() {
    await deps.cars?.leaveAll?.().catch(() => undefined)
    await deps.territories?.leaveAll?.().catch(() => undefined)
    cachedIdentity = null
    pairCache.clear()
  }

  async function leaveThisDevice() {
    const me = await currentIdentity()
    const cars = await deps.cars?.finishPending?.()
    const territories = await deps.territories?.finishPending?.()
    if (store.getState().pendingRemovals.length > 0)
      await flushRemovals(me, { force: true })
    if (
      store.getState().pendingRemovals.length > 0 ||
      (cars?.pending ?? 0) + (territories?.pending ?? 0) > 0
    )
      throw new BuddyRemovalPendingError('everything')

    await deliverCarEvents().catch(() => {})

    leftInboxes.add(me.inboxId)
    const { deviceId, registeredInboxId } = store.getState()
    if (deviceId && registeredInboxId === me.inboxId) {
      try {
        await relay.unregisterDevice(ownerAuth(me), deviceId)
      } catch (error) {
        if (
          !isRelayError(error, 'not_found') &&
          !isRelayError(error, 'forbidden') &&
          !isRelayError(error, 'suspended') &&
          !isRelayError(error, 'disabled')
        ) {
          leftInboxes.delete(me.inboxId)
          throw error
        }
      }
    }
    await syncInFlight?.catch(() => undefined)
    cachedIdentity = null
    pairCache.clear()
    await resetLocalState()
  }

  async function resetLocalState() {
    deps.cars?.forgetLocal?.()
    deps.territories?.forgetLocal?.()
    inviteSecrets.clear()
    shareSends.clear()
    lastAlertSentAt.clear()
    removalRetries.clear()
    recentEvents.clear()
    slotsAddedDuringSync.clear()
    coolDownUntil = 0

    const {
      onboardingComplete,
      notificationsEnabled,
      joinRequestNotifications,
      badgeNotifications,
      sharing,
      refusedInboxIds,
      avatarThumbnail,
    } = store.getState()
    store.setState({
      ...initialBuddiesState,
      refusedInboxIds,

      avatarThumbnail,
      onboardingComplete,
      notificationsEnabled,
      joinRequestNotifications,
      badgeNotifications,
      sharing,
    })
    await keepBuddyPhotos()
  }

  return {
    ensureInbox,
    createInvite,
    inviteLinkFor,
    cancelInvite,
    previewInvite,
    acceptInvite,
    confirmClaim,
    rejectClaim,
    acceptReconnect,
    createReconnectInvite,
    startNewInbox,
    retireInbox,
    ownerKeyRefused,
    knownPairings,
    removeBuddy,
    setShowOnCalendar,
    setPetVisits,
    setColor,
    setNickname,
    setSharing,
    setBuddySetting,
    setBuddyOverrides,
    setBuddyAlert,
    setBuddyAlerts,
    publishCards,
    fetchBuddyPhoto,
    publishShares,
    invalidateGoing,
    adoptShares,
    replyToShare,
    suggestPlanTime: suggestions.suggest,
    decidePlanTime: suggestions.decide,
    deliverReplies,
    sendHeldReplies,
    askToJoin,
    withdrawJoinRequest,
    dismissJoinRequest,
    joinRequestPushKinds,
    announceBadges,
    deliverBadgeAnnouncements,
    dropBadgeAnnouncements,
    badgePushKinds,
    reactToBadge,
    deliverBadgeReactions,
    sendCarInvite,
    sendCarCancel,
    sendTerritoryInvite,
    sendTerritoryCancel,
    sendTerritoryHandoff,
    sendCustomEvent,
    onCustomEvent,
    answerCarInvite,
    carInviteSecrets,
    deliverCarEvents,
    noteCarMemberships,

    ownCardName: displayName,
    expire: expireLocal,
    shareIdForKey,
    markNotificationsRead,
    markNotificationRead,
    dismissNotification,
    dismissReconnect,
    sync,
    coolingDown,

    loadIdentity: () => identity().then(() => undefined),
    dropIdentity,
    openLive,
    probeInbox,
    registerPush,
    alertContext,
    describePush,
    deleteEverything,
    leaveSharedSpacesForDeletion,
    leaveThisDevice,
  }
}

export type BuddiesEngine = ReturnType<typeof createBuddiesEngine>
