import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  effectiveGoalHours: 0,
  loggedMinutes: 120,
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  Clock3: 'Clock3',
  X: 'X',
}))

vi.mock('@/components/ui/IconButton', () => ({ default: 'IconButton' }))
vi.mock('@/components/ui/LucideIcon', () => ({ default: 'LucideIcon' }))
vi.mock('@/components/ui/MyText', () => ({ default: 'Text' }))
vi.mock('@/components/ui/SimpleProgressBar', () => ({
  default: 'SimpleProgressBar',
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#0af',
      accentTranslucent: '#0af3',
      backgroundLighter: '#222',
      text: '#fff',
      textAlt: '#aaa',
    },
    fonts: { bold: 'Bold', semiBold: 'SemiBold' },
    fontSize: () => 14,
    numbers: { borderRadiusMd: 12 },
  }),
}))
vi.mock(
  '@/features/service-reports/components/ServiceReportInsightOverlay',
  () => ({
    default: (props: {
      content: (args: { close: () => void }) => React.ReactNode
      children?: React.ReactNode
    }) =>
      React.createElement(
        'ServiceReportInsightOverlay',
        props,
        props.content({ close: vi.fn() })
      ),
  })
)
vi.mock('@/features/service-reports/hooks/useThisMonthTotals', () => ({
  useThisMonthMinutes: () => runtime.loggedMinutes,
}))
vi.mock('@/hooks/useMonthlyGoal', () => ({
  default: () => ({ effectiveGoalHours: runtime.effectiveGoalHours }),
}))
vi.mock('@/hooks/useLocalDay', () => ({
  default: () => '2026-12-15',
}))
vi.mock('@/hooks/useProjectedTotal', () => ({
  default: () => ({
    projection: {
      loggedMinutes: runtime.loggedMinutes,
      projectedMinutes: runtime.loggedMinutes,
    },
  }),
}))
vi.mock('@/hooks/useScheduleStatus', () => ({
  default: () => ({}),
}))
vi.mock('@/hooks/useScheduleStatusPresentation', () => ({
  default: () => ({
    icon: 'Clock3',
    color: '#0af',
    title: 'onTrack',
    meta: '',
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/minutes', () => ({
  formatMinutesSpoken: (m: number) => `${m} minutes`,
  useFormattedMinutes: (m: number) => ({ formatted: `${m / 60}h` }),
}))
vi.mock('@/lib/recurrence', () => ({
  calculateMonthlyPlannedMinutesOptimized: () => 0,
}))
vi.mock('@/stores/serviceReport', () => ({
  default: (
    selector: (s: { dayPlans: never[]; recurringPlans: never[] }) => unknown
  ) => selector({ dayPlans: [], recurringPlans: [] }),
}))
vi.mock('@/lib/tracking', () => ({
  tracking: (n: number) => n,
}))
vi.mock('@/lib/dates', () => ({
  formatDisplay: () => 'December 2026',
}))

import ServiceReportTimeOverlay from '@/features/service-reports/components/ServiceReportTimeOverlay'

let renderer: ReactTestRenderer | null = null

const collectText = () =>
  renderer!.root.findAllByType('Text' as React.ElementType).map((node) => {
    const flatten = (children: unknown): string => {
      if (typeof children === 'string' || typeof children === 'number')
        return String(children)
      if (Array.isArray(children)) return children.map(flatten).join('')
      if (children && typeof children === 'object' && 'props' in children) {
        return flatten(
          (children as { props: { children?: unknown } }).props.children
        )
      }
      return ''
    }
    return flatten(node.props.children)
  })

beforeEach(() => {
  runtime.effectiveGoalHours = 0
  runtime.loggedMinutes = 120
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('ServiceReportTimeOverlay', () => {
  it('omits the goal denominator when goalMinutes is 0', () => {
    runtime.effectiveGoalHours = 0
    act(() => {
      renderer = create(
        <ServiceReportTimeOverlay>{null}</ServiceReportTimeOverlay>
      )
    })

    const texts = collectText()
    expect(texts).toContain('2h')
    expect(texts.some((t) => t.includes('/ 0h'))).toBe(false)
  })

  it('renders the goal denominator when goalMinutes is positive', () => {
    runtime.effectiveGoalHours = 30
    act(() => {
      renderer = create(
        <ServiceReportTimeOverlay>{null}</ServiceReportTimeOverlay>
      )
    })

    const texts = collectText()
    expect(texts.some((t) => t.includes('2h / 30h'))).toBe(true)
  })
})
