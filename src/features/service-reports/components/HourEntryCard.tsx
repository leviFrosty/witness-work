import useProgressMinutes from '@/hooks/useProgressMinutes'
import { View } from 'react-native'
import { Clock3 as ClockIcon } from 'lucide-react-native'
import moment from 'moment'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { useFormattedMinutes } from '@/lib/minutes'
import i18n from '@/lib/locales'
import useAccessibilityTextSize, {
  FIT_ONE_LINE,
} from '@/hooks/useAccessibilityTextSize'
import useLocalDay from '@/hooks/useLocalDay'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import usePublisher from '@/hooks/usePublisher'
import { useThisMonthMinutes } from '@/features/service-reports/hooks/useThisMonthTotals'

export default function HourEntryCard() {
  const theme = useTheme()

  const fit = useAccessibilityTextSize() ? FIT_ONE_LINE : undefined
  const today = moment(useLocalDay(), 'YYYY-MM-DD')
  const month = today.month()
  const year = today.year()
  const { showsTimeEntry } = usePublisher({ month, year })
  const { effectiveGoalHours } = useMonthlyGoal({ month, year })
  const minutes = useProgressMinutes(useThisMonthMinutes(), `${year}-${month}`)
  const time = useFormattedMinutes(minutes)
  const goalMinutes = Math.round(effectiveGoalHours * 60)
  const goal = useFormattedMinutes(goalMinutes)
  const showGoal = showsTimeEntry && goalMinutes > 0
  const progressPercent = showGoal
    ? Math.min(100, Math.max(0, (minutes / goalMinutes) * 100))
    : 0

  return (
    <View
      style={{
        flex: 1,
        minHeight: 64,
        justifyContent: 'center',
        alignItems: 'stretch',
        gap: 6,
        paddingVertical: 4,
      }}
    >
      <Text
        {...fit}
        style={{
          fontSize: theme.fontSize('3xl'),
          fontFamily: theme.fonts.bold,
          fontVariant: ['tabular-nums'],
        }}
      >
        {time.formatted}
      </Text>
      {showGoal ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View
            style={{
              flex: 1,
              height: 5,
              borderRadius: 999,
              backgroundColor: theme.colors.accentTranslucent,
              overflow: 'hidden',
            }}
          >
            <View
              style={{
                height: '100%',
                width: `${progressPercent}%`,
                borderRadius: 999,
                backgroundColor: theme.colors.accent,
              }}
            />
          </View>
          <Text
            {...fit}
            style={{
              flexShrink: 0,
              color: theme.colors.textAlt,
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('sm'),
              fontVariant: ['tabular-nums'],
            }}
          >
            {i18n.t('timeForm_ofGoal', { goal: goal.formatted })}
          </Text>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <LucideIcon icon={ClockIcon} size={14} color={theme.colors.textAlt} />
          <Text
            {...fit}
            style={{
              flexShrink: 1,
              color: theme.colors.textAlt,
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('sm'),
            }}
          >
            {i18n.t('serviceReport_loggedThisMonth')}
          </Text>
        </View>
      )}
    </View>
  )
}
