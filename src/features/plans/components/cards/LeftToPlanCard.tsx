import { CalendarPlus as CalendarPlusIcon } from 'lucide-react-native'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import useProjectedTotal from '@/hooks/useProjectedTotal'
import i18n from '@/lib/locales'
import { formatMinutes, useFormattedMinutes } from '@/lib/minutes'
import { formatNumber } from '@/lib/numbers'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { computeLeftToPlan } from '@/features/plans/lib/scheduleCardStats'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function LeftToPlanCard({
  month,
  year,
  size,
}: ScheduleCardProps) {
  const offDays = usePreferences((s) => s.offDays)
  const timeDisplayFormat = usePreferences((s) => s.timeDisplayFormat)
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)
  const { effectiveGoalHours } = useMonthlyGoal({ month, year })
  const goalMinutes = Math.round(effectiveGoalHours * 60)
  const { projection, today } = useProjectedTotal(
    { kind: 'month', month, year },
    goalMinutes
  )

  const stats = computeLeftToPlan({
    month,
    year,
    today,
    standardGapMinutes: projection.standardGapMinutes,
    dayPlans,
    recurringPlans,
    offDays,
  })
  const formattedGap = useFormattedMinutes(stats.gapMinutes)

  if (goalMinutes <= 0) return null

  const common = {
    icon: CalendarPlusIcon,
    title: i18n.t('scheduleCards.leftToPlan.title'),
    size,
  }

  if (stats.state === 'covered') {
    return (
      <ScheduleStatCard
        {...common}
        value={formatMinutes(0, timeDisplayFormat).formatted}
        tone='accent'
        caption={i18n.t('scheduleCards.leftToPlan.covered')}
        captionTone='accent'
      />
    )
  }

  if (stats.state === 'past') {
    return (
      <ScheduleStatCard
        {...common}
        value={formattedGap.formatted}
        tone='muted'
        caption={
          stats.gapMinutes > 0
            ? i18n.t('scheduleCards.leftToPlan.pastShort')
            : i18n.t('scheduleCards.leftToPlan.covered')
        }
      />
    )
  }

  if (stats.state === 'noOpenDays') {
    return (
      <ScheduleStatCard
        {...common}
        value={formattedGap.formatted}
        tone='warn'
        caption={i18n.t('scheduleCards.leftToPlan.noOpenDays')}
        captionTone='warn'
      />
    )
  }

  const perDay = formatMinutes(
    Math.ceil((stats.perOpenDayMinutes ?? 0) / 5) * 5,
    timeDisplayFormat
  ).formatted

  return (
    <ScheduleStatCard
      {...common}
      value={formattedGap.formatted}
      caption={i18n.t('scheduleCards.leftToPlan.perOpenDay', { value: perDay })}
      detail={i18n.t('scheduleCards.leftToPlan.openDaysLeft', {
        count: stats.openDaysRemaining,
        days: formatNumber(stats.openDaysRemaining),
      })}
    />
  )
}
