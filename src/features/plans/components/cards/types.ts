import type { ScheduleCardSize } from '@/lib/scheduleCards'

export type ScheduleCardProps = {
  month: number
  year: number
  size: ScheduleCardSize
  editing: boolean
  onEditGoal?: () => void
  onDismissCard?: () => void
  onSelectDate?: (date: Date) => void
}
