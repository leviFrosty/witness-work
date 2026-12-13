import i18n from '@/lib/locales'
import type { ProfileAvatar } from '@/types/avatar'
import type { Contact, SharedContactMeta } from '@/types/contact'
import type { Visit } from '@/types/visit'

export function formatSharedNames(names: string[]): string {
  const clean = names.map((n) => n.trim()).filter(Boolean)
  if (clean.length === 0) return ''
  if (clean.length === 1) return clean[0]
  if (clean.length === 2) return `${clean[0]} & ${clean[1]}`
  return `${clean.slice(0, -1).join(', ')} & ${clean[clean.length - 1]}`
}

export function resolvePersonAvatar(
  avatar?: string,
  emoji?: string
): ProfileAvatar {
  if (emoji && emoji.trim().length > 0) {
    return { type: 'emoji', value: emoji.trim() }
  }
  if (avatar && avatar.trim().length > 0) {
    const trimmed = avatar.trim()
    if (
      /^(https?:|data:|file:|blob:|webphoto:|\/)/i.test(trimmed) ||
      trimmed.includes('.')
    ) {
      return { type: 'image', value: trimmed }
    }
    return { type: 'emoji', value: trimmed }
  }
  return { type: 'none', value: '' }
}

export function sharedHeroPillLabel(shared: SharedContactMeta): string {
  if (shared.scope === 'followUp') {
    const owner =
      shared.members.find((m) => m.role === 'owner') ??
      shared.members.find((m) => m.memberId !== shared.myMemberId)
    const ownerName = owner?.name ?? shared.completedByName ?? ''
    return ownerName
      ? i18n.t('sharedContacts.sharedFollowUpWithPill', { name: ownerName })
      : i18n.t('sharedContacts.sharedFollowUpBadge')
  }
  if (shared.role === 'guest') {
    const owner =
      shared.members.find((m) => m.role === 'owner') ??
      shared.members.find((m) => m.memberId !== shared.myMemberId)
    return (
      owner?.name ?? shared.newOwnerName ?? i18n.t('sharedContacts.sharedBadge')
    )
  }
  const otherNames = shared.members
    .filter((m) => m.memberId !== shared.myMemberId)
    .map((m) => m.name)
  const names =
    otherNames.length > 0
      ? otherNames
      : shared.pendingInvites.map((inv) => inv.name)
  if (names.length === 0) return i18n.t('sharedContacts.sharedBadge')
  if (names.length <= 2) {
    return formatSharedNames(names)
  }
  return i18n.t('sharedContacts.sharedPillCount', { count: names.length })
}

export type AttributionPerson = {
  key: string
  name: string
  displayName: string
  isMe: boolean
  color?: string
}

export function getVisitAttribution(
  visit: Visit,
  myMemberId?: string
): { people: AttributionPerson[]; label: string; onlyMe: boolean } | null {
  const people: AttributionPerson[] = []
  const you = i18n.t('sharedContacts.visitedByYou')

  if (visit.authorName) {
    const isMe = Boolean(myMemberId && visit.authorMemberId === myMemberId)
    people.push({
      key: visit.authorMemberId ?? `author-${visit.authorName}`,
      name: visit.authorName,
      displayName: isMe ? you : visit.authorName,
      isMe,
      color: visit.authorColor,
    })
  }

  for (const co of visit.coVisitors ?? []) {
    if (people.some((p) => p.key === co.memberId)) continue
    const isMe = Boolean(myMemberId && co.memberId === myMemberId)
    people.push({
      key: co.memberId,
      name: co.name,
      displayName: isMe ? you : co.name,
      isMe,
      color: co.color,
    })
  }

  if (people.length === 0) return null

  const onlyMe = people.length === 1 && people[0].isMe && !visit.editedByName
  const names = formatSharedNames(people.map((p) => p.displayName))
  const label = visit.notAtHome
    ? i18n.t('sharedContacts.triedBy', { names })
    : i18n.t('sharedContacts.visitedBy', { names })

  return { people, label, onlyMe }
}

export function sharedContactOwnerName(contact: Contact): string {
  const shared = contact.shared
  if (!shared) return ''
  const owner = shared.members.find((m) => m.role === 'owner')
  return owner?.name ?? shared.newOwnerName ?? ''
}
