import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.0.0' } },
}))
vi.mock('expo-device', () => ({
  DeviceType: { TABLET: 2 },
  deviceType: 1,
  osName: 'iOS',
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US' }],
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (k: string) => k },
}))

import {
  homeSectionTitle,
  isHomeSectionAvailable,
  moveHomeSection,
} from '@/lib/homeSections'
import {
  hideHomeSection,
  isHomeSectionOn,
  isHomeSectionShown,
  moveHomeSectionTo,
  showHomeSection,
  stageHomeSections,
} from '@/lib/homeSections'
import usePet from '@/stores/pet'
import {
  DEFAULT_HOME_SCREEN_ELEMENTS_ORDER,
  getEffectiveHomeScreenOrder,
  type HomeScreenElementKey,
  PREFERENCE_DEFAULTS,
  usePreferences,
} from '@/stores/preferences'
import { resetToasts, useToasts } from '@/stores/toasts'

const phone = {
  isTablet: false,
  hasAnnualGoal: true,
  showsTimer: true,
  mileageTrackingEnabled: true,
  buddiesAvailable: true,
}

describe('Home sections', () => {
  beforeEach(() => {
    usePreferences.setState({ ...PREFERENCE_DEFAULTS })
    resetToasts()
  })

  it('offers only the sections this User and device can show', () => {
    expect(isHomeSectionAvailable('tabletServiceYearSummary', phone)).toBe(
      false
    )
    expect(
      isHomeSectionAvailable('tabletServiceYearSummary', {
        ...phone,
        isTablet: true,
      })
    ).toBe(true)
    expect(
      isHomeSectionAvailable('timer', { ...phone, showsTimer: false })
    ).toBe(false)
    expect(
      isHomeSectionAvailable('mileage', {
        ...phone,
        mileageTrackingEnabled: undefined,
      })
    ).toBe(true)
    expect(
      isHomeSectionAvailable('mileage', {
        ...phone,
        mileageTrackingEnabled: false,
      })
    ).toBe(false)
    expect(isHomeSectionAvailable('thisWeek', phone)).toBe(true)
    expect(isHomeSectionAvailable('together', phone)).toBe(true)
    expect(
      isHomeSectionAvailable('together', { ...phone, buddiesAvailable: false })
    ).toBe(false)
  })

  it('always offers Territories', () => {
    expect(isHomeSectionAvailable('territories', phone)).toBe(true)
  })

  it('puts Territories after follow-ups in an order saved before it existed', () => {
    const saved = DEFAULT_HOME_SCREEN_ELEMENTS_ORDER.filter(
      (key) => key !== 'territories' && key !== 'checklist'
    ).reverse()
    const order = getEffectiveHomeScreenOrder(saved)
    expect(order.indexOf('territories')).toBe(
      order.indexOf('approachingConversations') + 1
    )
  })

  it('always offers Quick Actions, whatever the device can do', () => {
    expect(isHomeSectionAvailable('quickActions', phone)).toBe(true)
    expect(
      isHomeSectionAvailable('quickActions', {
        isTablet: true,
        hasAnnualGoal: false,
        showsTimer: false,
        mileageTrackingEnabled: false,
        buddiesAvailable: false,
      })
    ).toBe(true)
  })

  it('names every section', () => {
    expect(homeSectionTitle('quickActions')).toBe('quickActions_sectionTitle')
    for (const key of DEFAULT_HOME_SCREEN_ELEMENTS_ORDER)
      expect(homeSectionTitle(key)).toBeTruthy()
  })

  it('moves a section to where it was dropped', () => {
    expect(
      moveHomeSection(
        ['serviceReport', 'thisWeek', 'timer'],
        'timer',
        'serviceReport'
      )
    ).toEqual(['timer', 'serviceReport', 'thisWeek'])
    expect(
      moveHomeSection(
        ['serviceReport', 'thisWeek'],
        'serviceReport',
        'thisWeek'
      )
    ).toEqual(['thisWeek', 'serviceReport'])
  })

  it('saves a drag to the stored order', () => {
    moveHomeSectionTo('didYouKnow', 'checklist')
    expect(
      getEffectiveHomeScreenOrder(
        usePreferences.getState().homeScreenElementsOrder
      )[0]
    ).toBe('didYouKnow')
  })

  it('hides a section with an Undo that shows it again', () => {
    hideHomeSection('timer')
    expect(usePreferences.getState().homeScreenElements.timer).toBe(false)
    const [shown] = useToasts.getState().toasts
    expect(shown?.intent).toBe('undo')
    expect(shown?.title).toBe('homeEdit.removed')
    shown?.action?.onPress()
    expect(usePreferences.getState().homeScreenElements.timer).toBe(true)
  })

  it('shows a hidden section again at the top', () => {
    hideHomeSection('timer')
    showHomeSection('timer')
    const { homeScreenElements, homeScreenElementsOrder } =
      usePreferences.getState()
    expect(homeScreenElements.timer).toBe(true)
    expect(getEffectiveHomeScreenOrder(homeScreenElementsOrder)).toEqual([
      'timer',
      ...DEFAULT_HOME_SCREEN_ELEMENTS_ORDER.filter((k) => k !== 'timer'),
    ])
  })

  describe('Get started checklist', () => {
    const shown = () =>
      isHomeSectionShown('checklist', {
        ...usePreferences.getState(),
        hasPet: false,
      })

    it('shows until the User hides it', () => {
      expect(shown()).toBe(true)
      usePreferences.setState({ homeChecklistDismissed: true })
      expect(shown()).toBe(false)
    })

    it('hides with an Undo through the checklist flag', () => {
      hideHomeSection('checklist')
      expect(usePreferences.getState().homeChecklistDismissed).toBe(true)
      expect(usePreferences.getState().homeScreenElements).not.toHaveProperty(
        'checklist'
      )
      useToasts.getState().toasts[0]?.action?.onPress()
      expect(usePreferences.getState().homeChecklistDismissed).toBe(false)
    })

    it('comes back at the top when added again', () => {
      usePreferences.setState({ homeChecklistDismissed: true })
      moveHomeSectionTo('checklist', 'territories')
      showHomeSection('checklist')
      expect(shown()).toBe(true)
      expect(
        getEffectiveHomeScreenOrder(
          usePreferences.getState().homeScreenElementsOrder
        )[0]
      ).toBe('checklist')
    })
  })

  describe('Together', () => {
    const shown = (
      homeScreenElements: Partial<
        Record<HomeScreenElementKey, boolean>
      > = usePreferences.getState().homeScreenElements
    ) =>
      isHomeSectionShown('together', {
        homeScreenElements,
        homeChecklistDismissed: false,
        petPromptDismissed: false,
        hasPet: false,
      })

    it('waits for the User to add it', () => {
      expect(shown()).toBe(false)

      expect(shown({ serviceReport: true })).toBe(false)
      expect(isHomeSectionOn('timer', { serviceReport: true }, false)).toBe(
        true
      )
    })

    it('shows at the top once added', () => {
      showHomeSection('together')
      expect(shown()).toBe(true)
      expect(
        getEffectiveHomeScreenOrder(
          usePreferences.getState().homeScreenElementsOrder
        )[0]
      ).toBe('together')
    })
  })

  describe('Pet before a companion', () => {
    const shown = () =>
      isHomeSectionShown('pet', {
        ...usePreferences.getState(),
        hasPet: usePet.getState().pet !== null,
      })

    it('counts the offer answered Not now as hidden', () => {
      expect(shown()).toBe(true)
      usePreferences.setState({ petPromptDismissed: true })
      expect(shown()).toBe(false)
    })

    it('brings the offer back when Pet is shown again', () => {
      usePreferences.setState({ petPromptDismissed: true })
      showHomeSection('pet')
      expect(usePreferences.getState().petPromptDismissed).toBe(false)
      expect(shown()).toBe(true)
    })

    it('leaves Not now alone with a companion', () => {
      usePet
        .getState()
        .adopt({ species: 'lamb', coat: 'default', today: '2026-10-18' })
      usePreferences.setState({ petPromptDismissed: true })
      expect(shown()).toBe(true)
      showHomeSection('pet')
      expect(usePreferences.getState().petPromptDismissed).toBe(true)
      usePet.getState()._WARNING_forceDeletePet()
    })
  })

  describe('stageHomeSections', () => {
    const sample: HomeScreenElementKey[] = [
      'checklist',
      'serviceReport',
      'routine',
      'pet',
      'quickActions',
      'thisWeek',
      'mileage',
      'timer',
      'didYouKnow',
    ]

    it('suppresses unanswered setup prompts while the checklist is incomplete', () => {
      expect(
        stageHomeSections(sample, {
          checklistIncomplete: true,
          routinePrompt: true,
          petPrompt: true,
          mileagePrompt: true,
        })
      ).toEqual([
        'checklist',
        'serviceReport',
        'quickActions',
        'thisWeek',
        'timer',
        'didYouKnow',
      ])
    })

    it('stages at most one unanswered prompt below core ministry and above Did You Know', () => {
      expect(
        stageHomeSections(sample, {
          checklistIncomplete: false,
          routinePrompt: true,
          petPrompt: true,
          mileagePrompt: true,
        })
      ).toEqual([
        'checklist',
        'serviceReport',
        'quickActions',
        'thisWeek',
        'timer',
        'routine',
        'didYouKnow',
      ])

      expect(
        stageHomeSections(
          sample.filter((k) => k !== 'routine'),
          {
            checklistIncomplete: false,
            routinePrompt: false,
            petPrompt: true,
            mileagePrompt: true,
          }
        )
      ).toEqual([
        'checklist',
        'serviceReport',
        'quickActions',
        'thisWeek',
        'timer',
        'pet',
        'didYouKnow',
      ])
    })

    it('keeps enabled optional sections in place and preserves stored order while editing', () => {
      expect(
        stageHomeSections(sample, {
          checklistIncomplete: false,
          routinePrompt: false,
          petPrompt: true,
          mileagePrompt: true,
        })
      ).toEqual([
        'checklist',
        'serviceReport',
        'routine',
        'quickActions',
        'thisWeek',
        'timer',
        'pet',
        'didYouKnow',
      ])

      expect(
        stageHomeSections(sample, {
          editing: true,
          checklistIncomplete: true,
          routinePrompt: true,
          petPrompt: true,
          mileagePrompt: true,
        })
      ).toEqual(sample)
    })
  })
})
