import type { RecurringPlan } from '@/types/timeEntry'
export function invitedOn(
  plan: Pick<RecurringPlan, 'seriesBuddies' | 'buddyDates'>,
  day: string
): string[] {
  return plan.buddyDates?.[day] ?? plan.seriesBuddies ?? []
}

export type Attendance = 'going' | 'declined' | 'invited' | 'unsent'

export function attendanceStatus(
  reply: { status: 'going' | 'declined' } | undefined,
  unsent: { reason: string } | undefined
): Attendance {
  return unsent ? 'unsent' : (reply?.status ?? 'invited')
}

export function formerInvitees(
  failures: Record<string, { reason: string; name: string }> | undefined,
  buddies: readonly { inboxId: string }[]
) {
  return Object.entries(failures ?? {}).flatMap(([inboxId, failure]) =>
    failure.reason === 'gone' &&
    !buddies.some((buddy) => buddy.inboxId === inboxId)
      ? [{ inboxId, formerName: failure.name, status: 'unsent' as const }]
      : []
  )
}
