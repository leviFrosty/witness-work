import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimeEntry } from '@/types/timeEntry'

const runtime = vi.hoisted(() => ({
  showsTimeEntry: false,
  setHoursLogging: vi.fn(),
  sheetProps: null as null | {
    open: boolean
    onOpenChange: (open: boolean) => void
    onEnable: () => void
    onClosed?: () => void
  },
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  CalendarDays: 'CalendarDays',
  Clock: 'Clock',
  Plus: 'Plus',
}))

vi.mock('@/components/ui/LucideIcon', () => ({ default: 'LucideIcon' }))
vi.mock('@/components/ui/ScheduleSwatch', () => ({ default: 'ScheduleSwatch' }))
vi.mock('@/components/ui/MyText', () => ({ default: 'Text' }))
vi.mock('@/components/ui/layout/XView', () => ({ default: 'XView' }))
vi.mock('@/components/ui/Button', () => ({ default: 'Button' }))
vi.mock('@/components/ui/IconButton', () => ({ default: 'IconButton' }))
vi.mock('@/components/ui/Empty', () => ({
  default: (props: { title: string; action?: React.ReactNode }) =>
    React.createElement('Empty', props, props.action),
}))
vi.mock('@/components/PlanRow', () => ({
  default: 'PlanRow',
  getPlanItemStartTime: () => 0,
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { text: '#fff', textAlt: '#aaa', border: '#333' },
    fonts: { semiBold: 'SemiBold' },
    fontSize: () => 14,
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/hooks/usePublisher', () => ({
  default: () => ({ showsTimeEntry: runtime.showsTimeEntry }),
}))
vi.mock('@/stores/serviceReport', () => ({
  default: () => ({ dayPlans: [], recurringPlans: [] }),
}))
vi.mock('@/features/service-reports/components/DayHistoryHeader', () => ({
  default: 'DayHistoryHeader',
}))
vi.mock('@/features/service-reports/components/TimeReportRow', () => ({
  default: 'TimeReportRow',
}))
vi.mock('@/features/service-reports/components/TimeEntryForm', () => ({
  default: 'TimeEntryForm',
}))
vi.mock('@/features/service-reports/components/DayFormCard', () => ({
  default: (props: {
    testID: string
    open: boolean
    onOpenChange: (open: boolean) => void
    onExpand?: () => void
    children?: React.ReactNode
  }) =>
    React.createElement(
      'DayFormCard',
      props,
      props.open ? props.children : null
    ),
}))
vi.mock(
  '@/features/service-reports/components/EnableHoursLoggingSheet',
  () => ({
    default: (props: {
      open: boolean
      onOpenChange: (open: boolean) => void
      onEnable: () => void
      onClosed?: () => void
    }) => {
      runtime.sheetProps = props
      return React.createElement('EnableHoursLoggingSheet', props)
    },
  })
)
vi.mock('@/lib/hoursLogging', () => ({
  setHoursLogging: (...args: unknown[]) => runtime.setHoursLogging(...args),
}))

import DayHistoryView from '@/features/service-reports/components/DayHistoryView'

let renderer: ReactTestRenderer | null = null

const pastDay = new Date(2026, 11, 2, 12, 0, 0)

const renderView = (
  props: Partial<React.ComponentProps<typeof DayHistoryView>> = {}
) => {
  act(() => {
    renderer = create(
      <DayHistoryView
        date={pastDay}
        serviceReports={[]}
        onAddTime={vi.fn()}
        {...props}
      />
    )
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: new Date(2026, 11, 6, 12, 0, 0) })
  runtime.showsTimeEntry = false
  runtime.sheetProps = null
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

describe('DayHistoryView hours logging prompt', () => {
  it('keeps the inline Add Time card collapsed for a checkbox publisher and unfolds after enabling', () => {
    const onTimeFormOpenChange = vi.fn()
    renderView({ inlineForms: true, onTimeFormOpenChange })

    const timeCard = renderer!.root.findByProps({ testID: 'day-time-form' })
    expect(timeCard.props.open).toBe(false)
    expect(runtime.sheetProps?.open).toBe(false)

    act(() => timeCard.props.onOpenChange(true))
    expect(runtime.sheetProps?.open).toBe(true)
    expect(timeCard.props.open).toBe(false)
    expect(runtime.setHoursLogging).not.toHaveBeenCalled()

    act(() => {
      runtime.showsTimeEntry = true
      runtime.sheetProps!.onEnable()
      runtime.sheetProps!.onOpenChange(false)
    })
    expect(runtime.setHoursLogging).toHaveBeenCalledWith(true, 'day_sheet')
    expect(runtime.sheetProps?.open).toBe(false)

    act(() => runtime.sheetProps!.onClosed?.())
    expect(
      renderer!.root.findByProps({ testID: 'day-time-form' }).props.open
    ).toBe(true)
    expect(onTimeFormOpenChange).toHaveBeenLastCalledWith(true)
  })

  it('does not enable hours logging or open the form when dismissed', () => {
    renderView({ inlineForms: true })

    const timeCard = renderer!.root.findByProps({ testID: 'day-time-form' })
    act(() => timeCard.props.onOpenChange(true))
    expect(runtime.sheetProps?.open).toBe(true)

    act(() => {
      runtime.sheetProps!.onOpenChange(false)
      runtime.sheetProps!.onClosed?.()
    })

    expect(runtime.setHoursLogging).not.toHaveBeenCalled()
    expect(
      renderer!.root.findByProps({ testID: 'day-time-form' }).props.open
    ).toBe(false)
  })

  it('prompts on expand and navigates to Add Time after enabling', () => {
    const onExpandTime = vi.fn()
    renderView({ inlineForms: true, onExpandTime })

    const timeCard = renderer!.root.findByProps({ testID: 'day-time-form' })
    act(() => timeCard.props.onExpand())
    expect(runtime.sheetProps?.open).toBe(true)
    expect(onExpandTime).not.toHaveBeenCalled()

    act(() => {
      runtime.showsTimeEntry = true
      runtime.sheetProps!.onEnable()
      runtime.sheetProps!.onOpenChange(false)
      runtime.sheetProps!.onClosed?.()
    })

    expect(runtime.setHoursLogging).toHaveBeenCalledWith(true, 'day_sheet')
    expect(onExpandTime).toHaveBeenCalledWith({ date: pastDay.toISOString() })
  })

  it('prompts from the header + button when a day already has a report', () => {
    const onAddTime = vi.fn()
    const report: TimeEntry = {
      id: 'r1',
      date: pastDay,
      hours: 0,
      minutes: 0,
    }
    renderView({ serviceReports: [report], onAddTime })

    const addButton = renderer!.root.findByProps({ testID: 'day-add-time' })
    act(() => addButton.props.onPress())
    expect(runtime.sheetProps?.open).toBe(true)
    expect(onAddTime).not.toHaveBeenCalled()

    act(() => {
      runtime.showsTimeEntry = true
      runtime.sheetProps!.onEnable()
      runtime.sheetProps!.onOpenChange(false)
      runtime.sheetProps!.onClosed?.()
    })

    expect(runtime.setHoursLogging).toHaveBeenCalledWith(true, 'day_sheet')
    expect(onAddTime).toHaveBeenCalledTimes(1)
  })

  it('shows the empty Add Time action in inspector mode and prompts before adding', () => {
    const onAddTime = vi.fn()
    renderView({ inlineForms: false, onAddTime })

    const addButton = renderer!.root.findByProps({ testID: 'day-add-time' })
    act(() => addButton.props.onPress())
    expect(runtime.sheetProps?.open).toBe(true)
    expect(onAddTime).not.toHaveBeenCalled()

    act(() => {
      runtime.showsTimeEntry = true
      runtime.sheetProps!.onEnable()
      runtime.sheetProps!.onOpenChange(false)
      runtime.sheetProps!.onClosed?.()
    })

    expect(runtime.setHoursLogging).toHaveBeenCalledWith(true, 'day_sheet')
    expect(onAddTime).toHaveBeenCalledTimes(1)
  })

  it('unfolds past days directly with no prompt when hours logging is already enabled', () => {
    runtime.showsTimeEntry = true
    const onAddTime = vi.fn()
    renderView({ inlineForms: true, onAddTime })

    const timeCard = renderer!.root.findByProps({ testID: 'day-time-form' })
    expect(timeCard.props.open).toBe(true)
    expect(runtime.sheetProps?.open).toBe(false)
  })
})
