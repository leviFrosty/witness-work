import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AuxiliaryGoal,
  AuxiliaryMonth,
} from '@/features/service-reports/hooks/useAuxiliaryMonths'

const runtime = vi.hoisted(() => ({
  setAuxiliary: vi.fn(),
  months: [
    {
      target: { month: 11, year: 2026 },
      status: 'publisher',
      isAuxiliary: false,
    },
    {
      target: { month: 0, year: 2027 },
      status: 'publisher',
      isAuxiliary: false,
    },
  ] as [AuxiliaryMonth, AuxiliaryMonth],
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('@/components/ui/Sheet', () => ({
  default: (props: { open: boolean; children?: React.ReactNode }) =>
    props.open ? React.createElement('Sheet', props, props.children) : null,
}))
vi.mock('@/components/ui/ActionButton', () => ({ default: 'ActionButton' }))
vi.mock('@/components/ui/Button', () => ({ default: 'Button' }))
vi.mock('@/components/ui/MyText', () => ({ default: 'Text' }))
vi.mock('@/components/ui/SegmentedControl', () => ({
  default: 'SegmentedControl',
}))
vi.mock('@/components/ui/inputs/InputLayout', () => ({
  inputLayout: { horizontalPadding: 16, contentMaxWidth: 500 },
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { background: '#000', text: '#fff', textAlt: '#aaa' },
    fonts: { semiBold: 'SemiBold' },
    fontSize: () => 14,
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: (
    selector: (s: { publisherHours: { regularAuxiliary: number } }) => unknown
  ) => selector({ publisherHours: { regularAuxiliary: 30 } }),
}))
vi.mock('@/features/service-reports/hooks/useAuxiliaryMonths', () => ({
  default: () => ({
    months: runtime.months,
    setAuxiliary: runtime.setAuxiliary,
  }),
}))

import AuxiliaryMonthSheet from '@/features/service-reports/components/AuxiliaryMonthSheet'

let renderer: ReactTestRenderer | null = null

const getGoalControl = () => {
  const controls = renderer!.root.findAllByType(
    'SegmentedControl' as React.ElementType
  )
  return controls[1]
}

beforeEach(() => {
  vi.clearAllMocks()
  runtime.months = [
    {
      target: { month: 11, year: 2026 },
      offset: 0,
      status: 'publisher',
      isAuxiliary: false,
    },
    {
      target: { month: 0, year: 2027 },
      offset: 1,
      status: 'publisher',
      isAuxiliary: false,
    },
  ]
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('AuxiliaryMonthSheet', () => {
  it('resets discarded goal selection when reopened without saving', () => {
    const onOpenChange = vi.fn()
    act(() => {
      renderer = create(
        <AuxiliaryMonthSheet
          open={false}
          onOpenChange={onOpenChange}
          source='settings'
        />
      )
    })

    act(() => {
      renderer!.update(
        <AuxiliaryMonthSheet
          open={true}
          onOpenChange={onOpenChange}
          source='settings'
        />
      )
    })

    expect(getGoalControl().props.value).toBe('regularAuxiliary')

    act(() => {
      getGoalControl().props.onChange(
        'regularAuxiliaryReduced' as AuxiliaryGoal
      )
    })
    expect(getGoalControl().props.value).toBe('regularAuxiliaryReduced')

    act(() => {
      renderer!.update(
        <AuxiliaryMonthSheet
          open={false}
          onOpenChange={onOpenChange}
          source='settings'
        />
      )
    })

    act(() => {
      renderer!.update(
        <AuxiliaryMonthSheet
          open={true}
          onOpenChange={onOpenChange}
          source='settings'
        />
      )
    })

    expect(getGoalControl().props.value).toBe('regularAuxiliary')
  })

  it('restores reduced auxiliary goal when reopening after discarding regular selection', () => {
    runtime.months[0] = {
      target: { month: 11, year: 2026 },
      offset: 0,
      status: 'regularAuxiliaryReduced',
      isAuxiliary: true,
    }
    const onOpenChange = vi.fn()

    act(() => {
      renderer = create(
        <AuxiliaryMonthSheet
          open={true}
          onOpenChange={onOpenChange}
          source='settings'
        />
      )
    })
    expect(getGoalControl().props.value).toBe('regularAuxiliaryReduced')

    act(() => {
      getGoalControl().props.onChange('regularAuxiliary' as AuxiliaryGoal)
    })
    expect(getGoalControl().props.value).toBe('regularAuxiliary')

    act(() => {
      renderer!.update(
        <AuxiliaryMonthSheet
          open={false}
          onOpenChange={onOpenChange}
          source='settings'
        />
      )
    })

    act(() => {
      renderer!.update(
        <AuxiliaryMonthSheet
          open={true}
          onOpenChange={onOpenChange}
          source='settings'
        />
      )
    })

    expect(getGoalControl().props.value).toBe('regularAuxiliaryReduced')
  })
})
