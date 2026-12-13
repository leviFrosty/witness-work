import type { ComponentType } from 'react'
import {
  CalendarArrowUp as NextIcon,
  CalendarClock as CalendarClockIcon,
  CalendarPlus as CalendarPlusIcon,
  CheckCircle2 as CheckCircleIcon,
  Flame as FlameIcon,
  Gauge as GaugeIcon,
  Lightbulb as LightbulbIcon,
  Palette as KeyIcon,
  Repeat as RepeatIcon,
  SlidersHorizontal as AvailabilityIcon,
  Target as TargetIcon,
  TrendingUp as TrendingUpIcon,
  Users as UsersIcon,
} from 'lucide-react-native'
import type { AppIcon } from '@/components/ui/LucideIcon'
import i18n from '@/lib/locales'
import type { ScheduleCardId } from '@/lib/scheduleCards'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'
import AssistantCard from '@/features/plans/components/cards/AssistantCard'
import AvailabilityCard from '@/features/plans/components/cards/AvailabilityCard'
import BuddyPlansCard from '@/features/plans/components/cards/BuddyPlansCard'
import CalendarKeyCard from '@/features/plans/components/cards/CalendarKeyCard'
import FollowThroughCard from '@/features/plans/components/cards/FollowThroughCard'
import GoalCoverageCard from '@/features/plans/components/cards/GoalCoverageCard'
import LeftToPlanCard from '@/features/plans/components/cards/LeftToPlanCard'
import PlannedTimeCard from '@/features/plans/components/cards/PlannedTimeCard'
import PlanStreakCard from '@/features/plans/components/cards/PlanStreakCard'
import RecurringPlansCard from '@/features/plans/components/cards/RecurringPlansCard'
import SchedulePaceCard from '@/features/plans/components/cards/SchedulePaceCard'
import ServiceYearPaceCard from '@/features/plans/components/cards/ServiceYearPaceCard'
import UpcomingPlansCard from '@/features/plans/components/cards/UpcomingPlansCard'

export type ScheduleCardGroup = 'month' | 'planning' | 'more'

export const SCHEDULE_CARD_GROUPS: {
  group: ScheduleCardGroup
  title: () => string
}[] = [
  { group: 'month', title: () => i18n.t('scheduleCards.group.month') },
  { group: 'planning', title: () => i18n.t('scheduleCards.group.planning') },
  { group: 'more', title: () => i18n.t('scheduleCards.group.more') },
]

export type ScheduleCardDefinition = {
  id: ScheduleCardId
  group: ScheduleCardGroup
  icon: AppIcon
  title: () => string
  description: () => string
  Component: ComponentType<ScheduleCardProps>
  conditionalEmpty?: boolean
}

export const SCHEDULE_CARDS: Record<ScheduleCardId, ScheduleCardDefinition> = {
  schedulePace: {
    id: 'schedulePace',
    group: 'month',
    icon: GaugeIcon,
    title: () => i18n.t('scheduleCards.schedulePace.title'),
    description: () => i18n.t('scheduleCards.schedulePace.description'),
    Component: SchedulePaceCard,
  },
  goalCoverage: {
    id: 'goalCoverage',
    group: 'month',
    icon: TargetIcon,
    title: () => i18n.t('scheduleCards.goalCoverage.title'),
    description: () => i18n.t('scheduleCards.goalCoverage.description'),
    Component: GoalCoverageCard,
  },
  assistant: {
    id: 'assistant',
    group: 'month',
    icon: LightbulbIcon,
    title: () => i18n.t('assistant.label'),
    description: () => i18n.t('scheduleCards.assistant.description'),
    Component: AssistantCard,
    conditionalEmpty: true,
  },
  leftToPlan: {
    id: 'leftToPlan',
    group: 'month',
    icon: CalendarPlusIcon,
    title: () => i18n.t('scheduleCards.leftToPlan.title'),
    description: () => i18n.t('scheduleCards.leftToPlan.description'),
    Component: LeftToPlanCard,
  },
  followThrough: {
    id: 'followThrough',
    group: 'month',
    icon: CheckCircleIcon,
    title: () => i18n.t('scheduleCards.followThrough.title'),
    description: () => i18n.t('scheduleCards.followThrough.description'),
    Component: FollowThroughCard,
  },
  plannedTime: {
    id: 'plannedTime',
    group: 'month',
    icon: CalendarClockIcon,
    title: () => i18n.t('scheduleCards.plannedTime.title'),
    description: () => i18n.t('scheduleCards.plannedTime.description'),
    Component: PlannedTimeCard,
  },
  upcomingPlans: {
    id: 'upcomingPlans',
    group: 'planning',
    icon: NextIcon,
    title: () => i18n.t('scheduleCards.upcomingPlans.title'),
    description: () => i18n.t('scheduleCards.upcomingPlans.description'),
    Component: UpcomingPlansCard,
  },
  recurringPlans: {
    id: 'recurringPlans',
    group: 'planning',
    icon: RepeatIcon,
    title: () => i18n.t('scheduleCards.recurringPlans.title'),
    description: () => i18n.t('scheduleCards.recurringPlans.description'),
    Component: RecurringPlansCard,
  },
  availability: {
    id: 'availability',
    group: 'planning',
    icon: AvailabilityIcon,
    title: () => i18n.t('scheduleCards.availability.title'),
    description: () => i18n.t('scheduleCards.availability.description'),
    Component: AvailabilityCard,
  },
  buddyPlans: {
    id: 'buddyPlans',
    group: 'planning',
    icon: UsersIcon,
    title: () => i18n.t('scheduleCards.buddyPlans.title'),
    description: () => i18n.t('scheduleCards.buddyPlans.description'),
    Component: BuddyPlansCard,
  },
  serviceYearPace: {
    id: 'serviceYearPace',
    group: 'more',
    icon: TrendingUpIcon,
    title: () => i18n.t('scheduleCards.serviceYearPace.title'),
    description: () => i18n.t('scheduleCards.serviceYearPace.description'),
    Component: ServiceYearPaceCard,
  },
  planStreak: {
    id: 'planStreak',
    group: 'more',
    icon: FlameIcon,
    title: () => i18n.t('streak_title'),
    description: () => i18n.t('progressCards.streak.description'),
    Component: PlanStreakCard,
  },
  calendarKey: {
    id: 'calendarKey',
    group: 'more',
    icon: KeyIcon,
    title: () => i18n.t('scheduleCards.calendarKey.title'),
    description: () => i18n.t('scheduleCards.calendarKey.description'),
    Component: CalendarKeyCard,
  },
}

export const scheduleCardTitle = (id: ScheduleCardId) =>
  SCHEDULE_CARDS[id].title()
