import { Repeat as RepeatIcon } from 'lucide-react-native'
import moment from 'moment'
import { View } from 'react-native'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { formatMinutes, useFormattedMinutes } from '@/lib/minutes'
import { formatNumber } from '@/lib/numbers'
import { RecurringPlanFrequencies } from '@/lib/recurrence'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { computeMonthRecurringSummary } from '@/features/plans/lib/scheduleCardStats'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function RecurringPlansCard({
  month,
  year,
  size,
}: ScheduleCardProps) {
  const theme = useTheme()
  const timeDisplayFormat = usePreferences((s) => s.timeDisplayFormat)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)

  const summary = computeMonthRecurringSummary({
    month,
    year,
    recurringPlans,
  })

  const totalFormatted = useFormattedMinutes(summary.totalMonthlyMinutes)
  const weekdaysShort = moment.weekdaysShort()
  const wide = size === 'wide'

  const frequencyLabel = (frequency: RecurringPlanFrequencies) => {
    switch (frequency) {
      case RecurringPlanFrequencies.WEEKLY:
        return i18n.t('scheduleCards.recurringPlans.frequency.weekly')
      case RecurringPlanFrequencies.BI_WEEKLY:
        return i18n.t('scheduleCards.recurringPlans.frequency.biweekly')
      case RecurringPlanFrequencies.MONTHLY:
      case RecurringPlanFrequencies.MONTHLY_BY_WEEKDAY:
        return i18n.t('scheduleCards.recurringPlans.frequency.monthly')
    }
  }

  const describePlan = (item: (typeof summary.plans)[number]) => {
    if (item.title) return item.title
    const weekday = weekdaysShort[item.weekday] ?? ''
    if (
      item.frequency === RecurringPlanFrequencies.WEEKLY ||
      item.frequency === RecurringPlanFrequencies.BI_WEEKLY
    ) {
      return weekday
        ? `${frequencyLabel(item.frequency)} · ${weekday}`
        : frequencyLabel(item.frequency)
    }
    return frequencyLabel(item.frequency)
  }

  return (
    <ScheduleStatCard
      icon={RepeatIcon}
      title={i18n.t('scheduleCards.recurringPlans.title')}
      value={
        summary.plans.length > 0 ? formatNumber(summary.plans.length) : '0'
      }
      suffix={
        summary.plans.length > 0
          ? i18n.t('scheduleCards.recurringPlans.activeUnit', {
              count: summary.plans.length,
            })
          : undefined
      }
      tone={summary.plans.length > 0 ? 'default' : 'muted'}
      caption={
        summary.plans.length > 0
          ? i18n.t('scheduleCards.recurringPlans.monthlyTotal', {
              value: totalFormatted.formatted,
            })
          : i18n.t('scheduleCards.recurringPlans.none')
      }
      size={size}
      footer={
        wide && summary.plans.length > 0 ? (
          <View
            style={{
              gap: 6,
              paddingTop: 6,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            {summary.plans.slice(0, 3).map((item) => (
              <View
                key={item.id}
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
                  {describePlan(item)}
                </Text>
                <Text
                  style={{
                    fontSize: theme.fontSize('xs'),
                    fontFamily: theme.fonts.semiBold,
                    color: theme.colors.textAlt,
                  }}
                >
                  {
                    formatMinutes(item.monthlyMinutes, timeDisplayFormat)
                      .formatted
                  }
                </Text>
              </View>
            ))}
          </View>
        ) : undefined
      }
    />
  )
}
