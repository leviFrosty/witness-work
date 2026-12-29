import useProgressMinutes from '@/hooks/useProgressMinutes'
import { View, StyleProp, ViewStyle } from 'react-native'
import { useMemo } from 'react'
import { usePreferences } from '@/stores/preferences'
import { useShallow } from 'zustand/react/shallow'
import { useServiceReport } from '@/stores/serviceReport'
import { getCategorySegmentColors } from '@/features/service-reports/lib/categorySegmentColors'
import useTheme from '@/contexts/theme'
import {
  adjustedMinutesForSpecificMonth,
  getMonthsReports,
  getTotalMinutesDetailedForSpecificMonth,
} from '@/lib/serviceReport'
import { goalProgress } from '@/lib/goalProgress'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import usePublisher from '@/hooks/usePublisher'

const BAR_HEIGHT = 12

interface ProgressBarProps {
  month: number
  year: number
  minimal?: boolean
  style?: StyleProp<ViewStyle>
}

const MonthServiceReportProgressBar = ({
  month,
  year,
  minimal,
  style,
}: ProgressBarProps) => {
  const theme = useTheme()
  const { serviceReports } = useServiceReport()
  const { overrideCreditLimit, customCreditLimitHours } = usePreferences(
    useShallow((s) => ({
      overrideCreditLimit: s.overrideCreditLimit,
      customCreditLimitHours: s.customCreditLimitHours,
    }))
  )
  const { type: role } = usePublisher({ month, year })
  const { effectiveGoalHours: goalHours } = useMonthlyGoal({ month, year })

  const monthReports = useMemo(
    () => getMonthsReports(serviceReports, month, year),
    [month, serviceReports, year]
  )
  const adjustedMinutes = useMemo(
    () =>
      adjustedMinutesForSpecificMonth(monthReports, month, year, role, {
        enabled: overrideCreditLimit,
        customLimitHours: customCreditLimitHours,
      }),
    [
      month,
      monthReports,
      year,
      role,
      overrideCreditLimit,
      customCreditLimitHours,
    ]
  )

  const displayed = useProgressMinutes(
    adjustedMinutes.value,
    `${year}-${month}`
  )
  const progress = useMemo(
    () =>
      Math.min(
        goalProgress({
          minutes: displayed,
          goalMinutes: goalHours * 60,
        }).fraction,
        1.0
      ),
    [displayed, goalHours]
  )

  const minutesDetailed = useMemo(
    () => getTotalMinutesDetailedForSpecificMonth(monthReports, month, year),
    [month, monthReports, year]
  )

  const otherColors = getCategorySegmentColors(theme.colors, minimal)

  const segments = useMemo(() => {
    const out: { key: string; minutes: number; color: string }[] = []
    if (minutesDetailed.standardWithoutOtherMinutes > 0) {
      out.push({
        key: 'standard',
        minutes: minutesDetailed.standardWithoutOtherMinutes,
        color: theme.colors.accent,
      })
    }
    if (minutesDetailed.ldc > 0) {
      out.push({
        key: 'ldc',
        minutes: minutesDetailed.ldc,
        color: minimal ? theme.colors.accent : theme.colors.accentAlt,
      })
    }
    minutesDetailed.other.reports.forEach((report, index) => {
      if (report.minutes <= 0) return
      out.push({
        key: `${report.categoryId ?? report.tag}-${index}`,
        minutes: report.minutes,
        color: otherColors[index % otherColors.length],
      })
    })
    return out
  }, [
    minutesDetailed,
    minimal,
    otherColors,
    theme.colors.accent,
    theme.colors.accentAlt,
  ])

  if (goalHours <= 0) return null

  return (
    <View style={[{ gap: 3 }, style]}>
      <View
        style={{
          position: 'relative',
          width: '100%',
          height: BAR_HEIGHT,
          backgroundColor: theme.colors.background,
          borderRadius: BAR_HEIGHT / 2,
          overflow: 'hidden',
        }}
      >
        {progress > 0 && (
          <View
            style={{
              width: `${progress * 100}%`,
              flexDirection: 'row',
              alignItems: 'center',
              height: '100%',
              gap: segments.length > 1 ? 2 : 0,
            }}
          >
            {segments.map((segment) => (
              <View
                key={segment.key}
                style={{
                  flex: segment.minutes,
                  height: '100%',
                  backgroundColor: segment.color,
                }}
              />
            ))}
          </View>
        )}
      </View>
    </View>
  )
}

export default MonthServiceReportProgressBar
