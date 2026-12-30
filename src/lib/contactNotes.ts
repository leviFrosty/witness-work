import { contentHash } from '@/lib/contentHash'
import type { FollowUpChildSpaceMeta } from '@/stores/sharedContactsStore'
import type { Contact } from '@/types/contact'
import type { RichText } from '@/types/richText'
import type { ContactNoteItem, PrivateContactNote, Visit } from '@/types/visit'

function ensureNoteDocHash(note: string, noteDoc: RichText): RichText {
  if (noteDoc.textHash !== undefined) return noteDoc
  return { ...noteDoc, textHash: contentHash(note) }
}

export function formatNoteAccessWho(
  names: string[],
  formatPlus: (first: string, count: number) => string = (first, count) =>
    `${first} +${count}`
): string {
  const firstNames = names.map((n) => n.trim().split(/\s+/)[0]).filter(Boolean)
  if (firstNames.length === 0) return ''
  if (firstNames.length === 1) return firstNames[0]
  return formatPlus(firstNames[0], firstNames.length - 1)
}

export function buildContactNoteItems({
  contact,
  visits,
  privateNotes,
  followUpChildSpaces,
  myInboxId,
  myName,
  fallbackYouLabel = 'You',
  visitId,
}: {
  contact: Contact
  visits: Visit[]
  privateNotes: PrivateContactNote[]
  followUpChildSpaces: Record<string, FollowUpChildSpaceMeta>
  myInboxId: string | null
  myName: string
  fallbackYouLabel?: string
  visitId?: string
}): {
  notes: ContactNoteItem[]
  totalCount: number
  sharedCount: number
  privateCount: number
  hasSharedSpace: boolean
  canAddShared: boolean
  sharedAccessNames: string[]
  targetVisitId?: string
} {
  const isOwner = !contact.shared || contact.shared.role === 'owner'
  const myMemberId = contact.shared?.myMemberId

  const sortedVisits = [...visits].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  )

  const matchingChildren = Object.values(followUpChildSpaces).filter(
    (meta) =>
      meta.contactId === contact.id &&
      meta.completionState !== 'canceled' &&
      (!visitId || meta.visitId === visitId)
  )

  const activeChild =
    matchingChildren.find((m) => m.completionState !== 'done') ??
    matchingChildren[0]

  const openFollowUpVisit = sortedVisits.find(
    (v) => v.followUp && !v.followUp.dismissed
  )

  const targetVisitId =
    visitId ??
    contact.shared?.anchorVisitId ??
    activeChild?.visitId ??
    openFollowUpVisit?.id ??
    sortedVisits[0]?.id

  const hasSharedSpace = Boolean(contact.shared) || matchingChildren.length > 0
  const canAddShared =
    hasSharedSpace &&
    Boolean(targetVisitId) &&
    (isOwner || contact.shared?.myEffectiveAccess?.logVisits !== false)

  const accessNamesForVisit = (vId?: string): string[] => {
    const seen = new Set<string>()
    const out: string[] = []
    const pushName = (key: string, name?: string) => {
      const trimmed = name?.trim()
      if (!trimmed || seen.has(key)) return
      seen.add(key)
      out.push(trimmed)
    }

    if (contact.shared) {
      for (const member of contact.shared.members) {
        if (member.memberId === myMemberId) continue
        if (myInboxId && member.inboxId === myInboxId) continue
        pushName(member.inboxId ?? member.memberId, member.name)
      }
      for (const inv of contact.shared.pendingInvites) {
        if (myInboxId && inv.inboxId === myInboxId) continue
        pushName(inv.inboxId, inv.name)
      }
    }

    for (const child of Object.values(followUpChildSpaces)) {
      if (child.contactId !== contact.id) continue
      if (child.completionState === 'canceled') continue
      if (vId && child.visitId !== vId) continue
      for (const member of child.members ?? []) {
        if (isOwner && member.role === 'owner') continue
        if (myInboxId && member.inboxId === myInboxId) continue
        pushName(member.inboxId ?? member.memberId, member.name)
      }
      for (const inv of child.pendingInvites ?? []) {
        if (myInboxId && inv.inboxId === myInboxId) continue
        pushName(inv.inboxId, inv.name)
      }
    }

    return out
  }

  const sharedAccessNames = accessNamesForVisit(visitId ?? targetVisitId)

  const canSeeHistoryNotes =
    isOwner ||
    contact.shared?.scope === 'followUp' ||
    contact.shared?.myEffectiveAccess?.historyNotes !== false

  const scopedVisits = visitId
    ? sortedVisits.filter((v) => v.id === visitId)
    : canSeeHistoryNotes
      ? sortedVisits
      : sortedVisits.filter(
          (v) =>
            v.id === contact.shared?.anchorVisitId ||
            (v.followUp && !v.followUp.dismissed)
        )

  const items: ContactNoteItem[] = []
  let sharedCount = 0
  let privateCount = 0

  const youLabel = myName.trim() || fallbackYouLabel

  for (const priv of privateNotes) {
    if (visitId && priv.visitId && priv.visitId !== visitId) continue
    privateCount += 1
    items.push({
      id: priv.id,
      contactId: contact.id,
      visitId: priv.visitId,
      visibility: 'private',
      authorName: youLabel,
      isMine: true,
      canModerate: true,
      canShare:
        canAddShared &&
        Boolean(
          contact.shared ||
            !priv.visitId ||
            matchingChildren.some((child) => child.visitId === priv.visitId)
        ),
      note: priv.note,
      noteDoc: ensureNoteDocHash(priv.note, priv.noteDoc),
      createdAt: priv.createdAt,
      updatedAt: priv.updatedAt,
      accessNames: [],
    })
  }

  const seenShared = new Set<string>()
  for (const visit of scopedVisits) {
    const visitAccess = accessNamesForVisit(visit.id)
    for (const entry of visit.noteEntries ?? []) {
      if (seenShared.has(entry.id)) continue
      seenShared.add(entry.id)
      const isMine =
        Boolean(myMemberId && entry.authorMemberId === myMemberId) ||
        Boolean(myInboxId && entry.authorInboxId === myInboxId)
      sharedCount += 1
      items.push({
        id: entry.id,
        contactId: contact.id,
        visitId: visit.id,
        visibility: 'shared',
        authorMemberId: entry.authorMemberId,
        authorInboxId: entry.authorInboxId,
        authorName: entry.authorName,
        authorColor: entry.authorColor,
        isMine,
        canModerate: isMine || isOwner,
        note: entry.note,
        noteDoc: ensureNoteDocHash(entry.note, entry.noteDoc),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        editedByName: entry.editedByName,
        accessNames: visitAccess,
      })
    }
  }

  items.sort((a, b) => b.createdAt - a.createdAt || b.updatedAt - a.updatedAt)

  return {
    notes: items,
    totalCount: items.length,
    sharedCount,
    privateCount,
    hasSharedSpace,
    canAddShared,
    sharedAccessNames,
    targetVisitId,
  }
}
