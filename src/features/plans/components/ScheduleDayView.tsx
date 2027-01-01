import { useNavigation } from '@react-navigation/native'
import moment from 'moment'
import type { RefObject } from 'react'
import { type ScrollView, View } from 'react-native'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import useLocalDay from '@/hooks/useLocalDay'
import { analytics } from '@/lib/analytics'
import Haptics from '@/lib/haptics'
import { localDayKey } from '@/lib/normalizeDate'
import type { RootStackNavigation } from '@/types/rootStack'
import useServiceReport from '@/stores/serviceReport'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { calendarEntries } from '../lib/calendarEntries'
import { timelinePlanDraft } from '../lib/planDayDates'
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
  const navigation = useNavigation<RootStackNavigation>()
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
        onCreatePlan={(minute) => {
          Haptics.light()
          analytics.capture('schedule_day_plan_started')
          navigation.navigate('PlanDay', timelinePlanDraft(date, minute))
        }}
        onStep={(days) => onSelectDate(moment(date).add(days, 'day').toDate())}
        entries={entries}
        scroll={scroll}
        current={current}
        bottomInset={bottomInset}
      />
    </View>
  )
}
