import { Flame as FlameIcon } from 'lucide-react-native'
import useServiceStreak from '@/hooks/useServiceStreak'
import i18n from '@/lib/locales'
import { formatNumber } from '@/lib/numbers'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function PlanStreakCard({ size }: ScheduleCardProps) {
  const streak = useServiceStreak()
  const count = streak.count
  const months = streak.kind === 'months'

  return (
    <ScheduleStatCard
      icon={FlameIcon}
      title={i18n.t('streak_title')}
      value={formatNumber(count)}
      suffix={
        count
          ? i18n.t(
              months
                ? 'progressCards.streak.monthsUnit'
                : 'progressCards.streak.plansUnit',
              { count }
            )
          : undefined
      }
      tone={count ? 'default' : 'muted'}
      caption={
        count
          ? months
            ? i18n.t('progressCards.streak.months')
            : i18n.t('progressCards.streak.plans')
          : months
            ? i18n.t('progressCards.streak.noneMonths')
            : i18n.t('progressCards.streak.none')
      }
      size={size}
    />
  )
}
