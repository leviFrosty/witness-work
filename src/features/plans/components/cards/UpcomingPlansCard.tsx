import { CalendarArrowUp as NextIcon } from 'lucide-react-native'
import moment from 'moment'
import { Pressable, View } from 'react-native'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useLocalDay from '@/hooks/useLocalDay'
import { formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import { formatMinutes } from '@/lib/minutes'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { computeUpcomingMonthPlans } from '@/features/plans/lib/scheduleCardStats'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function UpcomingPlansCard({
  month,
  year,
  size,
  editing,
  onSelectDate,
}: ScheduleCardProps) {
  const theme = useTheme()
  const today = useLocalDay()
  const timeDisplayFormat = usePreferences((s) => s.timeDisplayFormat)
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)

  const upcoming = computeUpcomingMonthPlans({
    month,
    year,
    today,
    dayPlans,
    recurringPlans,
    limit: 3,
  })

  const first = upcoming[0]
  const wide = size === 'wide'

  const labelFor = (item: (typeof upcoming)[number]) =>
    item.isToday
      ? i18n.t('today')
      : formatWeekdayMonthDayCompact(moment(item.date))

  if (!first) {
    return (
      <ScheduleStatCard
        icon={NextIcon}
        title={i18n.t('scheduleCards.upcomingPlans.title')}
        value='—'
        tone='muted'
        caption={i18n.t('scheduleCards.upcomingPlans.none')}
        size={size}
      />
    )
  }

  const firstDuration = formatMinutes(
    first.minutes,
    timeDisplayFormat
  ).formatted

  const card = (
    <ScheduleStatCard
      icon={NextIcon}
      title={i18n.t('scheduleCards.upcomingPlans.title')}
      value={labelFor(first)}
      caption={
        first.titles[0]
          ? `${firstDuration} · ${first.titles[0]}`
          : firstDuration
      }
      size={size}
      footer={
        wide && upcoming.length > 1 ? (
          <View
            style={{
              gap: 6,
              paddingTop: 6,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            {upcoming.slice(1).map((item) => {
              const duration = formatMinutes(
                item.minutes,
                timeDisplayFormat
              ).formatted
              const row = (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: theme.fontSize('xs'),
                      color: theme.colors.text,
                    }}
                  >
                    {item.titles[0]
                      ? `${labelFor(item)} · ${item.titles[0]}`
                      : labelFor(item)}
                  </Text>
                  <Text
                    style={{
                      fontSize: theme.fontSize('xs'),
                      fontFamily: theme.fonts.semiBold,
                      color: theme.colors.textAlt,
                    }}
                  >
                    {duration}
                  </Text>
                </View>
              )
              if (editing || !onSelectDate)
                return <View key={item.dateKey}>{row}</View>
              return (
                <Pressable
                  key={item.dateKey}
                  onPress={() => onSelectDate(item.date)}
                  style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
                >
                  {row}
                </Pressable>
              )
            })}
          </View>
        ) : undefined
      }
    />
  )

  if (editing || !onSelectDate) return card

  return (
    <Pressable
      onPress={() => onSelectDate(first.date)}
      accessibilityRole='button'
      accessibilityLabel={`${i18n.t('scheduleCards.upcomingPlans.title')}. ${labelFor(first)}, ${firstDuration}`}
      style={({ pressed }) => [{ flex: 1 }, pressed ? { opacity: 0.75 } : null]}
    >
      {card}
    </Pressable>
  )
}
