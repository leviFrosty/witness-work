import { memberCheck, memberTag } from '@/lib/sharedSpaces/crypto'
import type {
  PendingTransfer,
  SpaceInviteEntry,
  SpaceMemberEntry,
} from '@/lib/sharedSpaces/client'
import {
  clip,
  epochOfKeysRecord,
  idInRecordId,
  inviteRecordId,
  keysRecordId,
  MEMBER_AVATAR_MAX,
  MEMBER_NAME_MAX,
  memberRecordId,
  openRecord,
  readKeysData,
  sealRecord,
  type SpaceRecordAddress,
} from '@/lib/sharedSpaces/records'
import { parseRichText } from '@/lib/richText/parse'
import { resolveScopedSettings } from '@/lib/scopedSettings'
import {
  type Address,
  type Contact,
  type ContactAccessSettings,
  type ContactFollowUpChangesAccess,
  type ContactShareScope,
  type Coordinate,
  DEFAULT_CONTACT_ACCESS,
  type SharedContactCompletionState,
  type SharedContactInvite,
  type SharedContactMember,
  type SharedContactMeta,
  type SharedContactTransfer,
} from '@/types/contact'
import type { CustomFieldDefinition } from '@/types/customField'
import type { RichText } from '@/types/richText'
import type {
  FollowUpProposal,
  FollowUpProposalStatus,
  Visit,
  VisitCoVisitor,
  VisitNoteEntry,
} from '@/types/visit'

export const CONTACT_CORE_RECORD_ID = 'c'
export const POLICY_RECORD_ID = 'o.policy'
export const MODERATION_RECORD_ID = 'o.mod'

export const visitRecordId = (visitId: string) => `v.${visitId}`

export const noteEntryRecordId = (authorMemberId: string, noteId: string) =>
  `n.${authorMemberId}.${noteId}`

export function visitIdFromRecordId(recordId: string): string | null {
  if (!recordId.startsWith('v.')) return null
  const id = recordId.slice(2)
  return id.length > 0 ? id : null
}

export function parseNoteEntryRecordId(
  recordId: string
): { authorMemberId: string; noteId: string } | null {
  if (!recordId.startsWith('n.')) return null
  const rest = recordId.slice(2)
  const dot = rest.indexOf('.')
  if (dot <= 0 || dot >= rest.length - 1) return null
  return {
    authorMemberId: rest.slice(0, dot),
    noteId: rest.slice(dot + 1),
  }
}

export { inviteRecordId, keysRecordId, memberRecordId }

export type SharedCustomFieldDefSnapshot = {
  id: string
  label: string
  type?: 'text' | 'number' | 'date' | 'url'
}

export type ContactCoreRecordData = {
  id: string
  name: string
  phone?: string
  phoneRegionCode?: string
  email?: string
  gender?: 'male' | 'female' | 'unknown'
  address?: Address
  coordinate?: Coordinate
  customFields?: Record<string, string>
  customFieldDefs?: SharedCustomFieldDefSnapshot[]
  createdAt: string
  scope?: ContactShareScope
  anchorVisitId?: string
  plannedDate?: string
  topic?: string
  isBibleStudy?: boolean
  completionState?: SharedContactCompletionState
  completedByName?: string
  completedAt?: number
  completedNotAtHome?: boolean
}

export type SharedFollowUpProposalRecord = {
  id: string
  fromInboxId: string
  fromMemberId?: string
  fromName: string
  proposedDate: string
  proposedTopic?: string
  note?: string
  createdAt: number
  status: FollowUpProposalStatus
}

export type SharedFollowUpRecord = {
  date: string
  topic?: string
  dismissed?: boolean
  buddies?: string[]
  leadMemberId?: string
  leadName?: string
  proposals?: SharedFollowUpProposalRecord[]
}

export type VisitRecordData = {
  id: string
  contactId: string
  date: string
  isBibleStudy: boolean
  notAtHome?: boolean
  note?: string
  noteDoc?: RichText
  customFields?: Record<string, string>
  authorMemberId?: string
  authorInboxId?: string
  authorName?: string
  authorColor?: string
  coVisitors?: VisitCoVisitor[]
  editedByName?: string
  followUp?: SharedFollowUpRecord
}

export type SharedVisitNoteRecordData = {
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

export type ContactPolicyRecordData = {
  defaults: ContactAccessSettings
  overrides?: Record<string, Partial<ContactAccessSettings>>
}

export type ModeratedNoteEdit = {
  note: string
  noteDoc: RichText
  editedByName: string
  updatedAt: number
}

export type ContactModerationRecordData = {
  deletedNoteIds?: string[]
  deletedVisitIds?: string[]
  noteEdits?: Record<string, ModeratedNoteEdit>
}

export type ContactMemberRecordData = {
  name: string
  inboxId?: string
  color?: string
  avatar?: string
  tag: string
  joinedAt: number
  formerOwner?: boolean
  check: string
}

export type ContactInviteRecordData = {
  invitedBy: string
  inboxId: string
  name: string
  tag: string
  createdAt: number
  expiresAt: number
  isTransfer?: boolean
}

export type ContactRecordPayload =
  | { kind: 'contact'; data?: ContactCoreRecordData }
  | { kind: 'visit'; data?: VisitRecordData }
  | { kind: 'note'; data?: SharedVisitNoteRecordData }
  | { kind: 'policy'; data?: ContactPolicyRecordData }
  | { kind: 'moderation'; data?: ContactModerationRecordData }
  | { kind: 'member'; data?: ContactMemberRecordData }
  | { kind: 'invite'; data?: ContactInviteRecordData }
  | { kind: 'keys'; data?: { prev: string } }

export type OpenedContactSpaceRecord =
  | { kind: 'contact'; deleted: boolean; data?: ContactCoreRecordData }
  | {
      kind: 'visit'
      visitId: string
      deleted: boolean
      data?: VisitRecordData
    }
  | {
      kind: 'note'
      authorMemberId: string
      noteId: string
      deleted: boolean
      data?: SharedVisitNoteRecordData
    }
  | {
      kind: 'policy'
      deleted: boolean
      data?: ContactPolicyRecordData
    }
  | {
      kind: 'moderation'
      deleted: boolean
      data?: ContactModerationRecordData
    }
  | {
      kind: 'member'
      memberId: string
      deleted: boolean
      data?: ContactMemberRecordData
    }
  | {
      kind: 'invite'
      inviteId: string
      deleted: boolean
      data?: ContactInviteRecordData
    }
  | {
      kind: 'keys'
      epoch: number
      deleted: boolean
      prevKey?: Uint8Array
    }
  | { kind: 'unknown'; deleted: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

function toIsoDate(value: Date | string | number): string {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime())
    ? new Date(0).toISOString()
    : date.toISOString()
}

function parseIsoDate(value: unknown): Date | null {
  if (!isString(value)) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function cleanAddress(address: Address | undefined): Address | undefined {
  if (!address) return undefined
  const out: Address = {}
  if (address.line1) out.line1 = address.line1
  if (address.line2) out.line2 = address.line2
  if (address.city) out.city = address.city
  if (address.state) out.state = address.state
  if (address.zip) out.zip = address.zip
  if (address.country) out.country = address.country
  return Object.keys(out).length > 0 ? out : undefined
}

function parseAddress(value: unknown): Address | undefined {
  if (!isRecord(value)) return undefined
  const out: Address = {}
  if (isString(value.line1)) out.line1 = value.line1
  if (isString(value.line2)) out.line2 = value.line2
  if (isString(value.city)) out.city = value.city
  if (isString(value.state)) out.state = value.state
  if (isString(value.zip)) out.zip = value.zip
  if (isString(value.country)) out.country = value.country
  return Object.keys(out).length > 0 ? out : undefined
}

function parseCoordinate(value: unknown): Coordinate | undefined {
  if (!isRecord(value)) return undefined
  if (!isFiniteNumber(value.latitude) || !isFiniteNumber(value.longitude))
    return undefined
  return { latitude: value.latitude, longitude: value.longitude }
}

function parseStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const entries = Object.entries(value).filter(([, v]) => isString(v)) as [
    string,
    string,
  ][]
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

const CUSTOM_FIELD_TYPES = new Set(['text', 'number', 'date', 'url'])

function parseCustomFieldDefs(
  value: unknown
): SharedCustomFieldDefSnapshot[] | undefined {
  if (!Array.isArray(value)) return undefined
  const defs: SharedCustomFieldDefSnapshot[] = []
  for (const item of value) {
    if (!isRecord(item) || !isString(item.id) || !isString(item.label)) continue
    defs.push({
      id: item.id,
      label: item.label,
      ...(isString(item.type) && CUSTOM_FIELD_TYPES.has(item.type)
        ? { type: item.type as SharedCustomFieldDefSnapshot['type'] }
        : {}),
    })
  }
  return defs.length > 0 ? defs : undefined
}

const PROPOSAL_STATUSES = new Set<FollowUpProposalStatus>([
  'pending',
  'accepted',
  'declined',
  'superseded',
])

const FOLLOW_UP_CHANGES_VALUES = new Set<ContactFollowUpChangesAccess>([
  'edit',
  'suggest',
  'view',
])

function parseAccessPartial(
  value: unknown
): Partial<ContactAccessSettings> | undefined {
  if (!isRecord(value)) return undefined
  const out: Partial<ContactAccessSettings> = {}
  if (typeof value.history === 'boolean') out.history = value.history
  if (typeof value.historyNotes === 'boolean')
    out.historyNotes = value.historyNotes
  if (typeof value.logVisits === 'boolean') out.logVisits = value.logVisits
  if (typeof value.followUps === 'boolean') out.followUps = value.followUps
  if (
    isString(value.followUpChanges) &&
    FOLLOW_UP_CHANGES_VALUES.has(
      value.followUpChanges as ContactFollowUpChangesAccess
    )
  ) {
    out.followUpChanges = value.followUpChanges as ContactFollowUpChangesAccess
  }
  if (typeof value.contactChannels === 'boolean')
    out.contactChannels = value.contactChannels
  return Object.keys(out).length > 0 ? out : undefined
}

export function parsePolicyRecord(
  data: Record<string, unknown>
): ContactPolicyRecordData | null {
  const defaultsPatch = parseAccessPartial(data.defaults)
  const defaults: ContactAccessSettings = {
    ...DEFAULT_CONTACT_ACCESS,
    ...defaultsPatch,
  }
  let overrides: Record<string, Partial<ContactAccessSettings>> | undefined
  if (isRecord(data.overrides)) {
    const map: Record<string, Partial<ContactAccessSettings>> = {}
    for (const [memberId, raw] of Object.entries(data.overrides)) {
      const parsed = parseAccessPartial(raw)
      if (parsed) map[memberId] = parsed
    }
    if (Object.keys(map).length > 0) overrides = map
  }
  return {
    defaults,
    ...(overrides ? { overrides } : {}),
  }
}

export function parseModerationRecord(
  data: Record<string, unknown>
): ContactModerationRecordData | null {
  const deletedNoteIds = Array.isArray(data.deletedNoteIds)
    ? data.deletedNoteIds.filter(isString)
    : undefined
  const deletedVisitIds = Array.isArray(data.deletedVisitIds)
    ? data.deletedVisitIds.filter(isString)
    : undefined
  let noteEdits: Record<string, ModeratedNoteEdit> | undefined
  if (isRecord(data.noteEdits)) {
    const map: Record<string, ModeratedNoteEdit> = {}
    for (const [noteId, raw] of Object.entries(data.noteEdits)) {
      if (!isRecord(raw) || !isString(raw.editedByName)) continue
      const noteDoc = parseRichText(raw.noteDoc)
      if (!noteDoc || !isFiniteNumber(raw.updatedAt)) continue
      map[noteId] = {
        note: isString(raw.note) ? raw.note : '',
        noteDoc,
        editedByName: raw.editedByName,
        updatedAt: raw.updatedAt,
      }
    }
    if (Object.keys(map).length > 0) noteEdits = map
  }
  return {
    ...(deletedNoteIds && deletedNoteIds.length > 0 ? { deletedNoteIds } : {}),
    ...(deletedVisitIds && deletedVisitIds.length > 0
      ? { deletedVisitIds }
      : {}),
    ...(noteEdits ? { noteEdits } : {}),
  }
}

export function parseNoteEntryRecord(
  fallbackAuthorMemberId: string,
  fallbackNoteId: string,
  data: Record<string, unknown>
): SharedVisitNoteRecordData | null {
  if (!isString(data.visitId) || !isString(data.authorName)) return null
  const noteDoc = parseRichText(data.noteDoc)
  if (!noteDoc) return null
  const createdAt = isFiniteNumber(data.createdAt) ? data.createdAt : 0
  const updatedAt = isFiniteNumber(data.updatedAt) ? data.updatedAt : createdAt
  return {
    id: isString(data.id) ? data.id : fallbackNoteId,
    visitId: data.visitId,
    authorMemberId: fallbackAuthorMemberId,
    ...(isString(data.authorInboxId)
      ? { authorInboxId: data.authorInboxId }
      : {}),
    authorName: clip(data.authorName, MEMBER_NAME_MAX),
    ...(isString(data.authorColor) ? { authorColor: data.authorColor } : {}),
    note: isString(data.note) ? data.note : '',
    noteDoc,
    createdAt,
    updatedAt,
    ...(isString(data.editedByName) ? { editedByName: data.editedByName } : {}),
  }
}

function parseCoVisitors(value: unknown): VisitCoVisitor[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: VisitCoVisitor[] = []
  for (const item of value) {
    if (!isRecord(item) || !isString(item.memberId) || !isString(item.name))
      continue
    out.push({
      memberId: item.memberId,
      name: item.name,
      ...(isString(item.inboxId) ? { inboxId: item.inboxId } : {}),
      ...(isString(item.color) ? { color: item.color } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

function parseProposals(
  value: unknown
): SharedFollowUpProposalRecord[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: SharedFollowUpProposalRecord[] = []
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isString(item.id) ||
      !isString(item.fromInboxId) ||
      !isString(item.fromName) ||
      !isString(item.proposedDate) ||
      !parseIsoDate(item.proposedDate) ||
      !isFiniteNumber(item.createdAt) ||
      !isString(item.status) ||
      !PROPOSAL_STATUSES.has(item.status as FollowUpProposalStatus)
    )
      continue
    out.push({
      id: item.id,
      fromInboxId: item.fromInboxId,
      ...(isString(item.fromMemberId)
        ? { fromMemberId: item.fromMemberId }
        : {}),
      fromName: item.fromName,
      proposedDate: item.proposedDate,
      ...(isString(item.proposedTopic)
        ? { proposedTopic: item.proposedTopic }
        : {}),
      ...(isString(item.note) ? { note: item.note } : {}),
      createdAt: item.createdAt,
      status: item.status as FollowUpProposalStatus,
    })
  }
  return out.length > 0 ? out : undefined
}

function parseFollowUp(value: unknown): SharedFollowUpRecord | undefined {
  if (!isRecord(value) || !isString(value.date) || !parseIsoDate(value.date))
    return undefined
  const buddies = Array.isArray(value.buddies)
    ? value.buddies.filter(isString)
    : undefined
  const proposals = parseProposals(value.proposals)
  return {
    date: value.date,
    ...(isString(value.topic) ? { topic: value.topic } : {}),
    ...(typeof value.dismissed === 'boolean'
      ? { dismissed: value.dismissed }
      : {}),
    ...(buddies && buddies.length > 0 ? { buddies } : {}),
    ...(isString(value.leadMemberId)
      ? { leadMemberId: value.leadMemberId }
      : {}),
    ...(isString(value.leadName) ? { leadName: value.leadName } : {}),
    ...(proposals ? { proposals } : {}),
  }
}

export function serializeContactCore(
  contact: Contact,
  customFieldDefs?: readonly CustomFieldDefinition[],
  extra?: {
    scope?: ContactShareScope
    anchorVisitId?: string
    plannedDate?: Date | string
    topic?: string
    isBibleStudy?: boolean
    completionState?: SharedContactCompletionState
    completedByName?: string
    completedAt?: number
    completedNotAtHome?: boolean
    includeChannels?: boolean
  }
): ContactCoreRecordData {
  const address = cleanAddress(contact.address)
  const includeChannels = extra?.includeChannels ?? true
  const isFollowUpOnly = extra?.scope === 'followUp'
  const customFields =
    !isFollowUpOnly &&
    contact.customFields &&
    Object.keys(contact.customFields).length > 0
      ? { ...contact.customFields }
      : undefined
  const usedIds = customFields ? new Set(Object.keys(customFields)) : null
  const defsSnapshot =
    usedIds && customFieldDefs
      ? customFieldDefs
          .filter((d) => !d.archived && usedIds.has(d.id))
          .map((d) => ({
            id: d.id,
            label: d.label,
            ...(d.type ? { type: d.type } : {}),
          }))
      : undefined

  return {
    id: contact.id,
    name: contact.name,
    ...(includeChannels && contact.phone ? { phone: contact.phone } : {}),
    ...(includeChannels && contact.phoneRegionCode
      ? { phoneRegionCode: contact.phoneRegionCode }
      : {}),
    ...(includeChannels && contact.email ? { email: contact.email } : {}),
    ...(contact.gender ? { gender: contact.gender } : {}),
    ...(address ? { address } : {}),
    ...(contact.coordinate
      ? {
          coordinate: {
            latitude: contact.coordinate.latitude,
            longitude: contact.coordinate.longitude,
          },
        }
      : {}),
    ...(customFields ? { customFields } : {}),
    ...(defsSnapshot && defsSnapshot.length > 0
      ? { customFieldDefs: defsSnapshot }
      : {}),
    createdAt: toIsoDate(contact.createdAt),
    ...(extra?.scope ? { scope: extra.scope } : {}),
    ...(extra?.anchorVisitId ? { anchorVisitId: extra.anchorVisitId } : {}),
    ...(extra?.plannedDate
      ? { plannedDate: toIsoDate(extra.plannedDate) }
      : {}),
    ...(extra?.topic ? { topic: extra.topic } : {}),
    ...(extra?.isBibleStudy !== undefined
      ? { isBibleStudy: extra.isBibleStudy }
      : {}),
    ...(extra?.completionState
      ? { completionState: extra.completionState }
      : {}),
    ...(extra?.completedByName
      ? { completedByName: extra.completedByName }
      : {}),
    ...(extra?.completedAt !== undefined
      ? { completedAt: extra.completedAt }
      : {}),
    ...(extra?.completedNotAtHome !== undefined
      ? { completedNotAtHome: extra.completedNotAtHome }
      : {}),
  }
}

export function parseContactCore(
  data: Record<string, unknown>
): ContactCoreRecordData | null {
  if (!isString(data.id) || !isString(data.name) || !isString(data.createdAt))
    return null
  if (!parseIsoDate(data.createdAt)) return null
  const gender =
    data.gender === 'male' ||
    data.gender === 'female' ||
    data.gender === 'unknown'
      ? data.gender
      : undefined
  const scope =
    data.scope === 'contact' || data.scope === 'followUp'
      ? data.scope
      : undefined
  const completionState =
    data.completionState === 'open' ||
    data.completionState === 'done' ||
    data.completionState === 'canceled'
      ? data.completionState
      : undefined
  const address = parseAddress(data.address)
  const coordinate = parseCoordinate(data.coordinate)
  const customFields = parseStringRecord(data.customFields)
  const customFieldDefs = parseCustomFieldDefs(data.customFieldDefs)

  return {
    id: data.id,
    name: data.name,
    ...(isString(data.phone) ? { phone: data.phone } : {}),
    ...(isString(data.phoneRegionCode)
      ? { phoneRegionCode: data.phoneRegionCode }
      : {}),
    ...(isString(data.email) ? { email: data.email } : {}),
    ...(gender ? { gender } : {}),
    ...(address ? { address } : {}),
    ...(coordinate ? { coordinate } : {}),
    ...(customFields ? { customFields } : {}),
    ...(customFieldDefs ? { customFieldDefs } : {}),
    createdAt: data.createdAt,
    ...(scope ? { scope } : {}),
    ...(isString(data.anchorVisitId)
      ? { anchorVisitId: data.anchorVisitId }
      : {}),
    ...(isString(data.plannedDate) && parseIsoDate(data.plannedDate)
      ? { plannedDate: data.plannedDate }
      : {}),
    ...(isString(data.topic) ? { topic: data.topic } : {}),
    ...(typeof data.isBibleStudy === 'boolean'
      ? { isBibleStudy: data.isBibleStudy }
      : {}),
    ...(completionState ? { completionState } : {}),
    ...(isString(data.completedByName)
      ? { completedByName: data.completedByName }
      : {}),
    ...(isFiniteNumber(data.completedAt)
      ? { completedAt: data.completedAt }
      : {}),
    ...(typeof data.completedNotAtHome === 'boolean'
      ? { completedNotAtHome: data.completedNotAtHome }
      : {}),
  }
}

export function serializeVisitRecord(
  visit: Visit,
  options?: { omitVisitNotes?: boolean }
): VisitRecordData {
  const customFields =
    !options?.omitVisitNotes &&
    visit.customFields &&
    Object.keys(visit.customFields).length > 0
      ? { ...visit.customFields }
      : undefined
  const followUp: SharedFollowUpRecord | undefined = visit.followUp
    ? {
        date: toIsoDate(visit.followUp.date),
        ...(visit.followUp.topic !== undefined
          ? { topic: visit.followUp.topic }
          : {}),
        ...(visit.followUp.dismissed !== undefined
          ? { dismissed: visit.followUp.dismissed }
          : {}),
        ...(visit.followUp.buddies && visit.followUp.buddies.length > 0
          ? { buddies: [...visit.followUp.buddies] }
          : {}),
        ...(visit.followUp.leadMemberId
          ? { leadMemberId: visit.followUp.leadMemberId }
          : {}),
        ...(visit.followUp.leadName
          ? { leadName: visit.followUp.leadName }
          : {}),
        ...(visit.followUp.proposals && visit.followUp.proposals.length > 0
          ? {
              proposals: visit.followUp.proposals.map((p) => ({
                id: p.id,
                fromInboxId: p.fromInboxId,
                ...(p.fromMemberId ? { fromMemberId: p.fromMemberId } : {}),
                fromName: p.fromName,
                proposedDate: toIsoDate(p.proposedDate),
                ...(p.proposedTopic !== undefined
                  ? { proposedTopic: p.proposedTopic }
                  : {}),
                ...(p.note !== undefined ? { note: p.note } : {}),
                createdAt: p.createdAt,
                status: p.status,
              })),
            }
          : {}),
      }
    : undefined

  return {
    id: visit.id,
    contactId: visit.contact.id,
    date: toIsoDate(visit.date),
    isBibleStudy: Boolean(visit.isBibleStudy),
    ...(visit.notAtHome !== undefined ? { notAtHome: visit.notAtHome } : {}),
    ...(!options?.omitVisitNotes && visit.note !== undefined
      ? { note: visit.note }
      : {}),
    ...(!options?.omitVisitNotes && visit.noteDoc
      ? { noteDoc: visit.noteDoc }
      : {}),
    ...(customFields ? { customFields } : {}),
    ...(visit.authorMemberId ? { authorMemberId: visit.authorMemberId } : {}),
    ...(visit.authorInboxId ? { authorInboxId: visit.authorInboxId } : {}),
    ...(visit.authorName ? { authorName: visit.authorName } : {}),
    ...(visit.authorColor ? { authorColor: visit.authorColor } : {}),
    ...(visit.coVisitors && visit.coVisitors.length > 0
      ? { coVisitors: visit.coVisitors.map((c) => ({ ...c })) }
      : {}),
    ...(visit.editedByName ? { editedByName: visit.editedByName } : {}),
    ...(followUp ? { followUp } : {}),
  }
}

export function parseVisitRecord(
  fallbackId: string,
  data: Record<string, unknown>
): VisitRecordData | null {
  const id = isString(data.id) ? data.id : fallbackId
  if (!isString(data.contactId) || !isString(data.date)) return null
  if (!parseIsoDate(data.date)) return null
  const noteDoc =
    data.noteDoc === undefined ? null : parseRichText(data.noteDoc)
  const customFields = parseStringRecord(data.customFields)
  const coVisitors = parseCoVisitors(data.coVisitors)
  const followUp = parseFollowUp(data.followUp)

  return {
    id,
    contactId: data.contactId,
    date: data.date,
    isBibleStudy: data.isBibleStudy === true,
    ...(typeof data.notAtHome === 'boolean'
      ? { notAtHome: data.notAtHome }
      : {}),
    ...(isString(data.note) ? { note: data.note } : {}),
    ...(noteDoc ? { noteDoc } : {}),
    ...(customFields ? { customFields } : {}),
    ...(isString(data.authorMemberId)
      ? { authorMemberId: data.authorMemberId }
      : {}),
    ...(isString(data.authorInboxId)
      ? { authorInboxId: data.authorInboxId }
      : {}),
    ...(isString(data.authorName) ? { authorName: data.authorName } : {}),
    ...(isString(data.authorColor) ? { authorColor: data.authorColor } : {}),
    ...(coVisitors ? { coVisitors } : {}),
    ...(isString(data.editedByName) ? { editedByName: data.editedByName } : {}),
    ...(followUp ? { followUp } : {}),
  }
}

export function buildMemberRecordData(input: {
  spaceId: string
  epoch: number
  spaceKey: Uint8Array
  checkKey: Uint8Array
  name: string
  inboxId: string
  color?: string
  avatar?: string
  joinedAt: number
  formerOwner?: boolean
}): ContactMemberRecordData {
  const name = clip(input.name.trim() || 'Buddy', MEMBER_NAME_MAX)
  const avatar =
    input.avatar && input.avatar.length <= MEMBER_AVATAR_MAX
      ? input.avatar
      : undefined
  const tag = memberTag(input.spaceId, input.inboxId)
  const check = memberCheck(input.checkKey, {
    spaceId: input.spaceId,
    epoch: input.epoch,
    spaceKey: input.spaceKey,
    name,
    avatar,
    tag,
    joinedAt: input.joinedAt,
  })
  return {
    name,
    inboxId: input.inboxId,
    ...(input.color ? { color: input.color } : {}),
    ...(avatar ? { avatar } : {}),
    tag,
    joinedAt: input.joinedAt,
    ...(input.formerOwner ? { formerOwner: true } : {}),
    check,
  }
}

export function parseMemberRecord(
  data: Record<string, unknown>
): ContactMemberRecordData | null {
  if (
    !isString(data.name) ||
    !isString(data.tag) ||
    !isFiniteNumber(data.joinedAt) ||
    !isString(data.check)
  )
    return null
  return {
    name: clip(data.name, MEMBER_NAME_MAX),
    ...(isString(data.inboxId) ? { inboxId: data.inboxId } : {}),
    ...(isString(data.color) ? { color: data.color } : {}),
    ...(isString(data.avatar) &&
    data.avatar.length > 0 &&
    data.avatar.length <= MEMBER_AVATAR_MAX
      ? { avatar: data.avatar }
      : {}),
    tag: data.tag,
    joinedAt: data.joinedAt,
    ...(data.formerOwner === true ? { formerOwner: true } : {}),
    check: data.check,
  }
}

export function parseInviteRecord(
  data: Record<string, unknown>
): ContactInviteRecordData | null {
  if (
    !isString(data.invitedBy) ||
    !isString(data.inboxId) ||
    !isString(data.name) ||
    !isString(data.tag) ||
    !isFiniteNumber(data.createdAt) ||
    !isFiniteNumber(data.expiresAt)
  )
    return null
  return {
    invitedBy: data.invitedBy,
    inboxId: data.inboxId,
    name: clip(data.name, MEMBER_NAME_MAX),
    tag: data.tag,
    createdAt: data.createdAt,
    expiresAt: data.expiresAt,
    ...(data.isTransfer === true ? { isTransfer: true } : {}),
  }
}

export function sealContactRecord(
  spaceKey: Uint8Array,
  address: SpaceRecordAddress,
  payload: ContactRecordPayload,
  nonce: Uint8Array
): string {
  return sealRecord(
    spaceKey,
    address,
    {
      kind: payload.kind,
      data: payload.data as Record<string, unknown> | undefined,
    },
    nonce
  )
}

export function openContactRecord(
  spaceKey: Uint8Array,
  address: SpaceRecordAddress,
  blob: string
): OpenedContactSpaceRecord {
  const plaintext = openRecord(spaceKey, address, blob)

  if (address.recordId === CONTACT_CORE_RECORD_ID) {
    if (address.deleted) return { kind: 'contact', deleted: true }
    const parsed = plaintext.data ? parseContactCore(plaintext.data) : null
    return {
      kind: 'contact',
      deleted: false,
      ...(parsed ? { data: parsed } : {}),
    }
  }

  if (address.recordId === POLICY_RECORD_ID) {
    if (address.deleted) return { kind: 'policy', deleted: true }
    const parsed = plaintext.data ? parsePolicyRecord(plaintext.data) : null
    return {
      kind: 'policy',
      deleted: false,
      ...(parsed ? { data: parsed } : {}),
    }
  }

  if (address.recordId === MODERATION_RECORD_ID) {
    if (address.deleted) return { kind: 'moderation', deleted: true }
    const parsed = plaintext.data ? parseModerationRecord(plaintext.data) : null
    return {
      kind: 'moderation',
      deleted: false,
      ...(parsed ? { data: parsed } : {}),
    }
  }

  const noteIds = parseNoteEntryRecordId(address.recordId)
  if (noteIds) {
    if (address.deleted || plaintext.data?.deleted === true) {
      return {
        kind: 'note',
        authorMemberId: noteIds.authorMemberId,
        noteId: noteIds.noteId,
        deleted: true,
      }
    }
    const parsed = plaintext.data
      ? parseNoteEntryRecord(
          noteIds.authorMemberId,
          noteIds.noteId,
          plaintext.data
        )
      : null
    return {
      kind: 'note',
      authorMemberId: noteIds.authorMemberId,
      noteId: noteIds.noteId,
      deleted: false,
      ...(parsed ? { data: parsed } : {}),
    }
  }

  const visitId = visitIdFromRecordId(address.recordId)
  if (visitId) {
    if (address.deleted || plaintext.data?.deleted === true)
      return { kind: 'visit', visitId, deleted: true }
    const parsed = plaintext.data
      ? parseVisitRecord(visitId, plaintext.data)
      : null
    return {
      kind: 'visit',
      visitId,
      deleted: false,
      ...(parsed ? { data: parsed } : {}),
    }
  }

  if (address.recordId.startsWith('m.')) {
    const memberId = idInRecordId(address.recordId)
    if (!memberId) return { kind: 'unknown', deleted: address.deleted }
    if (address.deleted) return { kind: 'member', memberId, deleted: true }
    const parsed = plaintext.data ? parseMemberRecord(plaintext.data) : null
    return {
      kind: 'member',
      memberId,
      deleted: false,
      ...(parsed ? { data: parsed } : {}),
    }
  }

  if (address.recordId.startsWith('i.')) {
    const inviteId = idInRecordId(address.recordId)
    if (!inviteId) return { kind: 'unknown', deleted: address.deleted }
    if (address.deleted) return { kind: 'invite', inviteId, deleted: true }
    const parsed = plaintext.data ? parseInviteRecord(plaintext.data) : null
    return {
      kind: 'invite',
      inviteId,
      deleted: false,
      ...(parsed ? { data: parsed } : {}),
    }
  }

  const keysEpoch = epochOfKeysRecord(address.recordId)
  if (keysEpoch !== null) {
    if (address.deleted)
      return { kind: 'keys', epoch: keysEpoch, deleted: true }
    const prevKey = plaintext.data ? readKeysData(plaintext.data) : null
    return {
      kind: 'keys',
      epoch: keysEpoch,
      deleted: false,
      ...(prevKey ? { prevKey } : {}),
    }
  }

  return { kind: 'unknown', deleted: address.deleted }
}

export type OpenedVisitEntry = {
  visitId: string
  deleted: boolean
  stamp: number
  data?: VisitRecordData
}

export type OpenedNoteEntry = {
  noteId: string
  authorMemberId: string
  deleted: boolean
  stamp: number
  data?: SharedVisitNoteRecordData
}

export function resolveNoteEntries(
  noteRecords: readonly OpenedNoteEntry[],
  moderation?: ContactModerationRecordData | null,
  buddyColorsByInboxId?: ReadonlyMap<string, string>
): Map<string, VisitNoteEntry[]> {
  const deletedIds = new Set(moderation?.deletedNoteIds ?? [])
  const byVisit = new Map<string, VisitNoteEntry[]>()

  for (const rec of noteRecords) {
    if (rec.deleted || !rec.data || deletedIds.has(rec.noteId)) continue
    const d = rec.data
    const modEdit = moderation?.noteEdits?.[rec.noteId]
    const hydratedColor =
      (d.authorInboxId
        ? buddyColorsByInboxId?.get(d.authorInboxId)
        : undefined) ?? d.authorColor
    const entry: VisitNoteEntry = {
      id: d.id,
      visitId: d.visitId,
      authorMemberId: d.authorMemberId,
      ...(d.authorInboxId ? { authorInboxId: d.authorInboxId } : {}),
      authorName: d.authorName,
      ...(hydratedColor ? { authorColor: hydratedColor } : {}),
      note: modEdit ? modEdit.note : d.note,
      noteDoc: modEdit ? modEdit.noteDoc : d.noteDoc,
      createdAt: d.createdAt,
      updatedAt: modEdit
        ? Math.max(d.updatedAt, modEdit.updatedAt)
        : d.updatedAt,
      ...((modEdit?.editedByName ?? d.editedByName)
        ? { editedByName: modEdit?.editedByName ?? d.editedByName }
        : {}),
    }
    const list = byVisit.get(d.visitId) ?? []
    list.push(entry)
    byVisit.set(d.visitId, list)
  }

  for (const list of byVisit.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }
  return byVisit
}

export type ProjectSharedContactInput = {
  spaceId: string
  myMemberId: string
  ownerId: string
  spaceMembers: readonly SpaceMemberEntry[]
  spaceInvites: readonly SpaceInviteEntry[]
  pendingTransfer?: PendingTransfer
  core: ContactCoreRecordData | null
  coreStamp?: number
  visitRecords: readonly OpenedVisitEntry[]
  noteRecords?: readonly OpenedNoteEntry[]
  policy?: ContactPolicyRecordData | null
  moderation?: ContactModerationRecordData | null
  memberRecords: ReadonlyMap<string, ContactMemberRecordData>
  inviteRecords?: ReadonlyMap<string, ContactInviteRecordData>
  buddyColorsByInboxId?: ReadonlyMap<string, string>
  existingContact?: Contact
  existingVisits?: readonly Visit[]
  localContactId?: string
  now?: number
}

export type ProjectedSharedContact = {
  contact: Contact | null
  contactPatch: Partial<Contact> | null
  visits: Visit[]
  deletedVisitIds: string[]
  noteEntriesByVisitId: Map<string, VisitNoteEntry[]>
  customFieldDefs: SharedCustomFieldDefSnapshot[]
}

const OWNER_FULL_ACCESS: ContactAccessSettings = {
  history: true,
  historyNotes: true,
  logVisits: true,
  followUps: true,
  followUpChanges: 'edit',
  contactChannels: true,
}

export function projectSharedContact(
  input: ProjectSharedContactInput
): ProjectedSharedContact {
  const {
    spaceId,
    myMemberId,
    ownerId,
    spaceMembers,
    spaceInvites,
    pendingTransfer,
    core,
    coreStamp,
    visitRecords,
    noteRecords = [],
    policy,
    moderation,
    memberRecords,
    inviteRecords,
    buddyColorsByInboxId,
    existingContact,
    existingVisits = [],
    now = Date.now(),
  } = input

  const isOwner = ownerId === myMemberId
  const existingMembersById = new Map(
    (existingContact?.shared?.members ?? []).map((m) => [m.memberId, m])
  )
  const existingInvitesById = new Map(
    (existingContact?.shared?.pendingInvites ?? []).map((i) => [i.inviteId, i])
  )

  const members: SharedContactMember[] = spaceMembers.map((entry) => {
    const rec = memberRecords.get(entry.memberId)
    const prev = existingMembersById.get(entry.memberId)
    const inboxId = rec?.inboxId ?? prev?.inboxId
    const resolvedColor =
      (inboxId ? buddyColorsByInboxId?.get(inboxId) : undefined) ??
      rec?.color ??
      prev?.color
    return {
      memberId: entry.memberId,
      ...(inboxId ? { inboxId } : {}),
      name: rec?.name ?? prev?.name ?? 'Buddy',
      ...(resolvedColor ? { color: resolvedColor } : {}),
      ...((rec?.avatar ?? prev?.avatar)
        ? { avatar: rec?.avatar ?? prev?.avatar }
        : {}),
      joinedAt: entry.joinedAt,
      role: entry.memberId === ownerId ? 'owner' : 'guest',
      ...(rec?.formerOwner || prev?.formerOwner ? { formerOwner: true } : {}),
    }
  })

  const pendingInvites: SharedContactInvite[] = spaceInvites
    .filter((inv) => inv.expiresAt > now)
    .map((inv) => {
      const rec = inviteRecords?.get(inv.inviteId)
      const prev = existingInvitesById.get(inv.inviteId)
      const inboxId = rec?.inboxId ?? prev?.inboxId ?? ''
      const resolvedColor = inboxId
        ? buddyColorsByInboxId?.get(inboxId)
        : prev?.color
      return {
        inviteId: inv.inviteId,
        inboxId,
        name: rec?.name ?? prev?.name ?? 'Buddy',
        ...(resolvedColor ? { color: resolvedColor } : {}),
        createdAt: rec?.createdAt ?? prev?.createdAt ?? now,
        expiresAt: inv.expiresAt,
        ...(rec?.isTransfer || prev?.isTransfer ? { isTransfer: true } : {}),
      }
    })

  let projectedTransfer: SharedContactTransfer | undefined
  if (pendingTransfer && pendingTransfer.expiresAt > now) {
    const existingTransfer = existingContact?.shared?.pendingTransfer
    const targetMember = pendingTransfer.targetMemberId
      ? members.find((m) => m.memberId === pendingTransfer.targetMemberId)
      : undefined
    const targetInvite = pendingTransfer.inviteId
      ? pendingInvites.find((i) => i.inviteId === pendingTransfer.inviteId)
      : undefined
    const sameTransfer =
      existingTransfer?.transferId === pendingTransfer.transferId
        ? existingTransfer
        : undefined
    const targetInboxId =
      targetMember?.inboxId ??
      (targetInvite?.inboxId || undefined) ??
      sameTransfer?.targetInboxId
    const targetName =
      targetMember?.name ?? targetInvite?.name ?? sameTransfer?.targetName
    projectedTransfer = {
      transferId: pendingTransfer.transferId,
      fromOwnerId: pendingTransfer.fromOwnerId,
      ...(pendingTransfer.targetMemberId
        ? { targetMemberId: pendingTransfer.targetMemberId }
        : {}),
      ...(targetInboxId ? { targetInboxId } : {}),
      ...(targetName ? { targetName } : {}),
      ...(pendingTransfer.inviteId
        ? { inviteId: pendingTransfer.inviteId }
        : {}),
      createdAt: pendingTransfer.createdAt,
      expiresAt: pendingTransfer.expiresAt,
    }
  }

  const scope: ContactShareScope =
    core?.scope ?? existingContact?.shared?.scope ?? 'contact'
  const accessDefaults =
    policy?.defaults ??
    existingContact?.shared?.accessDefaults ??
    DEFAULT_CONTACT_ACCESS
  const accessOverrides =
    policy?.overrides ?? existingContact?.shared?.accessOverrides
  const myEffectiveAccess: ContactAccessSettings = isOwner
    ? OWNER_FULL_ACCESS
    : scope === 'followUp'
      ? {
          history: false,
          historyNotes: false,
          logVisits: true,
          followUps: true,
          followUpChanges: 'suggest',
          contactChannels: accessDefaults.contactChannels,
        }
      : resolveScopedSettings(accessDefaults, accessOverrides?.[myMemberId])
          .settings

  const completionState =
    core?.completionState ?? existingContact?.shared?.completionState
  const completedByName =
    core?.completedByName ?? existingContact?.shared?.completedByName
  const completedAt = core?.completedAt ?? existingContact?.shared?.completedAt
  const completedNotAtHome =
    core?.completedNotAtHome ?? existingContact?.shared?.completedNotAtHome

  const sharedMeta: SharedContactMeta = {
    spaceId,
    ownerMemberId: ownerId,
    myMemberId,
    role: isOwner ? 'owner' : 'guest',
    scope,
    ...((core?.anchorVisitId ?? existingContact?.shared?.anchorVisitId)
      ? {
          anchorVisitId:
            core?.anchorVisitId ?? existingContact?.shared?.anchorVisitId,
        }
      : {}),
    ...(existingContact?.shared?.childFollowUpSpaceId
      ? { childFollowUpSpaceId: existingContact.shared.childFollowUpSpaceId }
      : {}),
    ...(completionState ? { completionState } : {}),
    ...(completedByName ? { completedByName } : {}),
    ...(completedAt !== undefined ? { completedAt } : {}),
    ...(completedNotAtHome !== undefined ? { completedNotAtHome } : {}),
    ...(existingContact?.shared?.guestDismissedAt !== undefined
      ? { guestDismissedAt: existingContact.shared.guestDismissedAt }
      : {}),
    accessDefaults,
    ...(accessOverrides ? { accessOverrides } : {}),
    myEffectiveAccess,
    members,
    pendingInvites,
    ...(projectedTransfer ? { pendingTransfer: projectedTransfer } : {}),
    ...(existingContact?.shared?.needsTransferDisposition
      ? { needsTransferDisposition: true }
      : {}),
    ...(existingContact?.shared?.newOwnerName
      ? { newOwnerName: existingContact.shared.newOwnerName }
      : {}),
    ...(existingContact?.shared?.alertsEnabled !== undefined
      ? { alertsEnabled: existingContact.shared.alertsEnabled }
      : {}),
    ...(existingContact?.shared?.alertOnVisits !== undefined
      ? { alertOnVisits: existingContact.shared.alertOnVisits }
      : {}),
    ...(existingContact?.shared?.alertOnFollowUps !== undefined
      ? { alertOnFollowUps: existingContact.shared.alertOnFollowUps }
      : {}),
    lastSyncedAt: now,
  }

  const contactId =
    input.localContactId ?? existingContact?.id ?? core?.id ?? null

  let contact: Contact | null = null
  let contactPatch: Partial<Contact> | null = null

  if (core && contactId) {
    const allowChannels = isOwner || myEffectiveAccess.contactChannels
    const phone = allowChannels ? core.phone : undefined
    const phoneRegionCode = allowChannels ? core.phoneRegionCode : undefined
    const email = allowChannels ? core.email : undefined

    contactPatch = {
      id: contactId,
      name: core.name,
      phone,
      phoneRegionCode,
      email,
      gender: core.gender,
      address: core.address,
      coordinate: core.coordinate,
      customFields: core.customFields,
      shared: sharedMeta,
      ...(coreStamp ? { updatedAt: coreStamp } : {}),
    }

    contact = {
      ...(existingContact
        ? {
            userDraggedCoordinate: existingContact.userDraggedCoordinate,
            consentGivenAt: existingContact.consentGivenAt,
            detailsRetainUntil: existingContact.detailsRetainUntil,
            dismissedUntil: existingContact.dismissedUntil,
            dismissedNotificationId: existingContact.dismissedNotificationId,
            isFavorite: existingContact.isFavorite,
            avatar: existingContact.avatar,
            avatarBackground: existingContact.avatarBackground,
            heroBackground: existingContact.heroBackground,
            avatarMeta: existingContact.avatarMeta,
          }
        : {}),
      id: contactId,
      name: core.name,
      ...(phone !== undefined ? { phone } : {}),
      ...(phoneRegionCode !== undefined ? { phoneRegionCode } : {}),
      ...(email !== undefined ? { email } : {}),
      ...(core.gender !== undefined ? { gender: core.gender } : {}),
      ...(core.address !== undefined ? { address: core.address } : {}),
      ...(core.coordinate !== undefined ? { coordinate: core.coordinate } : {}),
      ...(core.customFields !== undefined
        ? { customFields: core.customFields }
        : {}),
      createdAt:
        existingContact?.createdAt ??
        parseIsoDate(core.createdAt) ??
        new Date(now),
      updatedAt: coreStamp ?? existingContact?.updatedAt ?? now,
      shared: sharedMeta,
    }
  } else if (existingContact) {
    contactPatch = {
      id: existingContact.id,
      shared: sharedMeta,
    }
    contact = {
      ...existingContact,
      shared: sharedMeta,
    }
  }

  const noteEntriesByVisitId = resolveNoteEntries(
    noteRecords,
    moderation,
    buddyColorsByInboxId
  )
  const moderatedDeletedVisitIds = new Set(moderation?.deletedVisitIds ?? [])
  const myJoinedAt =
    members.find((m) => m.memberId === myMemberId)?.joinedAt ?? 0

  const existingVisitsById = new Map(existingVisits.map((v) => [v.id, v]))
  const visits: Visit[] = []
  const deletedVisitIds: string[] = [...moderatedDeletedVisitIds]

  for (const entry of visitRecords) {
    if (entry.deleted || moderatedDeletedVisitIds.has(entry.visitId)) {
      if (!deletedVisitIds.includes(entry.visitId)) {
        deletedVisitIds.push(entry.visitId)
      }
      continue
    }
    if (!entry.data) continue
    const data = entry.data
    const local = existingVisitsById.get(data.id)
    const visitDate = parseIsoDate(data.date) ?? local?.date ?? new Date(now)
    const ownCredit =
      data.authorMemberId === myMemberId ||
      (data.coVisitors?.some((c) => c.memberId === myMemberId) ?? false)
    const hasOpenFollowUp = Boolean(data.followUp && !data.followUp.dismissed)
    const anchorId = sharedMeta.anchorVisitId

    if (!isOwner && scope === 'followUp') {
      const allowedInFollowUpScope = anchorId
        ? data.id === anchorId || ownCredit
        : hasOpenFollowUp || ownCredit
      if (!allowedInFollowUpScope) {
        if (!deletedVisitIds.includes(data.id)) deletedVisitIds.push(data.id)
        continue
      }
    }

    const isHistoricalVisit =
      !isOwner &&
      !ownCredit &&
      !hasOpenFollowUp &&
      data.id !== anchorId &&
      (myJoinedAt <= 0 ||
        visitDate.getTime() < myJoinedAt ||
        entry.stamp < myJoinedAt)

    if (!isOwner && !myEffectiveAccess.history && isHistoricalVisit) {
      if (!deletedVisitIds.includes(data.id)) deletedVisitIds.push(data.id)
      continue
    }

    const hideHistoricalNote =
      !isOwner &&
      (scope === 'followUp' ||
        (!myEffectiveAccess.historyNotes && isHistoricalVisit))
    const targetContactId = contactId ?? data.contactId

    let followUp: Visit['followUp']
    if (data.followUp && (isOwner || myEffectiveAccess.followUps)) {
      const followUpDate = parseIsoDate(data.followUp.date)
      if (followUpDate) {
        const proposals: FollowUpProposal[] | undefined =
          data.followUp.proposals?.map((p) => ({
            id: p.id,
            fromInboxId: p.fromInboxId,
            ...(p.fromMemberId ? { fromMemberId: p.fromMemberId } : {}),
            fromName: p.fromName,
            proposedDate: parseIsoDate(p.proposedDate) ?? new Date(p.createdAt),
            ...(p.proposedTopic !== undefined
              ? { proposedTopic: p.proposedTopic }
              : {}),
            ...(p.note !== undefined ? { note: p.note } : {}),
            createdAt: p.createdAt,
            status: p.status,
          }))

        followUp = {
          date: followUpDate,
          notifyMe: local?.followUp?.notifyMe ?? false,
          ...(data.followUp.topic !== undefined
            ? { topic: data.followUp.topic }
            : {}),
          ...(local?.followUp?.notifications
            ? { notifications: local.followUp.notifications }
            : {}),
          ...(local?.followUp?.reminderOffsetMinutes !== undefined
            ? { reminderOffsetMinutes: local.followUp.reminderOffsetMinutes }
            : {}),
          ...(data.followUp.dismissed !== undefined
            ? { dismissed: data.followUp.dismissed }
            : {}),
          ...(data.followUp.buddies ? { buddies: data.followUp.buddies } : {}),
          ...(local?.followUp?.autoReschedule !== undefined
            ? { autoReschedule: local.followUp.autoReschedule }
            : {}),
          ...(local?.followUp?.autoRescheduledFrom !== undefined
            ? { autoRescheduledFrom: local.followUp.autoRescheduledFrom }
            : {}),
          ...(local?.followUp?.autoRescheduledAt !== undefined
            ? { autoRescheduledAt: local.followUp.autoRescheduledAt }
            : {}),
          ...(local?.followUp?.autoRescheduleCount !== undefined
            ? { autoRescheduleCount: local.followUp.autoRescheduleCount }
            : {}),
          ...(local?.followUp?.autoRescheduleSkippedAt !== undefined
            ? {
                autoRescheduleSkippedAt: local.followUp.autoRescheduleSkippedAt,
              }
            : {}),
          ...(data.followUp.leadMemberId
            ? { leadMemberId: data.followUp.leadMemberId }
            : {}),
          ...(data.followUp.leadName
            ? { leadName: data.followUp.leadName }
            : {}),
          ...(proposals && proposals.length > 0 ? { proposals } : {}),
        }
      }
    }

    const hydratedAuthorColor =
      (data.authorInboxId
        ? buddyColorsByInboxId?.get(data.authorInboxId)
        : undefined) ?? data.authorColor
    const hydratedCoVisitors = data.coVisitors?.map((c) => ({
      ...c,
      ...(c.inboxId && buddyColorsByInboxId?.get(c.inboxId)
        ? { color: buddyColorsByInboxId.get(c.inboxId) }
        : {}),
    }))

    const noteEntries =
      !isOwner && !myEffectiveAccess.historyNotes && isHistoricalVisit
        ? undefined
        : noteEntriesByVisitId.get(data.id)

    visits.push({
      id: data.id,
      updatedAt: entry.stamp,
      contact: { id: targetContactId },
      date: visitDate,
      ...(local?.receivedAt !== undefined
        ? { receivedAt: local.receivedAt }
        : {}),
      ...(hideHistoricalNote
        ? { note: '' }
        : data.note !== undefined
          ? { note: data.note }
          : {}),
      ...(!hideHistoricalNote && data.noteDoc ? { noteDoc: data.noteDoc } : {}),
      ...(followUp ? { followUp } : {}),
      isBibleStudy: data.isBibleStudy,
      ...(data.notAtHome !== undefined ? { notAtHome: data.notAtHome } : {}),
      ...(data.customFields ? { customFields: data.customFields } : {}),
      ...(data.authorMemberId ? { authorMemberId: data.authorMemberId } : {}),
      ...(data.authorInboxId ? { authorInboxId: data.authorInboxId } : {}),
      ...(data.authorName ? { authorName: data.authorName } : {}),
      ...(hydratedAuthorColor ? { authorColor: hydratedAuthorColor } : {}),
      ...(hydratedCoVisitors ? { coVisitors: hydratedCoVisitors } : {}),
      ...(noteEntries && noteEntries.length > 0 ? { noteEntries } : {}),
      ...(data.editedByName ? { editedByName: data.editedByName } : {}),
      ownCredit,
    })
  }

  if (
    scope === 'followUp' &&
    visits.length === 0 &&
    core?.anchorVisitId &&
    core.plannedDate
  ) {
    const plannedDate = parseIsoDate(core.plannedDate)
    if (plannedDate && contactId) {
      const anchorEntries = noteEntriesByVisitId.get(core.anchorVisitId)
      visits.push({
        id: core.anchorVisitId,
        updatedAt: coreStamp ?? now,
        contact: { id: contactId },
        date: new Date(Math.min(now, plannedDate.getTime())),
        isBibleStudy: Boolean(core.isBibleStudy),
        followUp: {
          date: plannedDate,
          notifyMe: false,
          ...(core.topic ? { topic: core.topic } : {}),
          ...(completionState === 'done' || completionState === 'canceled'
            ? { dismissed: true }
            : {}),
        },
        ...(anchorEntries && anchorEntries.length > 0
          ? { noteEntries: anchorEntries }
          : {}),
        ownCredit: false,
      })
    }
  }

  return {
    contact,
    contactPatch,
    visits,
    deletedVisitIds,
    noteEntriesByVisitId,
    customFieldDefs: core?.customFieldDefs ?? [],
  }
}
