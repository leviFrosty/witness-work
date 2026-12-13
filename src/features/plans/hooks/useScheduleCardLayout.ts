import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import usePublisher from '@/hooks/usePublisher'
import i18n from '@/lib/locales'
import {
  addScheduleCard,
  defaultScheduleCards,
  getEffectiveScheduleCards,
  keepUnknownScheduleCards,
  moveScheduleCard,
  removeScheduleCard,
  resizeScheduleCard,
  sameScheduleCards,
  stepScheduleCard,
  type ScheduleCardId,
  type ScheduleCardLayoutItem,
  type ScheduleCardSize,
} from '@/lib/scheduleCards'
import { usePreferences } from '@/stores/preferences'
import { toast } from '@/stores/toasts'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'

export type ScheduleCardsModel = {
  layout: ScheduleCardLayoutItem[]
  shown: ScheduleCardLayoutItem[]
  isAvailable: (id: ScheduleCardId) => boolean
  isCustomized: boolean
  add: (id: ScheduleCardId) => void
  remove: (id: ScheduleCardId) => void
  resize: (id: ScheduleCardId, size: ScheduleCardSize) => void
  move: (id: ScheduleCardId, target: ScheduleCardId) => void
  step: (
    id: ScheduleCardId,
    direction: -1 | 1,
    among?: ScheduleCardId[]
  ) => void
  reset: () => void
}

export default function useScheduleCardLayout({
  month,
  year,
  title,
}: {
  month: number
  year: number
  title: (id: ScheduleCardId) => string
}): ScheduleCardsModel {
  const { scheduleCards, assistantLegacyEnabled, showStreaks } = usePreferences(
    useShallow((s) => ({
      scheduleCards: s.scheduleCards,
      assistantLegacyEnabled: s.scheduleScreenElements.assistant !== false,
      showStreaks: s.showStreaks,
    }))
  )
  const { effectiveGoalHours } = useMonthlyGoal({ month, year })
  const { hasAnnualGoal } = usePublisher({ month, year })
  const buddiesAvailable = useBuddiesEnabled()
  const hasMonthlyGoal = effectiveGoalHours > 0

  const defaults = useMemo(
    () =>
      defaultScheduleCards({
        hasMonthlyGoal,
        includeAssistant: assistantLegacyEnabled,
      }),
    [hasMonthlyGoal, assistantLegacyEnabled]
  )
  const canonicalDefaults = useMemo(
    () => defaultScheduleCards({ hasMonthlyGoal, includeAssistant: true }),
    [hasMonthlyGoal]
  )

  const layout = useMemo(
    () => getEffectiveScheduleCards(scheduleCards, defaults),
    [scheduleCards, defaults]
  )

  const isAvailable = (id: ScheduleCardId): boolean => {
    switch (id) {
      case 'goalCoverage':
      case 'assistant':
      case 'leftToPlan':
        return hasMonthlyGoal
      case 'buddyPlans':
        return buddiesAvailable
      case 'serviceYearPace':
        return hasAnnualGoal
      case 'planStreak':
        return showStreaks
      default:
        return true
    }
  }

  const shown = layout.filter((item) => isAvailable(item.id))
  const shownIds = shown.map((item) => item.id)

  const write = (
    value: ScheduleCardLayoutItem[] | null,
    assistantEnabled?: boolean
  ) =>
    usePreferences.getState().set((state) => ({
      scheduleCards: value,
      ...(assistantEnabled !== undefined &&
      state.scheduleScreenElements.assistant !== assistantEnabled
        ? {
            scheduleScreenElements: {
              ...state.scheduleScreenElements,
              assistant: assistantEnabled,
            },
          }
        : {}),
    }))

  const edit = (
    change: (layout: ScheduleCardLayoutItem[]) => ScheduleCardLayoutItem[]
  ) => {
    const state = usePreferences.getState()
    const current = state.scheduleCards
    const currentDefaults = defaultScheduleCards({
      hasMonthlyGoal,
      includeAssistant: state.scheduleScreenElements.assistant !== false,
    })
    const changed = change(getEffectiveScheduleCards(current, currentDefaults))
    const next = keepUnknownScheduleCards(current, changed)
    const hasAssistant = changed.some((item) => item.id === 'assistant')
    write(
      sameScheduleCards(next, canonicalDefaults) ? null : next,
      hasMonthlyGoal ? hasAssistant : undefined
    )
  }

  return {
    layout,
    shown,
    isAvailable,
    isCustomized: Array.isArray(scheduleCards) || !assistantLegacyEnabled,
    add: (id) => edit((l) => addScheduleCard(l, id)),
    remove: (id) => {
      const state = usePreferences.getState()
      const beforeCards = state.scheduleCards
      const beforeAssistant = state.scheduleScreenElements.assistant
      edit((l) => removeScheduleCard(l, id))
      toast.undo({
        title: i18n.t('progressCards.removed', { card: title(id) }),
        onUndo: () => write(beforeCards, beforeAssistant),
      })
    },
    resize: (id, size) => edit((l) => resizeScheduleCard(l, id, size)),
    move: (id, target) => edit((l) => moveScheduleCard(l, id, target)),
    step: (id, direction, among = shownIds) =>
      edit((l) => stepScheduleCard(l, among, id, direction)),
    reset: () => write(null, true),
  }
}
