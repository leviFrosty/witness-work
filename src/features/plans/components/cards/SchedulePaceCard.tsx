import SchedulePaceInsight from '@/components/SchedulePaceInsight'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function SchedulePaceCard({
  month,
  year,
  size,
  editing,
}: ScheduleCardProps) {
  return (
    <SchedulePaceInsight
      month={month}
      year={year}
      size={size}
      disabled={editing}
    />
  )
}
