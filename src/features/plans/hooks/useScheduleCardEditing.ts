import useEditMode from '@/hooks/useEditMode'
import usePublisher from '@/hooks/usePublisher'
import { analytics } from '@/lib/analytics'
import {
  defaultScheduleCards,
  describeScheduleCardChange,
  getEffectiveScheduleCards,
  sameScheduleCards,
  type ScheduleCardLayoutItem,
} from '@/lib/scheduleCards'
import { usePreferences } from '@/stores/preferences'

export type ScheduleCardEditSource = 'footer' | 'card' | 'add'

const SURFACE = 'scheduleOverview'

export default function useScheduleCardEditing() {
  const { monthlyGoalHours } = usePublisher()

  const current = (): {
    stored: unknown
    layout: ScheduleCardLayoutItem[]
  } => {
    const state = usePreferences.getState()
    const stored = state.scheduleCards
    return {
      stored,
      layout: getEffectiveScheduleCards(
        stored,
        defaultScheduleCards({
          hasMonthlyGoal: monthlyGoalHours > 0,
          includeAssistant: state.scheduleScreenElements.assistant !== false,
        })
      ),
    }
  }

  return useEditMode<ScheduleCardEditSource>(SURFACE, {
    lifecycle: true,
    snapshot: () => current().layout,
    onFinish: ({ source, snapshot }) => {
      const before = snapshot as ScheduleCardLayoutItem[]
      const { stored, layout } = current()
      if (sameScheduleCards(before, layout)) return

      analytics.capture('schedule_cards_customized', {
        source,
        ...describeScheduleCardChange(before, layout),
        reset: stored === null,
      })
    },
  })
}
