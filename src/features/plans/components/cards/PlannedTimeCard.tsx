import { CalendarClock as CalendarClockIcon } from 'lucide-react-native'
import useLocalDay from '@/hooks/useLocalDay'
import i18n from '@/lib/locales'
import { useFormattedMinutes } from '@/lib/minutes'
import { getMonthsReports } from '@/lib/serviceReport'
import useServiceReport from '@/stores/serviceReport'
import { computeMonthPlannedSummary } from '@/features/plans/lib/scheduleCardStats'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function PlannedTimeCard({
  month,
  year,
  size,
}: ScheduleCardProps) {
  const today = useLocalDay()
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)
  const reports = getMonthsReports(serviceReports, month, year) ?? []

  const summary = computeMonthPlannedSummary({
    month,
    year,
    today,
    reports,
    dayPlans,
    recurringPlans,
  })

  const totalFormatted = useFormattedMinutes(summary.totalPlannedMinutes)
  const upcomingFormatted = useFormattedMinutes(summary.upcomingPlannedMinutes)

  const caption =
    summary.totalPlannedMinutes === 0
      ? i18n.t('scheduleCards.plannedTime.none')
      : size === 'wide' && summary.upcomingPlannedMinutes > 0
        ? i18n.t('scheduleCards.plannedTime.upcoming', {
            value: upcomingFormatted.formatted,
          })
        : undefined

  return (
    <ScheduleStatCard
      icon={CalendarClockIcon}
      title={i18n.t('scheduleCards.plannedTime.title')}
      value={totalFormatted.formatted}
      tone={summary.totalPlannedMinutes > 0 ? 'default' : 'muted'}
      caption={caption}
      size={size}
    />
  )
}
