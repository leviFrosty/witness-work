import type { z, ZodType } from 'zod'
import {
  PQ_PROOF_PROTOCOL_VERSION,
  decodeStrictBase64Url,
} from '@shared/pq/proofs'
import {
  fromB64u,
  fromUtf8,
  RELAY_ID_PATTERN,
  utf8,
} from '@/features/buddies/lib/bytes'
import { open } from '@/features/buddies/lib/crypto'
import { aad } from '@/features/buddies/lib/keys'
import type { BadgeReactionEmoji } from '@/features/buddies/lib/badgeReactions'
import {
  badgeNewSchema,
  badgeReactionSchema,
  carInviteEventSchema,
  carReplyEventSchema,
  contactTransferReplyEventSchema,
  followUpProposalReplyEventSchema,
  territoryHandoffEventSchema,
  territoryInviteEventSchema,
  joinRequestSchema,
  pairConfirmedSchema,
  pairReconnectSchema,
  pairingCardSchema,
  shareCancelSchema,
  shareInviteSchema,
  shareReplySchema,
  type ShareDetails,
  type ShareReply,
  type ShareType,
} from '@/features/buddies/lib/schemas'
import {
  knownBadges,
  sortedForAnnouncement,
} from '@/features/buddies/lib/sharedBadges'
import type { SharedBadge } from '@/types/badges'

export type BuddiesPushMarker = {
  kind?: string

  seq?: number

  passive?: true

  eventId?: string
  blob?: string
}

const B64U = /^[A-Za-z0-9_-]+$/

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

export function parsePushMarker(value: unknown): BuddiesPushMarker | null {
  const marker = record(value)
  if (!marker) return null
  const { kind, seq, passive, eventId, blob } = marker
  const known = typeof kind === 'string'
  const counted = typeof seq === 'number' && Number.isSafeInteger(seq)
  if (!known && !counted) return null
  const inline =
    known &&
    typeof eventId === 'string' &&
    RELAY_ID_PATTERN.test(eventId) &&
    typeof blob === 'string' &&
    B64U.test(blob)
  return {
    ...(known ? { kind } : {}),
    ...(counted ? { seq } : {}),
    ...(passive === true ? { passive } : {}),
    ...(inline ? { eventId, blob } : {}),
  }
}

export function pushMarkerOf(
  data: Record<string, unknown> | undefined
): BuddiesPushMarker | null {
  if (data?.ww !== undefined) return parsePushMarker(data.ww)
  const json = data?.dataString ?? data?.body
  if (typeof json !== 'string') return null
  try {
    return parsePushMarker(record(JSON.parse(json))?.ww)
  } catch {
    return null
  }
}

export const isBuddiesNewsKind = (kind: string) =>
  kind === 'badge.new' || kind === 'badge.reaction'

export type ShareWhen = { t: ShareType; d: string; s?: number }

export const shareWhen = (
  type: ShareType,
  details: ShareDetails
): ShareWhen => ({
  t: type,
  d: details.d,
  ...(details.s === undefined ? {} : { s: details.s }),
})

export type AlertBuddy = {
  slot: string

  key: string

  name: string

  joinMuted?: true

  badgeMuted?: true

  shares?: Record<string, ShareWhen>
}

export const BUDDY_ALERT_CONTEXT_LIMITS = Object.freeze({
  maxEncodedBytes: 256 * 1024,
  idBytes: 16,
  seedBytes: 32,
  keyBytes: 32,
  maxSafeInteger: Number.MAX_SAFE_INTEGER,
})

export type BuddyAlertDisplay = {
  language: string
  dayFirst: boolean
  clock24: boolean
}

export type BuddyAlertContextBase = {
  v: 1
  inboxId: string

  ownerSeed: string
  buddies: AlertBuddy[]

  invites: { id: string; key: string }[]

  myShares: Record<string, ShareWhen>

  badgeAlerts: boolean

  joinAlerts: boolean

  catalog: { order: string[]; oneTime: string[] }
}

export type LegacyBuddyAlertContext = BuddyAlertContextBase & {
  protocolVersion?: undefined
  accountId?: undefined
  keyEpoch?: undefined
  keyGeneration?: undefined
}

export type V2BuddyAlertContext = BuddyAlertContextBase & {
  protocolVersion: typeof PQ_PROOF_PROTOCOL_VERSION
  accountId: string
  keyEpoch: number
  keyGeneration: number
}

export type BuddyAlertContext = LegacyBuddyAlertContext | V2BuddyAlertContext

export type BuddyAlertContextExtras = {
  relay?: string
  display?: BuddyAlertDisplay
}

export type SerializedBuddyAlertContext = BuddyAlertContext &
  BuddyAlertContextExtras

export type BuddyAlertContextFailureReason =
  | 'invalid_shape'
  | 'unknown_key'
  | 'unsupported_version'
  | 'unsupported_protocol_version'
  | 'ambiguous_context'
  | 'invalid_inbox_id'
  | 'invalid_account_id'
  | 'invalid_owner_seed'
  | 'invalid_key_epoch'
  | 'invalid_key_generation'
  | 'invalid_buddies'
  | 'invalid_invites'
  | 'invalid_shares'
  | 'invalid_flags'
  | 'invalid_catalog'
  | 'invalid_relay'
  | 'invalid_display'
  | 'context_too_large'

export type BuddyAlertContextValidationResult =
  | { ok: true; context: SerializedBuddyAlertContext }
  | { ok: false; reason: BuddyAlertContextFailureReason }

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const ALERT_CONTEXT_BASE_KEYS = new Set([
  'v',
  'inboxId',
  'ownerSeed',
  'buddies',
  'invites',
  'myShares',
  'badgeAlerts',
  'joinAlerts',
  'catalog',
  'relay',
  'display',
])

const ALERT_CONTEXT_V2_KEYS = new Set([
  'protocolVersion',
  'accountId',
  'keyEpoch',
  'keyGeneration',
])

const ALERT_CONTEXT_ALL_KEYS = new Set([
  ...ALERT_CONTEXT_BASE_KEYS,
  ...ALERT_CONTEXT_V2_KEYS,
])

const ALERT_CONTEXT_EXTRAS_KEYS = new Set(['relay', 'display'])
const ALERT_BUDDY_KEYS = new Set([
  'slot',
  'key',
  'name',
  'joinMuted',
  'badgeMuted',
  'shares',
])
const ALERT_INVITE_KEYS = new Set(['id', 'key'])
const ALERT_SHARE_WHEN_KEYS = new Set(['t', 'd', 's'])
const ALERT_CATALOG_KEYS = new Set(['order', 'oneTime'])
const ALERT_DISPLAY_KEYS = new Set(['language', 'dayFirst', 'clock24'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function hasOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false
  }
  return true
}

function isCanonicalB64u(
  value: unknown,
  expectedBytes: number
): value is string {
  return (
    typeof value === 'string' &&
    decodeStrictBase64Url(value, expectedBytes) !== null
  )
}

function isValidRelayUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || /\s/.test(value)) {
    return false
  }
  try {
    const parsed = new URL(value)
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname.length > 0 &&
      parsed.search.length === 0 &&
      parsed.hash.length === 0
    )
  } catch {
    return false
  }
}

function validateShareWhen(value: unknown): ShareWhen | null {
  if (
    !isPlainObject(value) ||
    !hasOnlyAllowedKeys(value, ALERT_SHARE_WHEN_KEYS)
  )
    return null
  const { t, d, s } = value
  if (t !== 'plan' && t !== 'followUp') return null
  if (typeof d !== 'string' || !DAY_PATTERN.test(d)) return null
  if (hasOwn(value, 's') && s !== undefined) {
    if (typeof s !== 'number' || !Number.isSafeInteger(s) || s < 0 || s > 1439)
      return null
    return { t, d, s }
  }
  return { t, d }
}

function validateShareMap(value: unknown): Record<string, ShareWhen> | null {
  if (!isPlainObject(value)) return null
  const out: Record<string, ShareWhen> = {}
  for (const [id, entry] of Object.entries(value)) {
    const checked = validateShareWhen(entry)
    if (!checked) return null
    out[id] = checked
  }
  return out
}

function validateAlertBuddy(value: unknown): AlertBuddy | null {
  if (!isPlainObject(value) || !hasOnlyAllowedKeys(value, ALERT_BUDDY_KEYS))
    return null
  if (!isCanonicalB64u(value.slot, BUDDY_ALERT_CONTEXT_LIMITS.idBytes))
    return null
  if (!isCanonicalB64u(value.key, BUDDY_ALERT_CONTEXT_LIMITS.keyBytes))
    return null
  if (typeof value.name !== 'string') return null
  let joinMuted: true | undefined
  if (hasOwn(value, 'joinMuted') && value.joinMuted !== undefined) {
    if (value.joinMuted !== true) return null
    joinMuted = true
  }
  let badgeMuted: true | undefined
  if (hasOwn(value, 'badgeMuted') && value.badgeMuted !== undefined) {
    if (value.badgeMuted !== true) return null
    badgeMuted = true
  }
  let shares: Record<string, ShareWhen> | undefined
  if (hasOwn(value, 'shares') && value.shares !== undefined) {
    const checkedShares = validateShareMap(value.shares)
    if (!checkedShares) return null
    shares = checkedShares
  }
  return {
    slot: value.slot,
    key: value.key,
    name: value.name,
    ...(joinMuted ? { joinMuted } : {}),
    ...(badgeMuted ? { badgeMuted } : {}),
    ...(shares ? { shares } : {}),
  }
}

function validateAlertInvite(
  value: unknown
): { id: string; key: string } | null {
  if (!isPlainObject(value) || !hasOnlyAllowedKeys(value, ALERT_INVITE_KEYS))
    return null
  if (!isCanonicalB64u(value.id, BUDDY_ALERT_CONTEXT_LIMITS.idBytes))
    return null
  if (!isCanonicalB64u(value.key, BUDDY_ALERT_CONTEXT_LIMITS.keyBytes))
    return null
  return { id: value.id, key: value.key }
}

function validateCatalog(
  value: unknown
): { order: string[]; oneTime: string[] } | null {
  if (!isPlainObject(value) || !hasOnlyAllowedKeys(value, ALERT_CATALOG_KEYS))
    return null
  if (
    !Array.isArray(value.order) ||
    !value.order.every((item) => typeof item === 'string')
  ) {
    return null
  }
  if (
    !Array.isArray(value.oneTime) ||
    !value.oneTime.every((item) => typeof item === 'string')
  ) {
    return null
  }
  return { order: [...value.order], oneTime: [...value.oneTime] }
}

function validateDisplay(value: unknown): BuddyAlertDisplay | null {
  if (!isPlainObject(value) || !hasOnlyAllowedKeys(value, ALERT_DISPLAY_KEYS))
    return null
  if (typeof value.language !== 'string' || value.language.length === 0)
    return null
  if (typeof value.dayFirst !== 'boolean' || typeof value.clock24 !== 'boolean')
    return null
  return {
    language: value.language,
    dayFirst: value.dayFirst,
    clock24: value.clock24,
  }
}

function hasUniqueTopLevelJsonKeys(text: string): boolean {
  const length = text.length
  let index = 0

  const skipWhitespace = () => {
    while (index < length) {
      const code = text.charCodeAt(index)
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        index += 1
      } else {
        break
      }
    }
  }

  const scanString = (): string | null => {
    if (index >= length || text.charCodeAt(index) !== 0x22) return null
    const start = index
    index += 1
    while (index < length) {
      const code = text.charCodeAt(index)
      if (code === 0x5c) {
        index += 2
        if (index > length) return null
      } else if (code === 0x22) {
        index += 1
        try {
          const decoded = JSON.parse(text.slice(start, index))
          return typeof decoded === 'string' ? decoded : null
        } catch {
          return null
        }
      } else {
        index += 1
      }
    }
    return null
  }

  const skipValue = (): boolean => {
    skipWhitespace()
    if (index >= length) return false
    const first = text.charCodeAt(index)
    if (first === 0x22) return scanString() !== null
    if (first === 0x7b || first === 0x5b) {
      let depth = 0
      while (index < length) {
        const code = text.charCodeAt(index)
        if (code === 0x22) {
          if (scanString() === null) return false
          continue
        }
        if (code === 0x7b || code === 0x5b) {
          depth += 1
        } else if (code === 0x7d || code === 0x5d) {
          depth -= 1
          if (depth === 0) {
            index += 1
            return true
          }
          if (depth < 0) return false
        }
        index += 1
      }
      return false
    }
    const start = index
    while (index < length) {
      const code = text.charCodeAt(index)
      if (
        code === 0x2c ||
        code === 0x7d ||
        code === 0x20 ||
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0d
      ) {
        break
      }
      index += 1
    }
    return index > start
  }

  skipWhitespace()
  if (index >= length || text.charCodeAt(index) !== 0x7b) return false
  index += 1
  skipWhitespace()
  if (index < length && text.charCodeAt(index) === 0x7d) {
    index += 1
    skipWhitespace()
    return index === length
  }

  const seen = new Set<string>()
  while (index < length) {
    skipWhitespace()
    const key = scanString()
    if (key === null || seen.has(key)) return false
    seen.add(key)
    skipWhitespace()
    if (index >= length || text.charCodeAt(index) !== 0x3a) return false
    index += 1
    if (!skipValue()) return false
    skipWhitespace()
    if (index >= length) return false
    const next = text.charCodeAt(index)
    if (next === 0x2c) {
      index += 1
      continue
    }
    if (next === 0x7d) {
      index += 1
      skipWhitespace()
      return index === length
    }
    return false
  }
  return false
}

export function validateBuddyAlertContext(
  value: unknown
): BuddyAlertContextValidationResult {
  if (!isPlainObject(value)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (!hasOnlyAllowedKeys(value, ALERT_CONTEXT_ALL_KEYS)) {
    return { ok: false, reason: 'unknown_key' }
  }
  if (value.v !== 1) {
    return { ok: false, reason: 'unsupported_version' }
  }
  if (!isCanonicalB64u(value.inboxId, BUDDY_ALERT_CONTEXT_LIMITS.idBytes)) {
    return { ok: false, reason: 'invalid_inbox_id' }
  }
  if (!isCanonicalB64u(value.ownerSeed, BUDDY_ALERT_CONTEXT_LIMITS.seedBytes)) {
    return { ok: false, reason: 'invalid_owner_seed' }
  }

  const hasProtocolVersion =
    hasOwn(value, 'protocolVersion') && value.protocolVersion !== undefined
  const hasAccountId =
    hasOwn(value, 'accountId') && value.accountId !== undefined
  const hasKeyEpoch = hasOwn(value, 'keyEpoch') && value.keyEpoch !== undefined
  const hasKeyGeneration =
    hasOwn(value, 'keyGeneration') && value.keyGeneration !== undefined

  let v2Auth: {
    protocolVersion: typeof PQ_PROOF_PROTOCOL_VERSION
    accountId: string
    keyEpoch: number
    keyGeneration: number
  } | null = null

  if (hasProtocolVersion) {
    if (value.protocolVersion !== PQ_PROOF_PROTOCOL_VERSION) {
      return { ok: false, reason: 'unsupported_protocol_version' }
    }
    if (!isCanonicalB64u(value.accountId, BUDDY_ALERT_CONTEXT_LIMITS.idBytes)) {
      return { ok: false, reason: 'invalid_account_id' }
    }
    if (
      typeof value.keyEpoch !== 'number' ||
      !Number.isSafeInteger(value.keyEpoch) ||
      value.keyEpoch < 0 ||
      value.keyEpoch > BUDDY_ALERT_CONTEXT_LIMITS.maxSafeInteger
    ) {
      return { ok: false, reason: 'invalid_key_epoch' }
    }
    if (
      typeof value.keyGeneration !== 'number' ||
      !Number.isSafeInteger(value.keyGeneration) ||
      value.keyGeneration < 1 ||
      value.keyGeneration > BUDDY_ALERT_CONTEXT_LIMITS.maxSafeInteger
    ) {
      return { ok: false, reason: 'invalid_key_generation' }
    }
    v2Auth = {
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      accountId: value.accountId,
      keyEpoch: value.keyEpoch,
      keyGeneration: value.keyGeneration,
    }
  } else if (hasAccountId || hasKeyEpoch || hasKeyGeneration) {
    return { ok: false, reason: 'ambiguous_context' }
  }

  if (!Array.isArray(value.buddies)) {
    return { ok: false, reason: 'invalid_buddies' }
  }
  const buddies: AlertBuddy[] = []
  for (const entry of value.buddies) {
    const checked = validateAlertBuddy(entry)
    if (!checked) return { ok: false, reason: 'invalid_buddies' }
    buddies.push(checked)
  }

  if (!Array.isArray(value.invites)) {
    return { ok: false, reason: 'invalid_invites' }
  }
  const invites: { id: string; key: string }[] = []
  for (const entry of value.invites) {
    const checked = validateAlertInvite(entry)
    if (!checked) return { ok: false, reason: 'invalid_invites' }
    invites.push(checked)
  }

  const myShares = validateShareMap(value.myShares)
  if (!myShares) {
    return { ok: false, reason: 'invalid_shares' }
  }

  if (
    typeof value.badgeAlerts !== 'boolean' ||
    typeof value.joinAlerts !== 'boolean'
  ) {
    return { ok: false, reason: 'invalid_flags' }
  }

  const catalog = validateCatalog(value.catalog)
  if (!catalog) {
    return { ok: false, reason: 'invalid_catalog' }
  }

  let relay: string | undefined
  if (hasOwn(value, 'relay') && value.relay !== undefined) {
    if (!isValidRelayUrl(value.relay)) {
      return { ok: false, reason: 'invalid_relay' }
    }
    relay = value.relay
  }

  let display: BuddyAlertDisplay | undefined
  if (hasOwn(value, 'display') && value.display !== undefined) {
    const checkedDisplay = validateDisplay(value.display)
    if (!checkedDisplay) return { ok: false, reason: 'invalid_display' }
    display = checkedDisplay
  }

  const baseNormalized: LegacyBuddyAlertContext & BuddyAlertContextExtras = {
    v: 1,
    inboxId: value.inboxId,
    ownerSeed: value.ownerSeed,
    buddies,
    invites,
    myShares,
    badgeAlerts: value.badgeAlerts,
    joinAlerts: value.joinAlerts,
    catalog,
    ...(relay !== undefined ? { relay } : {}),
    ...(display !== undefined ? { display } : {}),
  }

  const normalized: SerializedBuddyAlertContext = v2Auth
    ? {
        ...baseNormalized,
        protocolVersion: v2Auth.protocolVersion,
        accountId: v2Auth.accountId,
        keyEpoch: v2Auth.keyEpoch,
        keyGeneration: v2Auth.keyGeneration,
      }
    : baseNormalized

  if (
    utf8(JSON.stringify(normalized)).byteLength >
    BUDDY_ALERT_CONTEXT_LIMITS.maxEncodedBytes
  ) {
    return { ok: false, reason: 'context_too_large' }
  }

  return { ok: true, context: normalized }
}

export function serializeBuddyAlertContext(
  context: unknown,
  extras?: BuddyAlertContextExtras
): string | null {
  if (!isPlainObject(context)) return null
  if (
    extras !== undefined &&
    (!isPlainObject(extras) ||
      !hasOnlyAllowedKeys(extras, ALERT_CONTEXT_EXTRAS_KEYS))
  ) {
    return null
  }
  const merged =
    extras !== undefined
      ? {
          ...context,
          ...(hasOwn(extras, 'relay') && extras.relay !== undefined
            ? { relay: extras.relay }
            : {}),
          ...(hasOwn(extras, 'display') && extras.display !== undefined
            ? { display: extras.display }
            : {}),
        }
      : context
  const validated = validateBuddyAlertContext(merged)
  if (!validated.ok) return null
  const serialized = JSON.stringify(validated.context)
  if (
    utf8(serialized).byteLength > BUDDY_ALERT_CONTEXT_LIMITS.maxEncodedBytes
  ) {
    return null
  }
  return serialized
}

export function parseBuddyAlertContextJson(
  text: string
): BuddyAlertContextValidationResult {
  if (typeof text !== 'string' || text.length === 0) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (utf8(text).byteLength > BUDDY_ALERT_CONTEXT_LIMITS.maxEncodedBytes) {
    return { ok: false, reason: 'context_too_large' }
  }
  if (!hasUniqueTopLevelJsonKeys(text)) {
    return { ok: false, reason: 'ambiguous_context' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid_shape' }
  }
  return validateBuddyAlertContext(parsed)
}

export type AlertWhen = { d: string; s?: number }

export type BuddyAlert =
  | { type: 'claimed'; name: string }
  | { type: 'paired'; name: string }
  | { type: 'reconnect'; name: string }
  | {
      type: 'share'
      action: 'invite' | 'update' | 'cancel'
      shareType: ShareType
      name: string
      when?: AlertWhen
    }
  | {
      type: 'reply'
      reply: ShareReply
      name: string
      shareType?: ShareType
      when?: AlertWhen
    }
  | { type: 'joinRequest'; name: string; when: AlertWhen }
  | { type: 'badge'; name: string; badges: SharedBadge[] }
  | {
      type: 'badgeReaction'
      name: string
      reaction: BadgeReactionEmoji
      badge: SharedBadge
    }
  | { type: 'carInvite'; name: string }
  | { type: 'carJoined'; name: string }
  | { type: 'territoryInvite'; name: string; handoff: boolean }
  | { type: 'territoryJoined'; name: string }
  | { type: 'territoryHandoff'; name: string }
  | { type: 'contactInvite'; name: string }
  | { type: 'contactTransfer'; name: string }
  | { type: 'contactTransferReply'; name: string; accepted: boolean }
  | { type: 'followUpProposal'; name: string }
  | { type: 'followUpProposalReply'; name: string; accepted: boolean }

export type BuddyAlertFailure =
  | 'noContext'
  | 'noEvent'
  | 'unknownSender'
  | 'unreadable'
  | 'unknownKind'

export type BuddyAlertOutcome =
  | { alert: BuddyAlert }
  | { quiet: true }
  | { failed: BuddyAlertFailure }

export type DescribedPush = BuddyAlertOutcome & {
  kind?: string
  invitationEventId?: string
}

export type SealedEvent = {
  eventId: string
  kind: string
  blob: string

  slotId?: string
}

const failed = (reason: BuddyAlertFailure): BuddyAlertOutcome => ({
  failed: reason,
})

function opened(key: string, blob: string, context: string): Uint8Array | null {
  try {
    return open(fromB64u(key), blob, context)
  } catch {
    return null
  }
}

function json(plaintext: Uint8Array): unknown {
  try {
    return JSON.parse(fromUtf8(plaintext))
  } catch {
    return undefined
  }
}

function parsed<S extends ZodType>(
  schema: S,
  value: unknown
): z.output<S> | null {
  const result = schema.safeParse(value)
  return result.success ? (result.data as z.output<S>) : null
}

const whenOf = (share: ShareWhen | undefined): AlertWhen | undefined =>
  share && { d: share.d, ...(share.s === undefined ? {} : { s: share.s }) }

type Handler =
  | 'paired'
  | 'reconnect'
  | 'share'
  | 'reply'
  | 'joinRequest'
  | 'quiet'
  | 'badge'
  | 'badgeReaction'
  | 'carInvite'
  | 'carReply'
  | 'territoryInvite'
  | 'territoryReply'
  | 'territoryHandoff'
  | 'contactInvite'
  | 'contactTransfer'
  | 'contactTransferReply'
  | 'followUpProposal'
  | 'followUpProposalReply'

function handlerOf(kind: string): Handler | null {
  if (kind === 'pair.confirmed') return 'paired'
  if (kind === 'pair.reconnect') return 'reconnect'
  if (kind === 'share.reply') return 'reply'
  if (/^(plan|followup)\.(invite|update|cancel)$/.test(kind)) return 'share'
  if (/^join\.request\.[0-9a-f]{12}$/.test(kind)) return 'joinRequest'

  if (kind === 'join.cancel') return 'quiet'
  if (kind === 'badge.new') return 'badge'
  if (kind === 'badge.reaction') return 'badgeReaction'
  if (kind === 'car.invite') return 'carInvite'
  if (kind === 'car.reply') return 'carReply'

  if (kind === 'car.cancel') return 'quiet'
  if (kind === 'territory.invite') return 'territoryInvite'
  if (kind === 'territory.reply') return 'territoryReply'
  if (kind === 'territory.handoff') return 'territoryHandoff'
  if (kind === 'territory.cancel') return 'quiet'
  if (kind === 'contact.invite') return 'contactInvite'
  if (kind === 'contact.transfer') return 'contactTransfer'
  if (kind === 'contact.transfer.reply') return 'contactTransferReply'
  if (kind === 'contact.cancel' || kind === 'contact.reply') return 'quiet'
  if (kind === 'followup.propose') return 'followUpProposal'
  if (kind === 'followup.propose.reply') return 'followUpProposalReply'
  if (kind === 'followup.guest.cancel') return 'quiet'
  return null
}

export function describeBuddyEvent(
  context: BuddyAlertContextBase,
  event: SealedEvent
): BuddyAlertOutcome {
  if (event.kind === 'invite.claimed') {
    const invite = context.invites.find((i) => i.id === event.eventId)
    if (!invite) return failed('unknownSender')
    const plaintext = opened(invite.key, event.blob, aad.claim(invite.id))
    if (!plaintext) return failed('unknownSender')
    const claim = parsed(pairingCardSchema, json(plaintext))
    return claim
      ? { alert: { type: 'claimed', name: claim.name } }
      : failed('unreadable')
  }

  const handler = handlerOf(event.kind)
  if (!handler) return failed('unknownKind')
  if (handler === 'quiet') return { quiet: true }

  let sender: { buddy: AlertBuddy; plaintext: Uint8Array } | null = null
  for (const buddy of context.buddies) {
    if (event.slotId !== undefined && buddy.slot !== event.slotId) continue
    const plaintext = opened(
      buddy.key,
      event.blob,
      aad.event(context.inboxId, buddy.slot, event.eventId)
    )
    if (plaintext) {
      sender = { buddy, plaintext }
      break
    }
  }
  if (!sender) return failed('unknownSender')
  const { buddy } = sender
  const body = json(sender.plaintext)
  const name = buddy.name

  switch (handler) {
    case 'paired':
      return parsed(pairConfirmedSchema, body)
        ? { alert: { type: 'paired', name } }
        : failed('unreadable')
    case 'reconnect':
      return parsed(pairReconnectSchema, body)
        ? { alert: { type: 'reconnect', name } }
        : failed('unreadable')
    case 'share': {
      const [prefix, action] = event.kind.split('.') as [
        string,
        'invite' | 'update' | 'cancel',
      ]
      const shareType: ShareType = prefix === 'plan' ? 'plan' : 'followUp'
      if (action === 'cancel') {
        const cancel = parsed(shareCancelSchema, body)
        if (!cancel) return failed('unreadable')
        const when = whenOf(buddy.shares?.[cancel.id])
        return {
          alert: {
            type: 'share',
            action,
            shareType,
            name,
            ...(when ? { when } : {}),
          },
        }
      }
      const invite = parsed(shareInviteSchema, body)
      if (!invite || invite.type !== shareType) return failed('unreadable')
      return {
        alert: {
          type: 'share',
          action,
          shareType,
          name,
          when: whenOf(shareWhen(shareType, invite.details))!,
        },
      }
    }
    case 'reply': {
      const reply = parsed(shareReplySchema, body)
      if (!reply) return failed('unreadable')
      const mine = context.myShares[reply.id]
      return {
        alert: {
          type: 'reply',
          reply: reply.status,
          name,
          ...(mine ? { shareType: mine.t, when: whenOf(mine)! } : {}),
        },
      }
    }
    case 'joinRequest': {
      const request = parsed(joinRequestSchema, body)
      if (!request) return failed('unreadable')
      if (!context.joinAlerts || buddy.joinMuted) return { quiet: true }
      return {
        alert: {
          type: 'joinRequest',
          name,
          when: {
            d: request.d,
            ...(request.s === undefined ? {} : { s: request.s }),
          },
        },
      }
    }
    case 'badge': {
      const news = parsed(badgeNewSchema, body)
      if (!news) return failed('unreadable')
      if (!context.badgeAlerts || buddy.badgeMuted) return { quiet: true }
      return {
        alert: {
          type: 'badge',
          name,
          badges: sortedForAnnouncement(knownBadges(news.badges)),
        },
      }
    }
    case 'badgeReaction': {
      const reaction = parsed(badgeReactionSchema, body)
      if (!reaction) return failed('unreadable')
      if (!context.badgeAlerts || buddy.badgeMuted) return { quiet: true }
      const [badge] = knownBadges([reaction.badge])
      if (!badge) return failed('unreadable')
      return {
        alert: { type: 'badgeReaction', name, reaction: reaction.e, badge },
      }
    }
    case 'carInvite':
      return parsed(carInviteEventSchema, body)
        ? { alert: { type: 'carInvite', name } }
        : failed('unreadable')
    case 'carReply': {
      const reply = parsed(carReplyEventSchema, body)
      if (!reply) return failed('unreadable')

      return reply.status === 'joined'
        ? { alert: { type: 'carJoined', name } }
        : { quiet: true }
    }
    case 'territoryInvite': {
      const invite = parsed(territoryInviteEventSchema, body)
      return invite
        ? { alert: { type: 'territoryInvite', name, handoff: invite.handoff } }
        : failed('unreadable')
    }
    case 'territoryReply': {
      const reply = parsed(carReplyEventSchema, body)
      if (!reply) return failed('unreadable')
      return reply.status === 'joined'
        ? { alert: { type: 'territoryJoined', name } }
        : { quiet: true }
    }
    case 'territoryHandoff':
      return parsed(territoryHandoffEventSchema, body)
        ? { alert: { type: 'territoryHandoff', name } }
        : failed('unreadable')
    case 'contactInvite':
      return { alert: { type: 'contactInvite', name } }
    case 'contactTransfer':
      return { alert: { type: 'contactTransfer', name } }
    case 'contactTransferReply': {
      const reply = parsed(contactTransferReplyEventSchema, body)
      if (!reply) return failed('unreadable')
      if (reply.status === 'cancelled') return { quiet: true }
      return {
        alert: {
          type: 'contactTransferReply',
          name,
          accepted: reply.status === 'accepted',
        },
      }
    }
    case 'followUpProposal':
      return { alert: { type: 'followUpProposal', name } }
    case 'followUpProposalReply': {
      const reply = parsed(followUpProposalReplyEventSchema, body)
      if (!reply) return failed('unreadable')
      return {
        alert: {
          type: 'followUpProposalReply',
          name,
          accepted: reply.decision === 'accepted',
        },
      }
    }
  }
}
