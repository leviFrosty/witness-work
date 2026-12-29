import Module from 'module'
import path from 'path'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type { TimeEntry } from '@/types/timeEntry'

const runtime = vi.hoisted(() => ({
  serviceReports: {} as Record<number, Record<number, TimeEntry[]>>,
  addServiceReport: vi.fn(),
  deleteServiceReport: vi.fn(),
  analyticsCapture: vi.fn(),
  uuidCounter: 0,
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  CircleCheck: 'CircleCheck',
  Square: 'Square',
}))

vi.mock('expo-crypto', () => ({
  randomUUID: () => `uuid-${++runtime.uuidCounter}`,
}))

vi.mock('lottie-react-native', () => ({
  default: 'LottieView',
}))

vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}))

vi.mock('@/components/ui/Button', () => ({ default: 'Button' }))
vi.mock('@/components/ui/LucideIcon', () => ({ default: 'LucideIcon' }))
vi.mock('@/components/ui/MyText', () => ({ default: 'Text' }))
vi.mock('@/components/ui/ContextMenu', () => ({
  default: (props: { actions: unknown[]; children?: React.ReactNode }) =>
    React.createElement('ContextMenu', props, props.children),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#0af',
      accentTranslucent: '#0af3',
      text: '#fff',
      textAlt: '#aaa',
    },
    fonts: { semiBold: 'SemiBold' },
    fontSize: () => 14,
  }),
}))

vi.mock('@/hooks/useAnimation', () => ({
  default: () => ({ playConfetti: vi.fn() }),
}))
vi.mock('@/hooks/useLocalDay', () => ({
  default: () => '2026-12-15',
}))
vi.mock('@/hooks/usePublisher', () => ({
  default: () => ({ type: 'publisher', showsTimeEntry: true }),
}))
vi.mock('@/lib/haptics', () => {
  const player = { heavy: vi.fn(), success: vi.fn() }
  return { default: { ...player, for: () => player } }
})
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/minutes', () => ({
  useFormattedMinutes: (minutes: number) => ({ formatted: `${minutes}m` }),
}))
vi.mock('@/lib/analytics', () => ({
  analytics: {
    capture: (...args: unknown[]) => runtime.analyticsCapture(...args),
  },
}))
vi.mock('@/lib/userAction', () => ({
  noteUserAction: vi.fn(),
}))
vi.mock('@/lib/actionRewards', () => ({
  measureReward: () => vi.fn(),
}))
vi.mock('@/providers/AnimationViewProvider', () => ({
  CONFETTI_DELAY_MS: 0,
  prepareConfetti: vi.fn(),
}))
vi.mock('@/lib/audio', () => ({
  prepareRewardSounds: vi.fn(),
  prepareSound: vi.fn(),
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: (
    selector: (s: {
      overrideCreditLimit: boolean
      customCreditLimitHours: number
    }) => unknown
  ) => selector({ overrideCreditLimit: false, customCreditLimitHours: 0 }),
}))
vi.mock('@/stores/serviceReport', () => ({
  useServiceReport: () => ({
    serviceReports: runtime.serviceReports,
    addServiceReport: runtime.addServiceReport,
    deleteServiceReport: runtime.deleteServiceReport,
  }),
}))

import PublisherCheckBoxCard from '@/features/service-reports/components/PublisherCheckBoxCard'

let renderer: ReactTestRenderer | null = null
const moduleApi = Module as typeof Module & {
  _resolveFilename: (
    request: string,
    parent: unknown,
    isMain: boolean,
    options: unknown
  ) => string
}
const originalResolveFilename = moduleApi._resolveFilename

beforeAll(() => {
  moduleApi._resolveFilename = function (request, parent, isMain, options) {
    if (request === '@/assets/lottie/checkMark.json') {
      return path.resolve('src/assets/lottie/checkMark.json')
    }
    return originalResolveFilename.call(this, request, parent, isMain, options)
  }
})

afterAll(() => {
  moduleApi._resolveFilename = originalResolveFilename
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: new Date(2026, 11, 15, 12, 0, 0) })
  runtime.uuidCounter = 0
  runtime.serviceReports = {}
  runtime.addServiceReport.mockImplementation((report: TimeEntry) => {
    runtime.serviceReports = {
      2026: {
        11: [...(runtime.serviceReports[2026]?.[11] ?? []), report],
      },
    }
  })
  runtime.deleteServiceReport.mockImplementation((report: TimeEntry) => {
    const remaining = (runtime.serviceReports[2026]?.[11] ?? []).filter(
      (r) => r.id !== report.id
    )
    runtime.serviceReports = remaining.length ? { 2026: { 11: remaining } } : {}
  })
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

describe('PublisherCheckBoxCard', () => {
  it('clears undoReport on undo so a later entry does not replay Lottie or show a stale Undo action', () => {
    act(() => {
      renderer = create(<PublisherCheckBoxCard />)
    })

    const checkbox = renderer!.root.findByProps({
      accessibilityRole: 'checkbox',
    })
    act(() => {
      checkbox.props.onPress()
    })
    act(() => {
      renderer!.update(<PublisherCheckBoxCard />)
    })

    expect(
      renderer!.root.findAllByType('LottieView' as React.ElementType)
    ).toHaveLength(1)
    const undoButtons = renderer!.root.findAllByType(
      'Button' as React.ElementType
    )
    expect(undoButtons).toHaveLength(1)

    act(() => {
      undoButtons[0].props.onPress()
    })
    act(() => {
      renderer!.update(<PublisherCheckBoxCard />)
    })

    expect(runtime.deleteServiceReport).toHaveBeenCalledTimes(1)
    expect(runtime.analyticsCapture).toHaveBeenCalledWith(
      'time_entry_deleted',
      {
        source: 'participation_checkbox',
        entry_mode: 'checkbox',
      }
    )

    runtime.serviceReports = {
      2026: {
        11: [
          {
            id: 'added-later',
            date: new Date(2026, 11, 15, 13, 0, 0),
            hours: 1,
            minutes: 0,
          },
        ],
      },
    }
    act(() => {
      renderer!.update(<PublisherCheckBoxCard />)
    })

    expect(
      renderer!.root.findAllByType('LottieView' as React.ElementType)
    ).toHaveLength(0)
    expect(
      renderer!.root.findAllByType('Button' as React.ElementType)
    ).toHaveLength(0)
    const menu = renderer!.root.findByType('ContextMenu' as React.ElementType)
    expect(
      menu.props.actions
        .filter(Boolean)
        .some((a: { id: string }) => a.id === 'undo')
    ).toBe(false)
  })
})
