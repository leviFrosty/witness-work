import moment from 'moment'
import { useRef } from 'react'
import { type ScrollView, View } from 'react-native'
import { BulletListIcon } from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import PointerTooltip from '@/components/ui/PointerTooltip'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import useLocalDay from '@/hooks/useLocalDay'
import DayDateStrip from './DayDateStrip'
import { localDayKey } from '@/lib/normalizeDate'
import i18n from '@/lib/locales'
import useServiceReport from '@/stores/serviceReport'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { calendarEntries } from '../lib/calendarEntries'
import { minutesOfDay } from '../lib/planTime'
import type { ScheduleDayIndex } from '../lib/scheduleDayIndex'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import DayTimeline, { timelineOffset } from './DayTimeline'

export default function ScheduleDayView({
  date,
  index,
  onSelectDate,
  onDetails,
  bottomInset,
}: {
  date: Date
  index: ScheduleDayIndex
  onSelectDate: (date: Date) => void
  onDetails?: () => void
  bottomInset: number
}) {
  const { colors } = useTheme()
  const scroll = useRef<ScrollView>(null)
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
  const showToday = () => {
    if (current === undefined) onSelectDate(new Date())
    else
      scroll.current?.scrollTo({ y: timelineOffset(current), animated: true })
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <DayDateStrip
        key={day}
        date={date}
        today={today}
        onSelect={onSelectDate}
        onToday={showToday}
      >
        {onDetails && (
          <PointerTooltip label={i18n.t('schedule_dayDetails')}>
            <IconButton
              icon={BulletListIcon}
              accessibilityLabel={i18n.t('schedule_dayDetails')}
              testID='calendar-day-details'
              onPress={onDetails}
              size={20}
              color={colors.accent}
              style={{
                padding: (MIN_TOUCH_TARGET - 20) / 2,
                borderRadius: 999,
                backgroundColor: colors.accentTranslucent,
              }}
            />
          </PointerTooltip>
        )}
      </DayDateStrip>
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
