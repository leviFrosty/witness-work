import moment from 'moment'
import { formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import { isTogether, type TogetherItem } from '@/features/buddies/lib/together'

export function buddyShortcutSummary(
  requests: number,
  needsAnswer: number,
  together: TogetherItem[]
) {
  if (requests) return i18n.t('buddies_requestsWaiting')
  if (needsAnswer) return i18n.t('buddies_needsAnswer')
  const next = together.find(isTogether)
  if (next)
    return i18n.t('buddies_nextTogether', {
      date: formatWeekdayMonthDayCompact(moment(next.details.d, 'YYYY-MM-DD')),
    })
  for (const item of together) {
    if (item.direction !== 'outgoing') continue
    if (item.attendees.some((person) => person.status === 'unsent'))
      return i18n.t('buddies_invitationNotSent')
    if (item.attendees.some((person) => person.status === 'invited'))
      return i18n.t('buddies_awaitingReply')
  }
  return undefined
}
