import AssistantSection from '@/components/AssistantSection'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import useProjectedTotal from '@/hooks/useProjectedTotal'
import { getPeriodTense } from '@/lib/projectedTotalCopy'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function AssistantCard({
  month,
  year,
  onDismissCard,
}: ScheduleCardProps) {
  const { effectiveGoalHours: monthlyGoalHours } = useMonthlyGoal({
    month,
    year,
  })
  const { projection, today } = useProjectedTotal(
    { kind: 'month', month, year },
    monthlyGoalHours * 60
  )
  const tense = getPeriodTense({ kind: 'month', month, year }, today)

  if (monthlyGoalHours <= 0 || tense === 'past') return null

  return (
    <AssistantSection
      year={year}
      month={month}
      today={today}
      monthlyGoalHours={monthlyGoalHours}
      projection={projection}
      standalone
      disableContextMenu
      onDismiss={onDismissCard}
    />
  )
}
