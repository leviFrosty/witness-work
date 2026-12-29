import i18n, { type TranslationKey } from '@/lib/locales'
import type { Attendance } from '@/lib/buddyAttendance'

const labels = {
  going: 'buddies_replyGoing',
  invited: 'buddies_awaitingReply',
  declined: 'buddies_replyDeclined',
  unsent: 'buddies_notSent',
} as const

export const attendanceLabel = (status: Attendance) => i18n.t(labels[status])

export const yourAttendanceLabel = (
  answer: 'going' | 'declined' | undefined
) => (answer ? attendanceLabel(answer) : i18n.t('buddies_replyInvited'))

const counts = {
  going: 'planDetails_goingCount',
  invited: 'buddies_awaitingCount',
  declined: 'buddies_declinedCount',
  unsent: 'buddies_unsentCount',
} as const

export function attendanceSummary(people: readonly { status: Attendance }[]) {
  return (Object.keys(counts) as Attendance[])
    .flatMap((status) => {
      const count = people.filter((person) => person.status === status).length
      return count ? [i18n.t(counts[status] as TranslationKey, { count })] : []
    })
    .join(' · ')
}

type NamedAttendee = { name: string; status: Attendance }

export const attendanceText = (people: readonly NamedAttendee[]) =>
  people.length === 1
    ? [people[0].name, attendanceLabel(people[0].status)].join(' · ')
    : attendanceSummary(people)

export const attendanceDescription = (people: readonly NamedAttendee[]) =>
  people
    .map(({ name, status }) => [name, attendanceLabel(status)].join(', '))
    .join('; ')
