import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const state = vi.hoisted(() => ({
  milestoneOverrides: null as number[] | null,
  annualGoalHours: 600,
  setMilestoneOverrides: vi.fn(),
  resetMilestoneOverrides: vi.fn(),
  confirmDestructive: vi.fn(),
  navigate: vi.fn(),
}))

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Pressable: 'Pressable',
  StyleSheet: {
    create: <T,>(styles: T) => styles,
  },
  View: 'View',
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  Lock: 'Lock',
  Minus: 'Minus',
  Plus: 'Plus',
  X: 'X',
}))
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}))
vi.mock('@/components/ui/LucideIcon', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('LucideIcon', props),
}))
vi.mock('@/components/ui/PointerHover', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  HoverTint: (props: Record<string, unknown>) =>
    React.createElement('HoverTint', props),
}))
vi.mock('@/components/ui/Sheet', () => {
  const Sheet = ({
    open,
    children,
  }: {
    open: boolean
    children?: React.ReactNode
  }) => (open ? React.createElement('Sheet', { open }, children) : null)
  Sheet.ScrollView = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('SheetScrollView', null, children)
  return { default: Sheet }
})
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#0a84ff',
      background: '#000000',
      backgroundLighter: '#111111',
      border: '#333333',
      card: '#1c1c1e',
      text: '#ffffff',
      textAlt: '#999999',
      textInverse: '#000000',
    },
    fonts: { semiBold: 'Inter-SemiBold' },
    fontSize: () => 16,
    numbers: { borderRadiusSm: 8, borderRadiusMd: 12 },
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      milestoneOverrides: state.milestoneOverrides,
      setMilestoneOverrides: state.setMilestoneOverrides,
      resetMilestoneOverrides: state.resetMilestoneOverrides,
      overrideCreditLimit: false,
      customCreditLimitHours: 55,
    }),
}))
vi.mock('@/stores/serviceReport', () => ({
  default: () => ({ serviceReports: {} }),
}))
vi.mock('@/lib/serviceReport', () => ({
  getTotalMinutesForServiceYear: () => 0,
}))
vi.mock('@/lib/serviceYear', () => ({
  getServiceYearFromDate: () => 2026,
  getServiceYearReports: () => [],
}))
vi.mock('@/lib/minutes', () => ({
  useFormattedMinutes: (minutes: number) => ({ formatted: `${minutes}m` }),
}))
vi.mock('@/lib/confirmDestructive', () => ({
  default: (...args: unknown[]) => state.confirmDestructive(...args),
}))
vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))
vi.mock('@/components/ui/TextInput', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('TextInput', props),
}))
vi.mock('@/components/ui/Button', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Button', props),
}))
vi.mock('@/components/ui/IconButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('IconButton', props),
}))
vi.mock('@/components/ui/touchTarget', () => ({
  touchTargetFrame: () => ({}),
}))
vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ActionButton', props),
}))
vi.mock('@/components/MilestoneProgressBar', () => ({
  MilestoneProgressBarPreview: (props: Record<string, unknown>) =>
    React.createElement('MilestoneProgressBarPreview', props),
}))
vi.mock('@/hooks/usePublisher', () => ({
  default: () => ({
    type: 'regularPioneer',
    annualGoalHours: state.annualGoalHours,
  }),
}))
vi.mock('@/hooks/useRoleForMonth', () => ({
  default: () => () => 'regularPioneer',
}))
vi.mock('@/lib/tracking', () => ({
  tracking: (v: number) => v,
}))

import MilestoneAdjustSheet, {
  resolveDraftWithBuffers,
} from '@/features/progress/components/MilestoneAdjustSheet'

describe('MilestoneAdjustSheet', () => {
  let renderer: ReactTestRenderer | null = null

  beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  })

  beforeEach(() => {
    state.milestoneOverrides = null
    state.annualGoalHours = 600
    state.setMilestoneOverrides.mockReset()
    state.resetMilestoneOverrides.mockReset()
    state.confirmDestructive.mockReset()
    state.navigate.mockReset()
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  const getDoneButton = () =>
    renderer!.root.findByProps({ submitShortcut: true })

  const getInputs = () => renderer!.root.findAllByType('TextInput' as never)

  it('persists an unblurred TextInput edit when Done is pressed', () => {
    const onClose = vi.fn()
    act(() => {
      renderer = create(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    const inputs = getInputs()
    expect(inputs.map((i) => i.props.value)).toEqual([
      '30',
      '50',
      '100',
      '200',
      '350',
    ])

    act(() => {
      inputs[1].props.onChangeText('75')
    })
    expect(getInputs()[1].props.value).toBe('75')

    act(() => {
      getDoneButton().props.onPress()
    })

    expect(state.setMilestoneOverrides).toHaveBeenCalledWith([
      30, 75, 100, 200, 350,
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('clamps, sorts, and deduplicates unblurred edits on Done', () => {
    const onClose = vi.fn()
    act(() => {
      renderer = create(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    act(() => {
      getInputs()[0].props.onChangeText('999')
      getInputs()[1].props.onChangeText('100')
    })

    act(() => {
      getDoneButton().props.onPress()
    })

    expect(state.setMilestoneOverrides).toHaveBeenCalledWith([
      100, 200, 350, 599,
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('parses localized digits in an unblurred edit on Done', () => {
    const onClose = vi.fn()
    act(() => {
      renderer = create(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    act(() => {
      getInputs()[1].props.onChangeText('٧٥')
    })

    act(() => {
      getDoneButton().props.onPress()
    })

    expect(state.setMilestoneOverrides).toHaveBeenCalledWith([
      30, 75, 100, 200, 350,
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps the existing milestone when an unblurred buffer is empty on Done', () => {
    const onClose = vi.fn()
    act(() => {
      renderer = create(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    act(() => {
      getInputs()[1].props.onChangeText('')
    })

    act(() => {
      getDoneButton().props.onPress()
    })

    expect(state.setMilestoneOverrides).toHaveBeenCalledWith([
      30, 50, 100, 200, 350,
    ])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps the existing milestone on zero buffer and suppresses late onBlur confirmation during close', () => {
    const onClose = vi.fn()
    act(() => {
      renderer = create(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    const secondInput = getInputs()[1]
    act(() => {
      secondInput.props.onChangeText('0')
    })
    const staleOnBlur = getInputs()[1].props.onBlur

    act(() => {
      getDoneButton().props.onPress()
    })
    act(() => {
      staleOnBlur()
    })

    expect(state.setMilestoneOverrides).toHaveBeenCalledWith([
      30, 50, 100, 200, 350,
    ])
    expect(state.confirmDestructive).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('steps from the buffered value when increment is pressed without blurring', () => {
    const onClose = vi.fn()
    act(() => {
      renderer = create(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    act(() => {
      getInputs()[1].props.onChangeText('75')
    })

    const increaseButtons = renderer!.root.findAllByProps({
      accessibilityLabel: 'increase',
    })
    act(() => {
      increaseButtons[1].props.onPress()
    })

    act(() => {
      getDoneButton().props.onPress()
    })

    expect(state.setMilestoneOverrides).toHaveBeenCalledWith([
      30, 85, 100, 200, 350,
    ])
  })

  it('re-enables onBlur commits after the sheet is closed and reopened', () => {
    const onClose = vi.fn()
    act(() => {
      renderer = create(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    act(() => {
      getDoneButton().props.onPress()
    })
    act(() => {
      renderer!.update(
        <MilestoneAdjustSheet visible={false} onClose={onClose} />
      )
    })
    act(() => {
      renderer!.update(<MilestoneAdjustSheet visible onClose={onClose} />)
    })

    act(() => {
      getInputs()[1].props.onChangeText('80')
    })
    act(() => {
      getInputs()[1].props.onBlur()
    })
    expect(getInputs().map((i) => i.props.value)).toEqual([
      '30',
      '80',
      '100',
      '200',
      '350',
    ])
  })
})

describe('resolveDraftWithBuffers', () => {
  it('merges valid buffered edits and preserves draft entries without valid buffers', () => {
    expect(
      resolveDraftWithBuffers(
        [30, 50, 100],
        { 30: '120', 50: '', 100: '0' },
        600
      )
    ).toEqual([50, 100, 120])
  })
})
