import type { SharedContactsContextValue } from '@/contexts/sharedContacts'
import type { Attendance } from '@/lib/buddyAttendance'
import type { FollowUpChildSpaceMeta } from '@/stores/sharedContactsStore'
import type { SharedContactMeta } from '@/types/contact'
import type { Visit } from '@/types/visit'

export type FollowUpPerson = {
  id: string
  name: string
  color?: string
  avatar?: string
  status: Attendance
}

export function followUpPeople(
  visit: Pick<Visit, 'id' | 'followUp'>,
  shared: Pick<SharedContactMeta, 'members'> | undefined,
  spaces: Record<string, FollowUpChildSpaceMeta>,
  {
    buddies,
    followUpAttendance,
  }: Pick<SharedContactsContextValue, 'buddies' | 'followUpAttendance'>
): FollowUpPerson[] {
  const people = new Map<string, FollowUpPerson>()
  const space = Object.values(spaces).find(
    (s) => s.visitId === visit.id && s.completionState !== 'canceled'
  )
  const add = (
    id: string,
    status: Attendance,
    fallback?: { name: string; color?: string; avatar?: string }
  ) => {
    const buddy = buddies.find((b) => b.inboxId === id)
    const name = (buddy?.name ?? fallback?.name)?.trim()
    if (name)
      people.set(id, {
        id,
        name,
        status,
        color: buddy?.color ?? fallback?.color,
        avatar: buddy?.avatar ?? fallback?.avatar,
      })
  }

  const { statusFor, former } = followUpAttendance(visit.id)
  for (const id of visit.followUp?.buddies ?? []) {
    add(
      id,
      statusFor(id),
      shared?.members.find((m) => m.inboxId === id)
    )
  }
  for (const { inboxId, formerName } of former)
    add(inboxId, 'unsent', { name: formerName })
  for (const member of space?.members ?? []) {
    if (member.role === 'owner') continue
    const id = member.inboxId ?? member.memberId
    const existing = people.get(id)
    if (!existing || existing.status === 'invited') add(id, 'going', member)
  }
  for (const invitation of space?.pendingInvites ?? []) {
    if (!people.has(invitation.inboxId))
      add(invitation.inboxId, 'invited', invitation)
  }
  return [...people.values()]
}
