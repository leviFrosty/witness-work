import { analytics } from '@/lib/analytics'
import i18n from '@/lib/locales'
import {
  GroupedListReorderSection,
  GroupedListSection,
  GroupedListSwitchRow,
} from '@/components/ui/GroupedList'
import {
  getEffectiveHomeScreenOrder,
  usePreferences,
} from '@/stores/preferences'
import usePublisher from '@/hooks/usePublisher'
import usePet from '@/stores/pet'
import useDevice from '@/hooks/useDevice'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import {
  homeSectionTitle,
  isHomeSectionAvailable,
  isHomeSectionShown,
  setHomeSectionShown,
} from '@/lib/homeSections'
import { moveVisible } from '@/lib/reorder'
import { useShallow } from 'zustand/react/shallow'

const HomeElements = () => {
  const {
    homeChecklistDismissed,
    homeScreenElements,
    homeScreenElementsOrder,
    mileageTrackingEnabled,
    petPromptDismissed,
    routineEnabled,
    set,
  } = usePreferences(
    useShallow((s) => ({
      homeChecklistDismissed: s.homeChecklistDismissed,
      homeScreenElements: s.homeScreenElements,
      homeScreenElementsOrder: s.homeScreenElementsOrder,
      mileageTrackingEnabled: s.mileageTrackingEnabled,
      petPromptDismissed: s.petPromptDismissed,
      routineEnabled: s.routineEnabled,
      set: s.set,
    }))
  )
  const { showsTimer, hasAnnualGoal } = usePublisher()
  const buddiesAvailable = useBuddiesEnabled()
  const hasPet = usePet((s) => s.pet !== null)
  const { isTablet } = useDevice()

  const order = getEffectiveHomeScreenOrder(homeScreenElementsOrder)
  const visibleKeys = order.filter((key) =>
    isHomeSectionAvailable(key, {
      isTablet,
      hasAnnualGoal,
      showsTimer,
      mileageTrackingEnabled,
      buddiesAvailable,
    })
  )

  return (
    <GroupedListReorderSection
      title={i18n.t('sectionsVisibility')}
      footer={i18n.t('sectionsVisibility_description')}
      data={visibleKeys}
      keyExtractor={(key) => key}
      onMove={(from, to) => {
        const next = moveVisible(order, visibleKeys, from, to)
        if (next !== order) set({ homeScreenElementsOrder: [...next] })
      }}
    >
      {(key) => (
        <GroupedListSwitchRow
          label={homeSectionTitle(key)}
          info={
            key === 'approachingConversations'
              ? i18n.t('approachingConversations_description')
              : undefined
          }
          value={isHomeSectionShown(key, {
            homeScreenElements,
            homeChecklistDismissed,
            petPromptDismissed,
            hasPet,
            routineEnabled,
          })}
          onValueChange={(value) => setHomeSectionShown(key, value)}
        />
      )}
    </GroupedListReorderSection>
  )
}

const HomeExtras = () => {
  const { hideDonateHeart, hideSupporterNudge, set } = usePreferences(
    useShallow((s) => ({
      hideDonateHeart: s.hideDonateHeart,
      hideSupporterNudge: s.hideSupporterNudge,
      set: s.set,
    }))
  )

  return (
    <GroupedListSection>
      <GroupedListSwitchRow
        label={i18n.t('hideDonateHeart')}
        value={hideDonateHeart}
        onValueChange={(value) => set({ hideDonateHeart: value })}
      />
      <GroupedListSwitchRow
        label={i18n.t('hideSupporterNudge')}
        value={hideSupporterNudge}
        onValueChange={(value) => {
          analytics.capture('supporter_nudge_visibility_changed', {
            hidden: value,
            source: 'settings',
          })
          set({ hideSupporterNudge: value })
        }}
      />
    </GroupedListSection>
  )
}

const HomeScreenPreferencesSection = () => (
  <>
    <HomeElements />
    <HomeExtras />
  </>
)

export default HomeScreenPreferencesSection
