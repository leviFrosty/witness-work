import { Users as UsersIcon } from 'lucide-react-native'
import moment from 'moment'
import { Pressable, View } from 'react-native'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useLocalDay from '@/hooks/useLocalDay'
import { formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import { formatNumber } from '@/lib/numbers'
import useBuddyCalendarMarkers from '@/features/buddies/hooks/useBuddyCalendarMarkers'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { computeMonthBuddyPlans } from '@/features/plans/lib/scheduleCardStats'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function BuddyPlansCard({
  month,
  year,
  size,
  editing,
  onSelectDate,
}: ScheduleCardProps) {
  const theme = useTheme()
  const today = useLocalDay()
  const buddyMarkers = useBuddyCalendarMarkers()

  const summary = computeMonthBuddyPlans({
    month,
    year,
    today,
    buddyMarkers,
    nameOf: buddyDisplayName,
    limit: 3,
  })

  const wide = size === 'wide'
  const first = summary.upcoming[0]

  const caption = (() => {
    if (summary.totalDays === 0) return i18n.t('scheduleCards.buddyPlans.none')
    if (summary.togetherDays > 0) {
      return i18n.t('scheduleCards.buddyPlans.togetherCount', {
        count: summary.togetherDays,
        days: formatNumber(summary.togetherDays),
      })
    }
    if (first) {
      return i18n.t('scheduleCards.buddyPlans.nextDate', {
        date: formatWeekdayMonthDayCompact(moment(first.date)),
      })
    }
    return i18n.t('scheduleCards.buddyPlans.sharingPlans')
  })()

  return (
    <ScheduleStatCard
      icon={UsersIcon}
      title={i18n.t('scheduleCards.buddyPlans.title')}
      value={formatNumber(summary.totalDays)}
      suffix={
        summary.totalDays > 0
          ? i18n.t('scheduleCards.buddyPlans.daysUnit', {
              count: summary.totalDays,
            })
          : undefined
      }
      tone={summary.totalDays > 0 ? 'default' : 'muted'}
      caption={caption}
      size={size}
      footer={
        wide && summary.upcoming.length > 0 ? (
          <View
            style={{
              gap: 6,
              paddingTop: 6,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            {summary.upcoming.map((item) => {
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
                    {item.names.join(', ')}
                  </Text>
                  <Text
                    style={{
                      fontSize: theme.fontSize('xs'),
                      fontFamily: theme.fonts.semiBold,
                      color: item.isTogether
                        ? theme.colors.accent
                        : theme.colors.textAlt,
                    }}
                  >
                    {formatWeekdayMonthDayCompact(moment(item.date))}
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
}
