import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockRootNavigate = vi.fn()

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios },
  StyleSheet: { absoluteFill: {} },
  View: 'View',
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  FileText: 'FileText',
  Plus: 'Plus',
}))
vi.mock('@/components/ui/DirectionalIcon', () => ({
  ChevronBackwardIcon: 'ChevronBackwardIcon',
  ChevronForwardIcon: 'ChevronForwardIcon',
}))
vi.mock('@/components/ui/BlurView', () => ({
  BlurView: 'BlurView',
}))
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockRootNavigate }),
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#0a84ff',
      background: '#121212',
      text: '#ffffff',
      textAlt: '#999999',
    },
    fonts: { medium: 'Inter-Medium', semiBold: 'Inter-SemiBold' },
    fontSize: () => 16,
  }),
}))
vi.mock('@/hooks/useAdaptiveLayout', () => ({
  default: () => ({ isWide: false }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/components/RootHeader', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('RootHeader', props, props.actions as React.ReactNode),
}))
vi.mock('@/components/ui/ScrollAwayHeader', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('ScrollAwayHeader', null, children),
}))
vi.mock('@/hooks/useHideBarsOnScroll', () => ({
  default: () => ({ hidden: false, scrollProps: {} }),
}))
vi.mock('@/components/ui/HeaderPillButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('HeaderPillButton', props),
}))
vi.mock('@/features/progress/components/MilestoneAdjustSheet', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MilestoneAdjustSheet', props),
}))
vi.mock('@/components/ui/Badge', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Badge', props),
}))
vi.mock('@/components/ui/Button', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Button', props),
}))
vi.mock('@/components/ui/LucideIcon', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('LucideIcon', props),
}))
vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))
vi.mock('@/components/ui/layout/XView', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('XView', props),
}))
vi.mock('@/components/ui/SegmentedControl', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('SegmentedControl', props),
}))
vi.mock('@/features/progress/components/ProgressMonthTab', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ProgressMonthTab', props),
  useDaysBeside: () => false,
}))
vi.mock('@/features/progress/components/ProgressYearTab', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ProgressYearTab', props),
}))
vi.mock('@/features/progress/components/ProgressAllTimeTab', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ProgressAllTimeTab', props),
}))
vi.mock(
  '@/features/service-reports/components/OnboardingBackfillBanner',
  () => ({
    default: () => React.createElement('OnboardingBackfillBanner'),
  })
)
vi.mock('@/features/service-reports/hooks/useReportSentState', () => ({
  default: () => ({ label: null }),
}))
vi.mock('@/features/service-reports/hooks/useRolloverPrompt', () => ({
  default: () => undefined,
}))
vi.mock('@/features/progress/hooks/useProgressCardEditing', () => ({
  default: () => ({
    editing: false,
    start: vi.fn(),
    finish: vi.fn(),
    adding: false,
    setAdding: vi.fn(),
  }),
}))
vi.mock('@/lib/dates', () => ({
  formatDisplay: () => 'Display Date',
}))
vi.mock('@/components/ui/layout/pageLayout', () => ({
  pageFrameInset: {},
}))

import ProgressScreen from '@/features/progress/screens/ProgressScreen'
import ProgressAllTimeTab from '@/features/progress/components/ProgressAllTimeTab'
import ProgressMonthTab from '@/features/progress/components/ProgressMonthTab'
import ProgressYearTab from '@/features/progress/components/ProgressYearTab'
import SegmentedControl from '@/components/ui/SegmentedControl'

const makeProps = (params?: {
  month?: number
  year?: number
  tab?: 'month' | 'year' | 'allTime'
}) =>
  ({
    route: { key: 'Progress', name: 'Progress', params },
    navigation: { setOptions: vi.fn() },
  }) as unknown as React.ComponentProps<typeof ProgressScreen>

describe('ProgressScreen onYearPress', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    mockRootNavigate.mockReset()
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    vi.useRealTimers()
  })

  it('opens the tapped past service year when the current month is Sep–Dec', () => {
    vi.setSystemTime(new Date(2026, 9, 15))

    act(() => {
      renderer = create(<ProgressScreen {...makeProps({ tab: 'allTime' })} />)
    })

    const allTimeTab = renderer!.root.findByType(ProgressAllTimeTab)
    act(() => {
      allTimeTab.props.onYearPress(2025)
    })

    const yearTab = renderer!.root.findByType(ProgressYearTab)
    expect(yearTab.props.year).toBe(2025)

    const control = renderer!.root.findByType(SegmentedControl)
    act(() => {
      control.props.onChange('month')
    })

    const monthTab = renderer!.root.findByType(ProgressMonthTab)
    expect(monthTab.props.month).toBe(7)
    expect(monthTab.props.year).toBe(2025)
  })

  it('opens the current service year cleanly from All-Time during Sep–Dec', () => {
    vi.setSystemTime(new Date(2026, 11, 20))

    act(() => {
      renderer = create(<ProgressScreen {...makeProps({ tab: 'allTime' })} />)
    })

    act(() => {
      renderer!.root.findByType(ProgressAllTimeTab).props.onYearPress(2025)
    })
    expect(renderer!.root.findByType(ProgressYearTab).props.year).toBe(2025)

    act(() => {
      renderer!.root.findByType(SegmentedControl).props.onChange('allTime')
    })
    act(() => {
      renderer!.root.findByType(ProgressAllTimeTab).props.onYearPress(2027)
    })
    expect(renderer!.root.findByType(ProgressYearTab).props.year).toBe(2027)

    act(() => {
      renderer!.root.findByType(SegmentedControl).props.onChange('month')
    })
    const monthTab = renderer!.root.findByType(ProgressMonthTab)
    expect(monthTab.props.month).toBe(11)
    expect(monthTab.props.year).toBe(2026)
  })

  it('keeps the selected month when tapping the already-active service year in Sep–Dec', () => {
    vi.setSystemTime(new Date(2026, 10, 5))

    act(() => {
      renderer = create(
        <ProgressScreen
          {...makeProps({ month: 8, year: 2024, tab: 'allTime' })}
        />
      )
    })

    act(() => {
      renderer!.root.findByType(ProgressAllTimeTab).props.onYearPress(2025)
    })
    expect(renderer!.root.findByType(ProgressYearTab).props.year).toBe(2025)

    act(() => {
      renderer!.root.findByType(SegmentedControl).props.onChange('month')
    })
    const monthTab = renderer!.root.findByType(ProgressMonthTab)
    expect(monthTab.props.month).toBe(8)
    expect(monthTab.props.year).toBe(2024)
  })

  it('opens the tapped service year regardless of which calendar month (Jan–Dec) is active', () => {
    vi.setSystemTime(new Date(2026, 2, 10))

    for (let month = 0; month < 12; month++) {
      act(() => {
        renderer = create(
          <ProgressScreen
            {...makeProps({ month, year: 2026, tab: 'allTime' })}
          />
        )
      })

      act(() => {
        renderer!.root.findByType(ProgressAllTimeTab).props.onYearPress(2025)
      })
      expect(renderer!.root.findByType(ProgressYearTab).props.year).toBe(2025)

      act(() => renderer?.unmount())
      renderer = null
    }
  })
})
