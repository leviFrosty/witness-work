import { CheckCircle2 as CheckCircleIcon } from 'lucide-react-native'
import { View } from 'react-native'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useLocalDay from '@/hooks/useLocalDay'
import i18n from '@/lib/locales'
import { formatNumber } from '@/lib/numbers'
import { getMonthsReports } from '@/lib/serviceReport'
import useServiceReport from '@/stores/serviceReport'
import { computeMonthFollowThrough } from '@/features/plans/lib/scheduleCardStats'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function FollowThroughCard({
  month,
  year,
  size,
}: ScheduleCardProps) {
  const theme = useTheme()
  const today = useLocalDay()
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)
  const reports = getMonthsReports(serviceReports, month, year) ?? []

  const stats = computeMonthFollowThrough({
    month,
    year,
    today,
    reports,
    dayPlans,
    recurringPlans,
  })

  const kept = stats.completed + stats.partial
  const wide = size === 'wide'

  const value =
    stats.totalPlannedDays === 0
      ? '—'
      : stats.pastPlanned === 0
        ? formatNumber(stats.upcoming)
        : `${formatNumber(kept)}/${formatNumber(stats.pastPlanned)}`

  const suffix =
    stats.totalPlannedDays > 0 && stats.pastPlanned === 0
      ? i18n.t('scheduleCards.followThrough.plannedUnit', {
          count: stats.upcoming,
        })
      : undefined

  const caption = (() => {
    if (stats.totalPlannedDays === 0)
      return i18n.t('scheduleCards.followThrough.none')
    if (stats.pastPlanned === 0)
      return i18n.t('scheduleCards.followThrough.upcomingOnly')
    if (stats.missed === 0 && stats.partial === 0)
      return i18n.t('scheduleCards.followThrough.allKept')
    const parts: string[] = []
    if (stats.partial > 0)
      parts.push(
        i18n.t('scheduleCards.followThrough.partialCount', {
          count: stats.partial,
        })
      )
    if (stats.missed > 0)
      parts.push(
        i18n.t('scheduleCards.followThrough.missedCount', {
          count: stats.missed,
        })
      )
    return parts.join(' · ')
  })()

  const tone =
    stats.totalPlannedDays === 0 || stats.pastPlanned === 0
      ? 'muted'
      : stats.missed === 0 && stats.partial === 0
        ? 'accent'
        : 'default'

  const pills =
    wide && stats.totalPlannedDays > 0
      ? [
          {
            key: 'completed',
            count: stats.completed,
            label: i18n.t('completed'),
            color: theme.colors.accent,
          },
          {
            key: 'partial',
            count: stats.partial,
            label: i18n.t('partial'),
            color: theme.colors.warn,
          },
          {
            key: 'missed',
            count: stats.missed,
            label: i18n.t('missed'),
            color: theme.colors.error,
          },
          {
            key: 'upcoming',
            count: stats.upcoming,
            label: i18n.t('planned'),
            color: theme.colors.border,
          },
        ].filter((p) => p.count > 0)
      : []

  return (
    <ScheduleStatCard
      icon={CheckCircleIcon}
      title={i18n.t('scheduleCards.followThrough.title')}
      value={value}
      suffix={suffix}
      tone={tone}
      caption={pills.length > 0 ? undefined : caption}
      size={size}
      footer={
        pills.length > 0 ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {pills.map((pill) => (
              <View
                key={pill.key}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
              >
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 2,
                    backgroundColor: pill.color,
                  }}
                />
                <Text
                  style={{
                    fontSize: theme.fontSize('xs'),
                    color: theme.colors.textAlt,
                  }}
                >
                  {`${formatNumber(pill.count)} ${pill.label}`}
                </Text>
              </View>
            ))}
          </View>
        ) : undefined
      }
    />
  )
}
