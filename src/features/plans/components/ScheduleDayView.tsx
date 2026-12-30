import moment from 'moment'
import { useRef } from 'react'
import { type ScrollView, View } from 'react-native'
import {
  BulletListIcon,
  ChevronBackwardIcon,
  ChevronForwardIcon,
} from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import Text from '@/components/ui/MyText'
import PointerTooltip from '@/components/ui/PointerTooltip'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import useLocalDay from '@/hooks/useLocalDay'
import { formatWeekdayMonthDayCompact, formatDate } from '@/lib/dates'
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
import Button from '@/components/ui/Button'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useReadableAccent from '@/hooks/useReadableAccent'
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
  const { colors, fonts, fontSize } = useTheme()
  const accent = useReadableAccent()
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
  const step = (days: number) =>
    onSelectDate(moment(date).add(days, 'day').toDate())
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 12,
          paddingVertical: 6,
          gap: 4,
        }}
      >
        <IconButton
          icon={ChevronBackwardIcon}
          accessibilityLabel={i18n.t('routeBuilder_previousDay')}
          onPress={() => step(-1)}
          size={22}
          style={{ padding: (MIN_TOUCH_TARGET - 22) / 2, borderRadius: 999 }}
        />
        <Text
          accessibilityRole='header'
          numberOfLines={1}
          adjustsFontSizeToFit
          style={{
            flex: 1,
            textAlign: 'center',
            fontFamily: fonts.bold,
            fontSize: fontSize('lg'),
          }}
        >
          {moment(date).isSame(now, 'year')
            ? formatWeekdayMonthDayCompact(moment(date))
            : formatDate(date, { style: 'medium' })}
        </Text>
        <IconButton
          icon={ChevronForwardIcon}
          accessibilityLabel={i18n.t('routeBuilder_nextDay')}
          onPress={() => step(1)}
          size={22}
          style={{ padding: (MIN_TOUCH_TARGET - 22) / 2, borderRadius: 999 }}
        />
        <Button
          onPress={showToday}
          accessibilityLabel={i18n.t('today')}
          style={{
            paddingHorizontal: 10,
            minHeight: MIN_TOUCH_TARGET,
            justifyContent: 'center',
            maxWidth: '26%',
            borderRadius: 999,
          }}
        >
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={{
              color: accent,
              fontFamily: fonts.semiBold,
              fontSize: fontSize('md'),
            }}
          >
            {i18n.t('today')}
          </Text>
        </Button>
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
      </View>
      <DayTimeline
        key={day}
        entries={entries}
        scroll={scroll}
        current={current}
        bottomInset={bottomInset}
      />
    </View>
  )
}
