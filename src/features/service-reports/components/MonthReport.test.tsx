import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimeEntry } from '@/types/timeEntry'

const runtime = vi.hoisted(() => ({
  goalsByMonth: {} as Record<string, number>,
  serviceReports: {} as Record<number, Record<number, TimeEntry[]>>,
}))

vi.mock('react-native', () => ({
  View: 'View',
}))
vi.mock('lucide-react-native', () => ({
  ArrowLeftRight: 'ArrowLeftRight',
  Plus: 'Plus',
}))
vi.mock('@/components/ui/DirectionalIcon', () => ({
  ChevronForwardIcon: 'ChevronForwardIcon',
}))
vi.mock('@/components/ui/LucideIcon', () => ({ default: 'LucideIcon' }))
vi.mock('@/components/ui/MyText', () => ({ default: 'Text' }))
vi.mock('@/components/ui/Card', () => ({
  default: (props: { children?: React.ReactNode }) =>
    React.createElement('Card', props, props.children),
}))
vi.mock('@/components/ui/ActionButton', () => ({ default: 'ActionButton' }))
vi.mock('@/components/ui/Button', () => ({ default: 'Button' }))
vi.mock('@/components/ui/ContextMenu', () => ({
  default: (props: { children?: React.ReactNode }) =>
    React.createElement('ContextMenu', props, props.children),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/direction', () => ({
  alignText: () => 'right',
}))
vi.mock('@/lib/dates', () => ({
  formatMonthDayCompact: () => 'Oct 15',
  formatDisplay: () => 'October 2026',
}))
vi.mock('@/lib/minutes', () => ({
  formatMinutes: (m: number) => ({ formatted: `${m}m` }),
}))
vi.mock('@/lib/haptics', () => {
  const player = { heavy: vi.fn(), medium: vi.fn(), light: vi.fn() }
  return { default: { ...player, for: () => player } }
})
vi.mock('@/lib/celebrationCue', () => ({
  afterConfetti: () => () => {},
}))
vi.mock('@/providers/ConfettiProvider', () => ({
  FIREWORKS_AFTER_LOTTIE_BUFFER_MS: 0,
}))
vi.mock('@/stores/rewardStack', () => ({
  afterReward: () => () => {},
}))
vi.mock('react-native-reanimated', () => ({
  useSharedValue: (v: number) => ({ value: v }),
  useAnimatedStyle: () => ({}),
  withSequence: (v: number) => v,
  withTiming: (v: number) => v,
}))
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
  useFocusEffect: vi.fn(),
  useIsFocused: () => false,
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#ACCENT',
      accentAlt: '#ACCENT_ALT',
      text: '#TEXT',
      textAlt: '#TEXT_ALT',
      border: '#BORDER',
      backgroundLighter: '#BG',
      supporter: '#SUP',
      supporterTranslucent: '#SUP_T',
    },
    fonts: { bold: 'Bold', semiBold: 'SemiBold' },
    fontSize: () => 14,
  }),
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      overrideCreditLimit: false,
      customCreditLimitHours: 0,
      celebratedTiers: {},
      markTierCelebrated: vi.fn(),
      timeDisplayFormat: 'hoursMinutes',
    }),
}))
vi.mock('@/stores/serviceReport', () => ({
  default: () => ({ serviceReports: runtime.serviceReports }),
}))
vi.mock('@/stores/categories', () => ({
  default: () => ({ categories: [] }),
}))
vi.mock('@/hooks/useMonthlyGoal', () => ({
  default: ({ month, year }: { month: number; year: number }) => {
    const goal = runtime.goalsByMonth[`${year}-${month}`] ?? 0
    return {
      baseGoalHours: goal,
      effectiveGoalHours: goal,
      isOverridden: false,
    }
  },
}))
vi.mock('@/hooks/usePublisher', () => ({
  default: () => ({ type: 'regularAuxiliary' }),
}))
vi.mock('@/hooks/useScheduleStatus', () => ({
  default: () => ({ plannedMinutes: 0, differenceMinutes: 0 }),
}))
vi.mock('@/hooks/useFireworks', () => ({
  default: () => ({ fire: vi.fn() }),
}))
vi.mock('@/features/service-reports/hooks/useRollover', () => ({
  useRollover: () => ({ availablePending: [], excludedCreditMinutes: 0 }),
}))
vi.mock('@/features/service-reports/hooks/useReportSentState', () => ({
  default: () => ({ label: null }),
}))
vi.mock('@/features/service-reports/hooks/useMonthReportExport', () => ({
  default: () => ({ reportMenuItems: () => [] }),
}))
vi.mock('@/features/service-reports/hooks/useMonthStatus', () => ({
  default: () => ({ status: 'regularAuxiliary', isDifferent: false }),
}))
vi.mock('@/features/service-reports/stores/celebrationQueue', () => ({
  default: { getState: () => ({ consume: () => null }) },
}))
vi.mock(
  '@/features/service-reports/components/MonthServiceReportProgressBar',
  () => ({ default: 'MonthServiceReportProgressBar' })
)
vi.mock('@/features/service-reports/components/ViewReportButton', () => ({
  default: 'ViewReportButton',
}))
vi.mock('@/features/service-reports/components/ReportSentLabel', () => ({
  default: 'ReportSentLabel',
}))
vi.mock('@/features/service-reports/components/CategoriesSection', () => ({
  default: 'CategoriesSection',
}))
vi.mock('@/features/service-reports/components/CreditInfoSheet', () => ({
  default: 'CreditInfoSheet',
}))
vi.mock('@/features/service-reports/components/MonthStatusGoalSheets', () => ({
  default: 'MonthStatusGoalSheets',
}))
vi.mock('@/features/service-reports/components/MonthStatusGoalButton', () => ({
  default: 'MonthStatusGoalButton',
}))
vi.mock('@/features/service-reports/components/GoalProgressStats', () => ({
  default: (props: { metaTrailing?: React.ReactNode }) =>
    React.createElement('GoalProgressStats', props, props.metaTrailing),
}))

import MonthReport from '@/features/service-reports/components/MonthReport'

let renderer: ReactTestRenderer | null = null

const octReports: TimeEntry[] = [
  { id: 'oct-1', date: new Date(2026, 9, 10), hours: 35, minutes: 0 },
]
const sepReports: TimeEntry[] = [
  { id: 'sep-1', date: new Date(2026, 8, 10), hours: 10, minutes: 0 },
]

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 15, 12, 0, 0) })
  runtime.serviceReports = {
    2026: {
      8: sepReports,
      9: octReports,
    },
  }
  runtime.goalsByMonth = {
    '2026-9': 30,
    '2026-8': 0,
  }
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

describe('MonthReport bothMonthsMetGoal', () => {
  it('keeps vsLastMonthUp accented when previous month goal is 0', () => {
    act(() => {
      renderer = create(
        <MonthReport monthsReports={octReports} month={9} year={2026} />
      )
    })

    const momText = renderer!.root
      .findAllByType('Text' as React.ElementType)
      .find((node) => node.props.children === 'vsLastMonthUp')
    expect(momText?.props.style.color).toBe('#ACCENT')
  })

  it('dims vsLastMonthUp to neutral when both months had positive goals and met them', () => {
    runtime.goalsByMonth['2026-8'] = 10
    act(() => {
      renderer = create(
        <MonthReport monthsReports={octReports} month={9} year={2026} />
      )
    })

    const momText = renderer!.root
      .findAllByType('Text' as React.ElementType)
      .find((node) => node.props.children === 'vsLastMonthUp')
    expect(momText?.props.style.color).toBe('#TEXT_ALT')
  })
})
