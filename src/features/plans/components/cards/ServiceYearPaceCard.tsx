import { TrendingUp as TrendingUpIcon } from 'lucide-react-native'
import moment from 'moment'
import { useMemo } from 'react'
import { View } from 'react-native'
import { useShallow } from 'zustand/react/shallow'
import SimpleProgressBar from '@/components/ui/SimpleProgressBar'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useLocalDay from '@/hooks/useLocalDay'
import useRoleForMonth from '@/hooks/useRoleForMonth'
import useScheduleStatusPresentation from '@/hooks/useScheduleStatusPresentation'
import i18n from '@/lib/locales'
import { useFormattedMinutes } from '@/lib/minutes'
import { getScheduleStatusForServiceYear } from '@/lib/scheduleStatus'
import { serviceYearOf } from '@/lib/serviceYear'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function ServiceYearPaceCard({
  month,
  year,
  size,
}: ScheduleCardProps) {
  const theme = useTheme()
  const today = useLocalDay()
  const roleForMonth = useRoleForMonth()
  const { overrideCreditLimit, customCreditLimitHours } = usePreferences(
    useShallow((s) => ({
      overrideCreditLimit: s.overrideCreditLimit,
      customCreditLimitHours: s.customCreditLimitHours,
    }))
  )
  const { serviceReports, dayPlans, recurringPlans } = useServiceReport(
    useShallow((s) => ({
      serviceReports: s.serviceReports,
      dayPlans: s.dayPlans,
      recurringPlans: s.recurringPlans,
    }))
  )

  const serviceYear = serviceYearOf({ year, month })
  const status = useMemo(
    () =>
      getScheduleStatusForServiceYear({
        serviceYear,
        publisherForMonth: roleForMonth,
        today: moment(today, 'YYYY-MM-DD', true).toDate(),
        serviceReports,
        dayPlans,
        recurringPlans,
        creditLimit: {
          enabled: overrideCreditLimit,
          customLimitHours: customCreditLimitHours,
        },
      }),
    [
      serviceYear,
      roleForMonth,
      today,
      serviceReports,
      dayPlans,
      recurringPlans,
      overrideCreditLimit,
      customCreditLimitHours,
    ]
  )

  const { title, meta, color, progress } = useScheduleStatusPresentation(status)
  const actual = useFormattedMinutes(status.actualMinutes)
  const planned = useFormattedMinutes(status.plannedMinutes)
  const wide = size === 'wide'

  const tone =
    status.state === 'ahead' || status.state === 'onTrack'
      ? 'accent'
      : status.state === 'behind'
        ? 'warn'
        : 'muted'

  return (
    <ScheduleStatCard
      icon={TrendingUpIcon}
      iconColor={color}
      title={i18n.t('scheduleCards.serviceYearPace.title')}
      value={title}
      tone={tone}
      caption={meta}
      size={size}
      footer={
        wide ? (
          <View style={{ gap: 8, paddingTop: 4 }}>
            <SimpleProgressBar
              percentage={progress}
              color={color}
              height={7}
              animated={false}
            />
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('xs'),
                }}
              >
                {`${i18n.t('actual')}: `}
                <Text
                  style={{
                    color: theme.colors.text,
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('xs'),
                  }}
                >
                  {actual.formatted}
                </Text>
              </Text>
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('xs'),
                }}
              >
                {`${i18n.t('planned')}: `}
                <Text
                  style={{
                    color: theme.colors.text,
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('xs'),
                  }}
                >
                  {planned.formatted}
                </Text>
              </Text>
            </View>
          </View>
        ) : undefined
      }
    />
  )
}
