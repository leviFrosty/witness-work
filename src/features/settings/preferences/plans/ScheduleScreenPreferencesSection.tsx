import {
  GroupedListReorderSection,
  GroupedListSwitchRow,
} from '@/components/ui/GroupedList'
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
  sameScheduleCards,
  SCHEDULE_CARD_IDS,
  type ScheduleCardId,
} from '@/lib/scheduleCards'
import { usePreferences } from '@/stores/preferences'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { scheduleCardTitle } from '@/features/plans/components/cards/scheduleCardRegistry'
import { useShallow } from 'zustand/react/shallow'

const ScheduleScreenPreferencesSection = () => {
  const now = new Date()
  const month = now.getMonth()
  const year = now.getFullYear()
  const { scheduleCards, scheduleScreenElements, showStreaks, set } =
    usePreferences(
      useShallow((s) => ({
        scheduleCards: s.scheduleCards,
        scheduleScreenElements: s.scheduleScreenElements,
        showStreaks: s.showStreaks,
        set: s.set,
      }))
    )
  const { effectiveGoalHours } = useMonthlyGoal({ month, year })
  const { hasAnnualGoal } = usePublisher({ month, year })
  const buddiesAvailable = useBuddiesEnabled()
  const hasMonthlyGoal = effectiveGoalHours > 0

  const defaults = defaultScheduleCards({
    hasMonthlyGoal,
    includeAssistant: scheduleScreenElements.assistant !== false,
  })
  const canonicalDefaults = defaultScheduleCards({
    hasMonthlyGoal,
    includeAssistant: true,
  })
  const activeLayout = getEffectiveScheduleCards(scheduleCards, defaults)
  const activeIds = activeLayout.map((item) => item.id)

  const isAvailable = (id: ScheduleCardId) => {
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

  const orderedIds: ScheduleCardId[] = [
    ...activeIds,
    ...SCHEDULE_CARD_IDS.filter((id) => !activeIds.includes(id)),
  ].filter(isAvailable)

  const commit = (nextLayout: typeof activeLayout) => {
    const withUnknown = keepUnknownScheduleCards(scheduleCards, nextLayout)
    const hasAssistant = nextLayout.some((item) => item.id === 'assistant')
    set((state) => ({
      scheduleCards: sameScheduleCards(withUnknown, canonicalDefaults)
        ? null
        : withUnknown,
      ...(hasMonthlyGoal &&
      state.scheduleScreenElements.assistant !== hasAssistant
        ? {
            scheduleScreenElements: {
              ...state.scheduleScreenElements,
              assistant: hasAssistant,
            },
          }
        : {}),
    }))
  }

  return (
    <GroupedListReorderSection
      title={i18n.t('sectionsVisibility')}
      footer={i18n.t('scheduleCards.settingsFooter')}
      data={orderedIds}
      keyExtractor={(id) => id}
      onMove={(from, to) => {
        const movedId = orderedIds[from]
        const targetId = orderedIds[to]
        if (!movedId || !targetId) return
        if (activeIds.includes(movedId) && activeIds.includes(targetId)) {
          commit(moveScheduleCard(activeLayout, movedId, targetId))
        }
      }}
    >
      {(id) => {
        const enabled = activeIds.includes(id)
        return (
          <GroupedListSwitchRow
            label={scheduleCardTitle(id)}
            value={enabled}
            onValueChange={(value) => {
              commit(
                value
                  ? addScheduleCard(activeLayout, id)
                  : removeScheduleCard(activeLayout, id)
              )
            }}
          />
        )
      }}
    </GroupedListReorderSection>
  )
}

export default ScheduleScreenPreferencesSection
