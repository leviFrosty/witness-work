import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimeEntriesByYear } from '@/types/timeEntry'

const runtime = vi.hoisted(() => ({
  installedOn: new Date(2026, 2, 28, 23, 0, 0),
  serviceReports: {} as TimeEntriesByYear,
  showsYearTabs: true,
  navigate: vi.fn(),
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  Check: 'CheckIcon',
  Minus: 'MinusIcon',
  X: 'XIcon',
}))

vi.mock('@shopify/flash-list', () => ({
  FlashList: <T,>({
    data,
    renderItem,
    keyExtractor,
  }: {
    data: T[]
    renderItem: (info: { item: T; index: number }) => React.ReactNode
    keyExtractor?: (item: T, index: number) => string
  }) =>
    React.createElement(
      'FlashList',
      null,
      data.map((item, index) =>
        React.createElement(
          React.Fragment,
          { key: keyExtractor ? keyExtractor(item, index) : String(index) },
          renderItem({ item, index })
        )
      )
    ),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      text: '#text',
      textInverse: '#textInverse',
      textAlt: '#textAlt',
      backgroundLighter: '#bgLighter',
      accent: '#accent',
      error: '#error',
    },
    numbers: {
      borderRadiusSm: 6,
    },
  }),
}))

vi.mock('@/components/ui/MyText', () => ({
  default: (props: { children?: React.ReactNode; style?: unknown }) =>
    React.createElement('Text', props, props.children),
}))

vi.mock('@/components/ui/Button', () => ({
  default: (props: {
    children?: React.ReactNode
    onPress?: () => void
    style?: unknown
  }) => React.createElement('Button', props, props.children),
}))

vi.mock('@/components/ui/IconButton', () => ({
  default: (props: { icon?: unknown; iconStyle?: unknown }) =>
    React.createElement('IconButton', props),
}))

vi.mock('@/stores/preferences', () => ({
  usePreferences: (selector: (state: { installedOn: Date }) => unknown) =>
    selector({ installedOn: runtime.installedOn }),
}))

vi.mock('@/stores/serviceReport', () => ({
  default: () => ({ serviceReports: runtime.serviceReports }),
}))

vi.mock('@/hooks/usePublisher', () => ({
  default: () => ({ showsYearTabs: runtime.showsYearTabs }),
}))

vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: runtime.navigate }),
}))

import MonthlyRoutine, {
  getMonthRoutineState,
} from '@/features/profile/components/MonthlyRoutine'

describe('getMonthRoutineState', () => {
  it('does not classify the install month as pre-install when viewed on an earlier day of the next month', () => {
    const state = getMonthRoutineState({
      month: 2,
      year: 2026,
      installedOn: new Date(2026, 2, 28, 23, 0, 0),
      shared: false,
      now: new Date(2026, 3, 2, 9, 0, 0),
    })

    expect(state).toEqual({
      isCurrentMonth: false,
      monthHasPassed: true,
      monthInFuture: false,
      monthWasBeforeInstalled: false,
      didNotGoOutInService: true,
      hasNotGoneOutTheCurrentMonth: false,
    })
  })

  it('classifies months strictly before the install month as pre-install', () => {
    const state = getMonthRoutineState({
      month: 1,
      year: 2026,
      installedOn: new Date(2026, 2, 28, 23, 0, 0),
      shared: false,
      now: new Date(2026, 3, 2, 9, 0, 0),
    })

    expect(state.monthHasPassed).toBe(true)
    expect(state.monthWasBeforeInstalled).toBe(true)
    expect(state.didNotGoOutInService).toBe(true)
  })

  it('never marks the current month as past or future regardless of time of month', () => {
    const startOfMonth = getMonthRoutineState({
      month: 3,
      year: 2026,
      installedOn: new Date(2026, 2, 15),
      shared: false,
      now: new Date(2026, 3, 1, 0, 0, 0, 0),
    })
    const endOfMonth = getMonthRoutineState({
      month: 3,
      year: 2026,
      installedOn: new Date(2026, 2, 15),
      shared: false,
      now: new Date(2026, 3, 30, 23, 59, 59, 999),
    })

    for (const state of [startOfMonth, endOfMonth]) {
      expect(state.isCurrentMonth).toBe(true)
      expect(state.monthHasPassed).toBe(false)
      expect(state.monthInFuture).toBe(false)
      expect(state.didNotGoOutInService).toBe(false)
      expect(state.hasNotGoneOutTheCurrentMonth).toBe(true)
    }
  })

  it('handles year boundaries for install month and future months', () => {
    const installMonth = getMonthRoutineState({
      month: 11,
      year: 2025,
      installedOn: new Date(2025, 11, 28, 22, 0, 0),
      shared: false,
      now: new Date(2026, 0, 2, 8, 0, 0),
    })
    const beforeInstall = getMonthRoutineState({
      month: 10,
      year: 2025,
      installedOn: new Date(2025, 11, 28, 22, 0, 0),
      shared: false,
      now: new Date(2026, 0, 2, 8, 0, 0),
    })
    const nextYearSameMonth = getMonthRoutineState({
      month: 0,
      year: 2027,
      installedOn: new Date(2025, 11, 28, 22, 0, 0),
      shared: false,
      now: new Date(2026, 0, 2, 8, 0, 0),
    })

    expect(installMonth.monthWasBeforeInstalled).toBe(false)
    expect(installMonth.monthHasPassed).toBe(true)
    expect(beforeInstall.monthWasBeforeInstalled).toBe(true)
    expect(nextYearSameMonth.isCurrentMonth).toBe(false)
    expect(nextYearSameMonth.monthInFuture).toBe(true)
  })
})

describe('MonthlyRoutine', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 3, 2, 9, 0, 0))
    runtime.installedOn = new Date(2026, 2, 28, 23, 0, 0)
    runtime.serviceReports = {}
    runtime.showsYearTabs = true
    runtime.navigate.mockReset()
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    vi.useRealTimers()
  })

  it('renders XIcon in error color for an unlogged install month and MinusIcon for prior months', () => {
    act(() => {
      renderer = create(<MonthlyRoutine />)
    })

    const buttons = renderer!.root.findAllByType('Button' as never)
    const byLabel = new Map(
      buttons.map((button) => {
        const label = String(button.findByType('Text' as never).props.children)
        const iconButton = button.findByType('IconButton' as never)
        return [
          label,
          {
            icon: iconButton.props.icon,
            color: iconButton.props.iconStyle.color,
          },
        ]
      })
    )

    expect(byLabel.get('Mar')).toEqual({ icon: 'XIcon', color: '#error' })
    expect(byLabel.get('Feb')).toEqual({ icon: 'MinusIcon', color: '#textAlt' })
    expect(byLabel.get('Apr')).toEqual({ icon: 'CheckIcon', color: '#textAlt' })
    expect(byLabel.get('May')).toEqual({ icon: 'CheckIcon', color: '#textAlt' })
  })
})
