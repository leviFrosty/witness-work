import type { RichTextDoc } from '@/types/richText'
import type {
  BuddyAvatar,
  BuddyCardDay,
  BuddyTimeOfDay,
  CarReply,
  BuddyPet,
  BuddyPlanTimes,
  BuddyPlatform,
  BuddyStreak,
  BuddyTenure,
  Roster,
  PlanSuggestion,
  ShareInvite,
  ShareDetails,
  ShareGuest,
  ShareReply,
  ShareType,
} from '@/features/buddies/lib/schemas'
import type { BadgeReactionEmoji } from '@/features/buddies/lib/badgeReactions'
import type { SharedBadge } from '@/types/badges'
import type {
  PlanChange,
  PersonalPlanSettings,
} from '@/features/buddies/lib/planChanges'
import type { BuddyShareRef } from '@/types/timeEntry'
import { SPACE_LIMITS } from '@/lib/sharedSpaces/client'
import { hasSharedEventEnded } from '@/features/buddies/lib/shareTiming'

export { MAX_BUDDIES } from '@/features/buddies/lib/schemas'
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type BuddyProfile = {
  name: string
  avatar?: BuddyAvatar
  tenure?: BuddyTenure

  badges?: SharedBadge[]

  photoUnavailable?: boolean
}

export type BuddySharing = {
  photo: boolean
  tenure: boolean
  streak: boolean

  updatedAt: number

  badges: boolean

  badgesUpdatedAt: number

  pet: boolean

  petUpdatedAt: number

  plans: boolean

  planTimes: BuddyPlanTimes

  pausedUntil: number

  plansUpdatedAt: number

  showOnCalendar: boolean

  calendarUpdatedAt: number

  petVisits: boolean

  petVisitsUpdatedAt: number
}

export type BuddySettings = Pick<
  BuddySharing,
  | 'photo'
  | 'tenure'
  | 'streak'
  | 'badges'
  | 'pet'
  | 'plans'
  | 'planTimes'
  | 'showOnCalendar'
  | 'petVisits'
>
export type BuddySettingKey = keyof BuddySettings

export type BuddyOverrides = Partial<BuddySettings>

export type BuddyAlertSettings = {
  joinRequests: boolean

  badges: boolean
}
export type BuddyAlertKey = keyof BuddyAlertSettings
export type BuddyAlertOverrides = Partial<BuddyAlertSettings>

export type BuddySettingSource = 'buddy' | 'all'

export type ResolvedSettings<T> = {
  settings: T
  sources: Record<keyof T, BuddySettingSource>
}

export function resolveSettings<T extends object>(
  defaults: T,
  overrides: Partial<T> | undefined
): ResolvedSettings<T> {
  const settings = { ...defaults }
  const sources = {} as Record<keyof T, BuddySettingSource>
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const own = overrides?.[key]
    if (own !== undefined) settings[key] = own as T[keyof T]
    sources[key] = own !== undefined ? 'buddy' : 'all'
  }
  return { settings, sources }
}

export function allBuddiesSettings(sharing: BuddySharing): BuddySettings {
  return {
    photo: sharing.photo,
    tenure: sharing.tenure,
    streak: sharing.streak,
    badges: sharing.badges,
    pet: sharing.pet,
    plans: sharing.plans,
    planTimes: sharing.planTimes,
    showOnCalendar: sharing.showOnCalendar,
    petVisits: sharing.petVisits,
  }
}

export function buddySettings(
  sharing: BuddySharing,
  buddy: Pick<Buddy, 'overrides'>
): ResolvedSettings<BuddySettings> {
  return resolveSettings(allBuddiesSettings(sharing), buddy.overrides)
}

export function buddyAlertSettings(
  state: Pick<
    BuddiesState,
    'joinRequestNotifications' | 'badgeNotifications' | 'alertOverrides'
  >,
  inboxId: string
): ResolvedSettings<BuddyAlertSettings> {
  return resolveSettings(
    {
      joinRequests: state.joinRequestNotifications,
      badges: state.badgeNotifications,
    },
    state.alertOverrides[inboxId]
  )
}

export function ownSettingsCount(
  buddy: Pick<Buddy, 'inboxId' | 'overrides'>,
  alertOverrides: BuddiesState['alertOverrides']
): number {
  return (
    Object.keys(buddy.overrides ?? {}).length +
    Object.keys(alertOverrides[buddy.inboxId] ?? {}).length
  )
}

export function withOverride<T extends object, K extends keyof T>(
  overrides: Partial<T> | undefined,
  key: K,
  value: T[K] | undefined
): Partial<T> | undefined {
  const next: Partial<T> = { ...overrides }
  if (value === undefined) delete next[key]
  else next[key] = value
  return Object.keys(next).length > 0 ? next : undefined
}

export function calendarShownByDefault(
  sharing: Pick<Partial<BuddySharing>, 'showOnCalendar' | 'calendarUpdatedAt'>
): boolean {
  return sharing.showOnCalendar !== false && !sharing.calendarUpdatedAt
}

export function rosterOverrides(
  entry: { showOnCalendar: boolean; overrides?: BuddyOverrides },
  sharing: BuddySharing,
  previous: BuddyOverrides | undefined,
  shownByDefault = false
): BuddyOverrides | undefined {
  if (entry.overrides) {
    const own: BuddyOverrides = Object.fromEntries(
      Object.entries(entry.overrides).filter(([, value]) => value !== undefined)
    )
    if (
      shownByDefault &&
      own.showOnCalendar === undefined &&
      entry.showOnCalendar !== sharing.showOnCalendar
    )
      own.showOnCalendar = entry.showOnCalendar
    return Object.keys(own).length > 0 ? own : undefined
  }
  const shown = previous?.showOnCalendar ?? sharing.showOnCalendar
  return entry.showOnCalendar === shown
    ? previous
    : withOverride(previous, 'showOnCalendar', entry.showOnCalendar)
}

export const PAUSED_INDEFINITELY = Number.MAX_SAFE_INTEGER

export function isSharingPaused(
  sharing: Pick<BuddySharing, 'pausedUntil'>,
  now: number
): boolean {
  return sharing.pausedUntil > now
}

const PLAN_TIMES_PRIVACY: Record<BuddyPlanTimes, number> = {
  exact: 0,
  timeOfDay: 1,
  daysOnly: 2,
}

function mergeStampedChoice(
  local: { on: boolean; at: number },
  remote: { on: boolean | undefined; at: number | undefined }
): { on: boolean; at: number } {
  if (remote.on === undefined) return local
  const remoteAt = remote.at ?? 0
  return {
    on:
      remoteAt === local.at
        ? local.on && remote.on
        : remoteAt > local.at
          ? remote.on
          : local.on,
    at: Math.max(remoteAt, local.at),
  }
}

export function mergeSharing(
  local: BuddySharing,
  remote: Roster['sharing']
): BuddySharing {
  const later = remote.updatedAt > local.updatedAt
  const badges = mergeStampedChoice(
    { on: local.badges, at: local.badgesUpdatedAt },
    { on: remote.badges, at: remote.badgesUpdatedAt }
  )
  const pet = mergeStampedChoice(
    { on: local.pet, at: local.petUpdatedAt },
    { on: remote.pet, at: remote.petUpdatedAt }
  )
  const petVisits = mergeStampedChoice(
    { on: local.petVisits, at: local.petVisitsUpdatedAt },
    { on: remote.petVisits, at: remote.petVisitsUpdatedAt }
  )
  return {
    photo: later ? remote.photo : local.photo,
    tenure: later ? remote.tenure : local.tenure,
    streak: later ? remote.streak : local.streak,
    updatedAt: later ? remote.updatedAt : local.updatedAt,
    badges: badges.on,
    badgesUpdatedAt: badges.at,
    pet: pet.on,
    petUpdatedAt: pet.at,
    ...mergePlanSharing(local, remote),
    ...mergeCalendarSharing(local, remote),
    petVisits: petVisits.on,
    petVisitsUpdatedAt: petVisits.at,
  }
}

function mergePlanSharing(
  local: BuddySharing,
  remote: Roster['sharing']
): Pick<
  BuddySharing,
  'plans' | 'planTimes' | 'pausedUntil' | 'plansUpdatedAt'
> {
  const mine = {
    plans: local.plans,
    planTimes: local.planTimes,
    pausedUntil: local.pausedUntil,
    plansUpdatedAt: local.plansUpdatedAt,
  }
  const remoteAt = remote.plansUpdatedAt
  if (remoteAt === undefined || remoteAt < local.plansUpdatedAt) return mine
  const plans = remote.plans ?? true
  const planTimes = remote.planTimes ?? 'exact'
  const pausedUntil = remote.pausedUntil ?? 0
  if (remoteAt > local.plansUpdatedAt)
    return { plans, planTimes, pausedUntil, plansUpdatedAt: remoteAt }
  return {
    plans: plans && local.plans,
    planTimes:
      PLAN_TIMES_PRIVACY[planTimes] > PLAN_TIMES_PRIVACY[local.planTimes]
        ? planTimes
        : local.planTimes,
    pausedUntil: Math.max(pausedUntil, local.pausedUntil),
    plansUpdatedAt: remoteAt,
  }
}

export function migrateLegacySettings(
  restored: Partial<BuddiesState> & {
    mutedJoinRequests?: string[]
    cardName?: unknown
    startedAt?: unknown
  },
  now: number
): Partial<BuddiesState> {
  const {
    mutedJoinRequests,
    cardName: _cardName,
    startedAt: _startedAt,
    ...rest
  } = restored
  const buddies = rest.buddies?.map((stored) => {
    const { showOnCalendar, ...buddy } = stored as Buddy & {
      showOnCalendar?: boolean
    }
    return showOnCalendar === false &&
      buddy.overrides?.showOnCalendar === undefined
      ? { ...buddy, overrides: { ...buddy.overrides, showOnCalendar } }
      : buddy
  })
  return {
    ...rest,
    ...(buddies && { buddies }),
    ...calendarOffForNewBuddies(rest.sharing, buddies, now),
    ...(mutedJoinRequests && {
      alertOverrides: {
        ...Object.fromEntries(
          mutedJoinRequests.map((inboxId) => [inboxId, { joinRequests: false }])
        ),
        ...rest.alertOverrides,
      },
    }),
  }
}

function calendarOffForNewBuddies(
  sharing: BuddySharing | undefined,
  buddies: Buddy[] | undefined,
  now: number
): Partial<Pick<BuddiesState, 'sharing' | 'buddies'>> | undefined {
  if (!sharing && !buddies) return undefined
  if (!calendarShownByDefault(sharing ?? {})) return undefined
  return {
    sharing: {
      ...initialBuddiesState.sharing,
      ...sharing,
      showOnCalendar: false,
    },
    ...(buddies && {
      buddies: buddies.map((buddy) =>
        buddy.overrides?.showOnCalendar === undefined
          ? {
              ...buddy,
              overrides: { ...buddy.overrides, showOnCalendar: true },
              prefsAt: now,
            }
          : buddy
      ),
    }),
  }
}

function mergeCalendarSharing(
  local: BuddySharing,
  remote: Roster['sharing']
): Pick<BuddySharing, 'showOnCalendar' | 'calendarUpdatedAt'> {
  const remoteAt = remote.calendarUpdatedAt
  if (remoteAt === undefined || remoteAt < local.calendarUpdatedAt)
    return {
      showOnCalendar: local.showOnCalendar,
      calendarUpdatedAt: local.calendarUpdatedAt,
    }
  const shown = remote.showOnCalendar ?? true
  return {
    showOnCalendar:
      remoteAt > local.calendarUpdatedAt
        ? shown
        : shown && local.showOnCalendar,
    calendarUpdatedAt: remoteAt,
  }
}

export type BuddyStatus = 'active' | 'awaitingConfirm'

export type Buddy = {
  inboxId: string

  name: string

  nickname?: string
  avatar?: BuddyAvatar
  tenure?: BuddyTenure

  streak?: BuddyStreak
  dhPub: string

  inviteSecret: string
  status: BuddyStatus
  pairedAt: number

  colorIndex: number

  color?: string

  overrides?: BuddyOverrides

  prefsAt?: number

  expiresAt?: number

  reconnect?: true

  badges?: SharedBadge[]

  pet?: BuddyPet

  local?: true
}

export const isLocalBuddy = (
  buddy: Pick<Buddy, 'local'> | undefined
): boolean => buddy?.local === true

export const hasLocalBuddies = (
  state: Pick<BuddiesState, 'buddies'>
): boolean => state.buddies.some(isLocalBuddy)

export const hasBuddiesActivity = (
  state: Pick<BuddiesState, 'registeredInboxId' | 'buddies'>
): boolean => state.registeredInboxId !== null || hasLocalBuddies(state)

export function shareRepliesForKey(
  state: Pick<
    BuddiesState,
    'registeredInboxId' | 'outgoingShares' | 'shareReplies'
  >,
  key: string,
  shareIdForKey: (key: string) => string
): Record<string, ReceivedReply> | undefined {
  const storedId = state.outgoingShares[key]?.shareId
  if (storedId && state.shareReplies[storedId])
    return state.shareReplies[storedId]
  if (state.registeredInboxId === null) return undefined
  return state.shareReplies[shareIdForKey(key)]
}

export type OutgoingInvite = {
  label?: string
  inviteId: string
  secret: string
  createdAt: number
  expiresAt: number
}

export type ReconnectInvite = {
  inboxId: string
  dhPub: string
  expiresAt: number

  name?: string
  nickname?: string
  color?: string
  colorIndex?: number
  overrides?: BuddyOverrides
}

export type ReconnectInvitation = {
  inboxId: string

  secret: string
  expiresAt: number

  eventId: string
}

const LAPSED_RECONNECT_CHECK_MS = 30 * 24 * 60 * 60 * 1000

export const MAX_RECONNECT_INVITES = 3

export type ReconnectOffer = {
  invites: ReconnectInvitation[]

  expiresAt: number

  name: string
  avatar?: BuddyAvatar
  nickname?: string
  color?: string
  colorIndex: number
  overrides?: BuddyOverrides
}

export type IncomingClaim = {
  inviteId: string
  secret: string
  name: string
  avatar?: BuddyAvatar
  tenure?: BuddyTenure
  dhPub: string
  inboxId: string

  platform?: BuddyPlatform
  receivedAt: number
  expiresAt: number
}

export type PendingRemoval = Pick<Buddy, 'inboxId' | 'dhPub' | 'inviteSecret'>

export type RemovedBuddies = Record<string, number>

export const MAX_REMOVED_BUDDIES = 200

export const MAX_ROSTER_PLAINTEXT_BYTES = 128 * 1024 - 29

export function pairingEnded(
  removedBuddies: RemovedBuddies,
  buddy: Pick<Buddy, 'inboxId' | 'pairedAt'>
): boolean {
  const removedAt = removedBuddies[buddy.inboxId]
  return removedAt !== undefined && buddy.pairedAt <= removedAt
}

export function mergeRemovedBuddies(
  local: RemovedBuddies,
  remote: RemovedBuddies
): RemovedBuddies {
  const merged = { ...local }
  for (const [inboxId, removedAt] of Object.entries(remote))
    merged[inboxId] = Math.max(merged[inboxId] ?? removedAt, removedAt)
  const entries = Object.entries(merged)
  if (entries.length <= MAX_REMOVED_BUDDIES) return merged
  return Object.fromEntries(
    entries
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .slice(0, MAX_REMOVED_BUDDIES)
  )
}

export type ReceivedCard = {
  name: string
  updatedAt: number
  receivedAt: number
  days: BuddyCardDay[]
}

export type OutgoingShareSpec = {
  recurring?: boolean
  rsvpRev?: number
  key: string
  type: ShareType
  details: ShareDetails

  noteDoc?: RichTextDoc

  recipients: string[]

  endsAt: number

  expiresAt: number

  version?: number
}

export type UploadedSharedPhoto = {
  blob: string
  key: string
  token: string

  expiresAt: number
  w: number
  h: number
}

export type UploadedProfilePhoto = {
  thumbnail: string
  blob: string
  key: string
  token: string

  expiresAt: number
}

export type OutgoingShare = {
  occurrenceStart?: string
  rsvpRev?: number
  shareId: string
  type: ShareType

  endsAt?: number
  expiresAt: number

  sent: Record<string, string>

  sentTiming?: Record<string, string>

  lastRev?: number

  pending?: { hash: string; revs: Record<string, number> }

  adopted?: string
}

export const ADOPTED_SHARE_HASH = 'adopted'

export type UnsentShareReason = 'suspended' | 'gone'

export type UnsentShare = {
  reason: UnsentShareReason

  name: string

  hash?: string

  at: number
}

export type IncomingShareStatus = 'pending' | ShareReply | 'cancelled'

export type SuggestedTime = PlanSuggestion & {
  result?: 'accepted' | 'declined'
  unsent?: boolean
}

export type ReceivedSuggestion = PlanSuggestion & {
  from: string
  planId: string
  expiresAt: number
  decision?: ShareInvite['decision']
}

export type IncomingShare = {
  suggestFor?: number
  suggestion?: SuggestedTime
  rsvpRev?: number
  from: string
  shareId: string
  type: ShareType
  rev: number
  details: ShareDetails
  expiresAt: number
  receivedAt: number
  status: IncomingShareStatus

  planChange?: PlanChange
  personal?: PersonalPlanSettings

  unsentReplyRev?: number

  replySendAt?: number

  alertSeqs?: number[]

  cancelledRev?: number

  people?: ShareGuest[]

  more?: number
}

export type AnswerMark = {
  p?: number
  s: ShareReply | 'none'
  v: number
  r: number
  x: number
}

export function newerAnswer(
  mark: AnswerMark,
  other: AnswerMark | undefined
): boolean {
  if (!other) return true
  if (mark.s !== 'none' && other.s !== 'none' && mark.p !== other.p)
    return (mark.p ?? 0) > (other.p ?? 0)
  if (mark.v !== other.v) return mark.v > other.v
  if ((mark.s === 'none') !== (other.s === 'none')) return mark.s === 'none'
  return mark.r > other.r
}

export function answerApplies(
  share: Pick<IncomingShare, 'status' | 'cancelledRev' | 'rsvpRev'>,
  mark: AnswerMark
): mark is AnswerMark & { s: ShareReply } {
  return (
    mark.s !== 'none' &&
    share.status !== 'cancelled' &&
    mark.v > (share.cancelledRev ?? -1) &&
    (mark.s === 'declined' || mark.p === share.rsvpRev)
  )
}

export const MAX_ANSWER_MARKS = 50

export const MAX_NOTIFICATION_MARKS = 100

export function mergeAnswerMarks(
  local: Record<string, AnswerMark>,
  remote: Record<string, AnswerMark>,
  now: number
): Record<string, AnswerMark> {
  const merged = { ...local }
  for (const [key, mark] of Object.entries(remote))
    if (newerAnswer(mark, merged[key])) merged[key] = mark
  return Object.fromEntries(
    Object.entries(merged)
      .filter(([, mark]) => mark.x > now)
      .sort(([a, x], [b, y]) => y.r - x.r || y.v - x.v || a.localeCompare(b))
      .slice(0, MAX_ANSWER_MARKS)
  )
}

export type NotificationMarks = {
  read: Record<string, number>
  dismissed: Record<string, number>
}

export function mergeNotificationMarks(
  local: NotificationMarks,
  remote: NotificationMarks,
  now: number
): NotificationMarks {
  const later = (
    a: Record<string, number>,
    b: Record<string, number>
  ): Record<string, number> => {
    const merged = { ...a }
    for (const [id, x] of Object.entries(b))
      merged[id] = Math.max(merged[id] ?? x, x)
    return merged
  }
  const dismissed = later(local.dismissed, remote.dismissed)
  const read = Object.fromEntries(
    Object.entries(later(local.read, remote.read)).filter(
      ([id]) => !(id in dismissed)
    )
  )
  const kept = new Set(
    [
      ...Object.entries(dismissed).map(([id, x]) => ({ id, x, dismissed: 1 })),
      ...Object.entries(read).map(([id, x]) => ({ id, x, dismissed: 0 })),
    ]
      .filter((mark) => mark.x > now)

      .sort(
        (a, b) =>
          b.x - a.x || b.dismissed - a.dismissed || a.id.localeCompare(b.id)
      )
      .slice(0, MAX_NOTIFICATION_MARKS)
      .map((mark) => mark.id)
  )
  const keep = (marks: Record<string, number>) =>
    Object.fromEntries(Object.entries(marks).filter(([id]) => kept.has(id)))
  return { read: keep(read), dismissed: keep(dismissed) }
}

export const NOTIFICATION_MARK_TTL_MS = 31 * 24 * 60 * 60 * 1000

export const REPLY_HOLD_MS = 15 * 1000

export const replyHoldMs = (reply: ShareReply) =>
  reply === 'declined' ? REPLY_HOLD_MS : 0

export type ReceivedReply = {
  rsvpRev?: number
  status: ShareReply
  rev: number
  at: number

  listed?: true

  photo?: true
}

export type IncomingJoinRequest = {
  from: string
  id: string
  rev: number

  d: string
  s?: number
  t?: BuddyTimeOfDay
  m?: number
  expiresAt: number
  receivedAt: number

  dismissed?: boolean

  withdrawn?: boolean
}

export type OutgoingJoinRequest = {
  to: string
  id: string
  d: string
  s?: number
  t?: BuddyTimeOfDay
  m?: number
  expiresAt: number
  askedAt: number

  rev: number

  sentRev?: number

  attempted: boolean

  alertEventId?: string
  alertRev?: number

  pushed: boolean

  withdrawn?: boolean
}

export const JOIN_REQUEST_LEAD_MS = 2 * 60 * 60 * 1000

export const MAX_OPEN_JOIN_REQUESTS = 3

export const JOIN_REQUEST_ALERTS_PER_DAY = 3

export type BadgeAnnouncement = {
  id: string
  badges: SharedBadge[]
  createdAt: number

  recipients: string[]

  sent: Record<string, true>

  alerted: Record<string, true>
}

export const BADGE_ANNOUNCEMENT_TTL_MS = 7 * 24 * 60 * 60 * 1000

export const BADGE_ALERT_INTERVAL_MS = 20 * 60 * 60 * 1000

export type SentBadgeReaction = {
  e: BadgeReactionEmoji

  rev: number

  at: number

  sentRev?: number

  alertRev?: number
}

export type ReceivedBadgeReaction = {
  e: BadgeReactionEmoji

  at: number
  rev: number
}

export type BadgeReactionFrom = {
  inboxId: string
  buddy: Buddy
  e: BadgeReactionEmoji
  at: number
}

export function badgeReactionsFrom(
  reactions: Record<string, ReceivedBadgeReaction> | undefined,
  buddies: readonly Buddy[]
): BadgeReactionFrom[] {
  return Object.entries(reactions ?? {})
    .flatMap(([inboxId, reaction]) => {
      const buddy = buddies.find(
        (b) => b.inboxId === inboxId && b.status === 'active'
      )
      return buddy ? [{ inboxId, buddy, e: reaction.e, at: reaction.at }] : []
    })
    .sort((a, b) => b.at - a.at || a.inboxId.localeCompare(b.inboxId))
}

export type IncomingCarInviteStatus = 'pending' | CarReply | 'cancelled'

export type IncomingCarInvite = {
  from: string
  spaceId: string
  inviteId: string
  rev: number

  name: string

  people: number
  expiresAt: number
  receivedAt: number
  status: IncomingCarInviteStatus

  join?: { epoch: number }

  answeredAt?: number

  alertSeqs?: number[]

  family?: 'territory'

  territory?: { title: string; streets: string[]; handoff: boolean }
}

export const incomingCarInviteKey = (from: string, inviteId: string) =>
  `${from}|${inviteId}`

export const sentInviteSecretId = (inviteId: string) => `sent|${inviteId}`

export const receivedInviteSecretId = (key: string) => `received|${key}`

export function neededInviteSecrets(
  state: Pick<BuddiesState, 'carEvents' | 'carInvites'>
): Set<string> {
  const ids = new Set<string>()
  for (const event of Object.values(state.carEvents))
    if (isSpaceInviteKind(event.kind))
      ids.add(sentInviteSecretId(event.inviteId))
  for (const [key, invite] of Object.entries(state.carInvites))
    if (invite.status === 'pending') ids.add(receivedInviteSecretId(key))
  return ids
}

export function withoutStoredInviteSecrets(
  state: Pick<BuddiesState, 'carEvents' | 'carInvites'>
): Pick<BuddiesState, 'carEvents' | 'carInvites'> {
  const carInvites = Object.fromEntries(
    Object.entries(state.carInvites).map(([key, invite]) => [
      key,
      invite.join ? { ...invite, join: { epoch: invite.join.epoch } } : invite,
    ])
  )
  const carEvents = Object.fromEntries(
    Object.entries(state.carEvents).map(([eventId, event]) => {
      const { joinSecret: _joinSecret, key: _key, ...body } = event.body
      return [eventId, { ...event, body }]
    })
  )
  return { carEvents, carInvites }
}

export type CarEventKind = 'car.invite' | 'car.cancel' | 'car.reply'

export type TerritoryEventKind =
  | 'territory.invite'
  | 'territory.cancel'
  | 'territory.reply'
  | 'territory.handoff'

export type SpaceEventKind = CarEventKind | TerritoryEventKind

export const isSpaceInviteKind = (kind: SpaceEventKind) =>
  kind === 'car.invite' || kind === 'territory.invite'

export const isSpaceInviteNotification = (
  entry: Pick<BuddyNotification, 'kind'>
) => entry.kind === 'carInvite' || entry.kind === 'territoryInvite'

export type OutgoingCarEvent = {
  eventId: string
  kind: SpaceEventKind

  to: string
  spaceId: string
  inviteId: string

  body: Record<string, unknown>
  push: boolean

  expiresAt: number
  queuedAt: number

  attempted?: boolean
}

export const CAR_INVITE_ANSWER_TTL_MS = 30 * 24 * 60 * 60 * 1000

export const CAR_REPLY_TTL_MS = 7 * 24 * 60 * 60 * 1000

export const INCOMING_CAR_INVITE_MAX_MS =
  SPACE_LIMITS.inviteLifetimeMs + 5 * 60 * 1000

export const SEEN_CAR_EVENT_TTL_MS = 31 * 24 * 60 * 60 * 1000

export function unexpiredCarEvents(
  carEvents: Record<string, OutgoingCarEvent>,
  now: number
): Record<string, OutgoingCarEvent> {
  const live = Object.entries(carEvents).filter(
    ([, event]) => event.expiresAt > now
  )
  return live.length === Object.keys(carEvents).length
    ? carEvents
    : Object.fromEntries(live)
}

export type BuddyNotificationKind =
  | 'claim'
  | 'paired'
  | 'shareInvite'
  | 'shareUpdate'
  | 'shareCancel'
  | 'shareReply'
  | 'joinRequest'
  | 'badge'
  | 'badgeReaction'
  | 'carInvite'
  | 'carJoined'
  | 'territoryInvite'
  | 'territoryJoined'
  | 'territoryHandoff'
  | 'reconnect'

export type BuddyNotification = {
  id: string
  kind: BuddyNotificationKind
  at: number
  read: boolean

  from?: string

  name: string

  inviteId?: string

  shareKey?: string

  spaceId?: string
  shareType?: ShareType

  suggestion?: 'proposed' | 'accepted' | 'declined'
  reply?: ShareReply

  badges?: SharedBadge[]

  reaction?: BadgeReactionEmoji

  reconnect?: string

  street?: string

  seq?: number
}

export const MAX_NOTIFICATIONS = 50
export const NOTIFICATION_TTL_MS = 30 * 24 * 60 * 60 * 1000

export const incomingShareKey = (from: string, shareId: string) =>
  `${from}|${shareId}`

export const shareRefFromKey = (key: string): BuddyShareRef => {
  const [from, shareId] = key.split('|')
  return { from, shareId }
}

export const incomingJoinRequestKey = (from: string, id: string) =>
  `${from}|${id}`

export type BuddiesState = {
  onboardingComplete: boolean

  deviceId: string | null

  registeredInboxId: string | null

  accountLinkedInboxId: string | null
  syncSeq: number
  lastSyncAt: number
  buddies: Buddy[]
  outgoingInvites: OutgoingInvite[]

  unconfirmedInvites: OutgoingInvite[]
  incomingClaims: IncomingClaim[]

  reconnectInvites: Record<string, ReconnectInvite>

  reconnectOffers: Record<string, ReconnectOffer>

  lapsedReconnects: Record<string, number>

  refusedInboxIds: string[]

  closedInviteIds: Record<string, number>

  removedBuddies: RemovedBuddies

  rosterVersion: number

  pendingRemovals: PendingRemoval[]

  slotsNeedRestore: boolean

  cards: Record<string, ReceivedCard>

  publishedCardHashes: Record<string, string>

  outgoingShares: Record<string, OutgoingShare>

  unsentShares: Record<string, Record<string, UnsentShare>>

  sharedPhotos: Record<string, UploadedSharedPhoto>

  photosAvailable: boolean

  profilePhoto: UploadedProfilePhoto | null

  shareReplies: Record<string, Record<string, ReceivedReply>>

  guestAvatars: Record<string, { source: string; data: string }>

  planSuggestions: Record<string, ReceivedSuggestion>
  incomingShares: Record<string, IncomingShare>

  joinRequests: Record<string, IncomingJoinRequest>

  askedToJoin: Record<string, OutgoingJoinRequest>

  notifications: BuddyNotification[]

  answerMarks: Record<string, AnswerMark>

  notificationMarks: NotificationMarks

  pushRegistrationKey: string | null

  pushRegisteredAt: number
  sharing: BuddySharing

  notificationsEnabled: boolean

  joinRequestNotifications: boolean

  badgeNotifications: boolean

  alertOverrides: Record<string, BuddyAlertOverrides>

  badgeAnnouncements: BadgeAnnouncement[]

  lastBadgeAlertAt: Record<string, number>

  seenBadgeEvents: Record<string, number>

  sentBadgeReactions: Record<string, Record<string, SentBadgeReaction>>

  badgeReactions: Record<string, Record<string, ReceivedBadgeReaction>>

  lastBadgeReactionAlertAt: Record<string, number>

  carInvites: Record<string, IncomingCarInvite>

  carEvents: Record<string, OutgoingCarEvent>

  seenCarEvents: Record<string, number>

  avatarThumbnail: { source: string; data: string } | null
}

export const initialBuddiesState: BuddiesState = {
  onboardingComplete: false,
  deviceId: null,
  registeredInboxId: null,
  accountLinkedInboxId: null,
  syncSeq: 0,
  lastSyncAt: 0,
  buddies: [],
  outgoingInvites: [],
  unconfirmedInvites: [],
  incomingClaims: [],
  reconnectInvites: {},
  reconnectOffers: {},
  lapsedReconnects: {},
  refusedInboxIds: [],
  closedInviteIds: {},
  removedBuddies: {},
  rosterVersion: 0,
  pendingRemovals: [],
  slotsNeedRestore: false,
  cards: {},
  publishedCardHashes: {},
  outgoingShares: {},
  unsentShares: {},
  sharedPhotos: {},
  photosAvailable: false,
  profilePhoto: null,
  shareReplies: {},
  guestAvatars: {},
  planSuggestions: {},
  incomingShares: {},
  joinRequests: {},
  askedToJoin: {},
  notifications: [],
  answerMarks: {},
  notificationMarks: { read: {}, dismissed: {} },
  pushRegistrationKey: null,
  pushRegisteredAt: 0,
  sharing: {
    photo: true,
    tenure: true,
    streak: true,
    updatedAt: 0,
    badges: true,
    badgesUpdatedAt: 0,
    pet: true,
    petUpdatedAt: 0,
    plans: true,
    planTimes: 'exact',
    pausedUntil: 0,
    plansUpdatedAt: 0,
    showOnCalendar: false,
    calendarUpdatedAt: 0,
    petVisits: true,
    petVisitsUpdatedAt: 0,
  },
  notificationsEnabled: true,
  joinRequestNotifications: true,
  badgeNotifications: true,
  alertOverrides: {},
  badgeAnnouncements: [],
  lastBadgeAlertAt: {},
  seenBadgeEvents: {},
  sentBadgeReactions: {},
  badgeReactions: {},
  lastBadgeReactionAlertAt: {},
  carInvites: {},
  carEvents: {},
  seenCarEvents: {},
  avatarThumbnail: null,
}

export function occupiedBuddySpots(
  state: Pick<BuddiesState, 'buddies' | 'outgoingInvites'>
): number {
  return state.buddies.length + state.outgoingInvites.length
}

type ExpiringState = Pick<
  BuddiesState,
  | 'outgoingInvites'
  | 'incomingClaims'
  | 'reconnectInvites'
  | 'reconnectOffers'
  | 'lapsedReconnects'
  | 'closedInviteIds'
  | 'incomingShares'
  | 'planSuggestions'
  | 'shareReplies'
  | 'joinRequests'
  | 'askedToJoin'
  | 'notifications'
  | 'carInvites'
  | 'carEvents'
>

export function withoutExpired(
  state: ExpiringState,
  now: number
): ExpiringState {
  const incomingClaims = state.incomingClaims.filter((c) => c.expiresAt > now)
  const incomingShares = Object.fromEntries(
    Object.entries(state.incomingShares).filter(
      ([, share]) => share.expiresAt > now
    )
  )
  const planSuggestions = Object.fromEntries(
    Object.entries(state.planSuggestions).filter(
      ([, item]) => item.expiresAt > now
    )
  )
  const joinRequests = Object.fromEntries(
    Object.entries(state.joinRequests).filter(
      ([, request]) => request.expiresAt > now
    )
  )
  const recent = (at: number) => at + NOTIFICATION_TTL_MS > now

  const carInvites = Object.fromEntries(
    Object.entries(state.carInvites).filter(([, invite]) =>
      invite.status === 'pending' || invite.status === 'cancelled'
        ? invite.expiresAt > now
        : Math.max(
            invite.expiresAt,
            (invite.answeredAt ?? invite.receivedAt) + CAR_INVITE_ANSWER_TTL_MS
          ) > now
    )
  )
  const unlapsed = <T extends { expiresAt: number }>(
    entries: Record<string, T>
  ) =>
    Object.fromEntries(
      Object.entries(entries).filter(([, entry]) => entry.expiresAt > now)
    )
  const reconnectOffers: Record<string, ReconnectOffer> = {}
  const lapsedReconnects = { ...state.lapsedReconnects }
  for (const [from, offer] of Object.entries(state.reconnectOffers)) {
    const invites = offer.invites.filter((invite) => invite.expiresAt > now)
    if (invites.length > 0)
      reconnectOffers[from] = {
        ...offer,
        invites,
        expiresAt: Math.max(...invites.map((invite) => invite.expiresAt)),
      }
    else lapsedReconnects[from] ??= now
  }
  return {
    outgoingInvites: state.outgoingInvites.filter((i) => i.expiresAt > now),
    incomingClaims,
    reconnectInvites: unlapsed(state.reconnectInvites),
    reconnectOffers,

    lapsedReconnects: Object.fromEntries(
      Object.entries(lapsedReconnects).filter(
        ([, at]) => at + LAPSED_RECONNECT_CHECK_MS > now
      )
    ),
    closedInviteIds: Object.fromEntries(
      Object.entries(state.closedInviteIds).filter(
        ([, expiresAt]) => expiresAt > now
      )
    ),
    incomingShares,
    planSuggestions,
    joinRequests,
    askedToJoin: Object.fromEntries(
      Object.entries(state.askedToJoin).filter(
        ([, request]) => request.expiresAt > now
      )
    ),
    shareReplies: Object.fromEntries(
      Object.entries(state.shareReplies)
        .map(([shareId, replies]) => [
          shareId,
          Object.fromEntries(
            Object.entries(replies).filter(([, reply]) => recent(reply.at))
          ),
        ])
        .filter(([, replies]) => Object.keys(replies).length > 0)
    ),
    carInvites,
    carEvents: unexpiredCarEvents(state.carEvents, now),
    notifications: state.notifications.filter(
      (n) =>
        (recent(n.at) ||
          awaitsAnswer(
            n,
            { incomingClaims, incomingShares, carInvites },
            now
          )) &&
        (n.suggestion !== 'proposed' ||
          (n.from &&
            n.shareKey &&
            incomingShareKey(n.from, n.shareKey) in planSuggestions)) &&
        (n.kind === 'joinRequest'
          ? !!n.shareKey &&
            n.shareKey in joinRequests &&
            !joinRequests[n.shareKey].dismissed &&
            !joinRequests[n.shareKey].withdrawn
          : isSpaceInviteNotification(n)
            ? !!n.shareKey &&
              n.shareKey in carInvites &&
              carInvites[n.shareKey].status !== 'cancelled'
            : n.kind === 'shareReply' ||
              !n.shareKey ||
              n.shareKey in incomingShares) &&
        (!n.inviteId ||
          incomingClaims.some((c) => c.inviteId === n.inviteId)) &&
        (n.kind !== 'reconnect' ||
          (!!n.reconnect && n.reconnect in reconnectOffers))
    ),
  }
}

type AnswerState = Pick<BuddiesState, 'incomingClaims' | 'incomingShares'> &
  Partial<Pick<BuddiesState, 'carInvites'>>

export function awaitsAnswer(
  entry: BuddyNotification,
  state: AnswerState,
  now: number
): boolean {
  if (entry.kind === 'claim')
    return state.incomingClaims.some((c) => c.inviteId === entry.inviteId)
  if (entry.kind === 'shareInvite' || entry.kind === 'shareUpdate') {
    const share = state.incomingShares[entry.shareKey ?? '']
    return (
      share?.status === 'pending' &&
      share.expiresAt > now &&
      !hasSharedEventEnded(share, now)
    )
  }
  if (isSpaceInviteNotification(entry)) {
    const invite = state.carInvites?.[entry.shareKey ?? '']
    return invite?.status === 'pending' && invite.expiresAt > now
  }
  return false
}

export function cappedQueue(
  notifications: BuddyNotification[],
  state: AnswerState & Partial<Pick<BuddiesState, 'reconnectOffers'>>,
  now: number
): BuddyNotification[] {
  if (notifications.length <= MAX_NOTIFICATIONS) return notifications
  const kept = (n: BuddyNotification) =>
    awaitsAnswer(n, state, now) ||
    (n.kind === 'reconnect' &&
      n.reconnect !== undefined &&
      n.reconnect in (state.reconnectOffers ?? {}))
  const room = MAX_NOTIFICATIONS - notifications.filter(kept).length
  let others = 0
  return notifications.filter((n) => kept(n) || others++ < room)
}

export function pendingReconnects(
  state: Pick<BuddiesState, 'reconnectOffers' | 'buddies'>,
  now: number
): { from: string; offer: ReconnectOffer; buddy?: Buddy }[] {
  return Object.entries(state.reconnectOffers)
    .filter(([, offer]) => offer.expiresAt > now)
    .map(([from, offer]) => {
      const buddy = state.buddies.find((b) => b.inboxId === from)
      return buddy ? { from, offer, buddy } : { from, offer }
    })
}

export const pendingInviteNotificationId = (shareKey: string) =>
  `pending|${shareKey}`

export function withPendingInvitesQueued(
  state: Pick<BuddiesState, 'notifications' | 'incomingShares' | 'buddies'> &
    Partial<Pick<BuddiesState, 'carInvites' | 'reconnectOffers'>>,
  now: number
): BuddyNotification[] {
  const listed = new Set(
    state.notifications
      .filter(
        (n) =>
          n.kind === 'shareInvite' ||
          n.kind === 'shareUpdate' ||
          isSpaceInviteNotification(n)
      )
      .map((n) => n.shareKey)
  )
  const missing = Object.entries(state.incomingShares).flatMap(
    ([key, share]): BuddyNotification[] => {
      if (share.status !== 'pending' || share.expiresAt <= now) return []
      if (hasSharedEventEnded(share, now)) return []
      if (listed.has(key)) return []
      const buddy = state.buddies.find((b) => b.inboxId === share.from)
      if (!buddy) return []
      return [
        {
          id: pendingInviteNotificationId(key),
          kind: share.planChange ? 'shareUpdate' : 'shareInvite',
          at: share.receivedAt,
          read: false,
          from: share.from,
          name: buddy.name,
          shareKey: key,
          shareType: share.type,
        },
      ]
    }
  )
  for (const [key, invite] of Object.entries(state.carInvites ?? {})) {
    if (invite.status !== 'pending' || invite.expiresAt <= now) continue
    if (listed.has(key)) continue
    const buddy = state.buddies.find((b) => b.inboxId === invite.from)
    if (!buddy) continue
    missing.push({
      id: pendingInviteNotificationId(key),
      kind: invite.family === 'territory' ? 'territoryInvite' : 'carInvite',
      at: invite.receivedAt,
      read: false,
      from: invite.from,
      name: buddy.name,
      shareKey: key,
    })
  }
  const reconnecting = new Set(state.notifications.map((n) => n.reconnect))
  const reconnects = pendingReconnects(
    { buddies: state.buddies, reconnectOffers: state.reconnectOffers ?? {} },
    now
  ).flatMap(({ from, offer }): BuddyNotification[] =>
    reconnecting.has(from) || offer.invites.length === 0
      ? []
      : [
          {
            id: offer.invites[0].eventId,
            kind: 'reconnect',
            at: now,
            read: false,
            name: offer.name,
            reconnect: from,
          },
        ]
  )
  if (missing.length + reconnects.length === 0) return state.notifications
  return [...state.notifications, ...missing, ...reconnects].sort(
    (a, b) => b.at - a.at
  )
}

export const isCarNotification = (entry: Pick<BuddyNotification, 'kind'>) =>
  entry.kind === 'carInvite' || entry.kind === 'carJoined'

export const isTerritoryNotification = (
  entry: Pick<BuddyNotification, 'kind'>
) =>
  entry.kind === 'territoryInvite' ||
  entry.kind === 'territoryJoined' ||
  entry.kind === 'territoryHandoff'

export function listedNotifications(
  notifications: BuddyNotification[],
  { showBadges }: { showBadges: boolean }
): BuddyNotification[] {
  return showBadges
    ? notifications
    : notifications.filter(
        (n) => n.kind !== 'badge' && n.kind !== 'badgeReaction'
      )
}

export const MAX_REFUSED_INBOXES = 4
