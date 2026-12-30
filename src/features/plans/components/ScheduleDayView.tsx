import moment from 'moment'
import type { RefObject } from 'react'
import { type ScrollView, View } from 'react-native'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import useLocalDay from '@/hooks/useLocalDay'
import { localDayKey } from '@/lib/normalizeDate'
import useServiceReport from '@/stores/serviceReport'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { calendarEntries } from '../lib/calendarEntries'
import { minutesOfDay } from '../lib/planTime'
import type { ScheduleDayIndex } from '../lib/scheduleDayIndex'
import DayTimeline from './DayTimeline'

export default function ScheduleDayView({
  date,
  index,
  onSelectDate,
  scroll,
  bottomInset,
}: {
  date: Date
  index: ScheduleDayIndex
  onSelectDate: (date: Date) => void
  scroll: RefObject<ScrollView | null>
  bottomInset: number
}) {
  const { colors } = useTheme()
  const day = localDayKey(date)
  const today = useLocalDay()
  const { now } = useNow()
  const recurringPlans = useServiceReport((s) => s.recurringPlans)
  const contacts = useContacts((s) => s.contacts)
  const visits = useConversations((s) => s.conversations)
  const enabled = useBuddiesEnabled()
  const incoming = useBuddies((s) => s.incomingShares)
  const buddies = useBuddies((s) => s.buddies)
  const shares = enabled
    ? Object.values(incoming).filter((share) =>
        buddies.some((b) => b.status === 'active' && b.inboxId === share.from)
      )
    : []
  const entries = calendarEntries(date, {
    index,
    recurringPlans,
    contacts,
    visits,
    shares,
    now,
  })
  const current = day === today ? minutesOfDay(new Date(now)) : undefined
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <DayTimeline
        day={day}
        onStep={(days) => onSelectDate(moment(date).add(days, 'day').toDate())}
        entries={entries}
        scroll={scroll}
        current={current}
        bottomInset={bottomInset}
      />
    </View>
  )
}
