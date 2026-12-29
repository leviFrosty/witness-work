import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScrollView, type ViewStyle } from 'react-native'

const mockFoldColumn = vi.fn<(maxWidth?: number | null) => ViewStyle | null>(
  () => null
)
const mockVehicles = vi.fn(() => [{ id: 'v1', name: 'Civic' }])

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios },
  RefreshControl: 'RefreshControl',
  ScrollView: 'ScrollView',
  View: 'View',
}))
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}))
vi.mock('lucide-react-native', () => ({
  Plus: 'Plus',
  Settings: 'Settings',
  Share: 'Share',
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { accent: '#0a84ff', background: '#121212' },
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/analytics', () => ({
  analytics: { capture: vi.fn() },
}))
vi.mock('@/hooks/useStartOfWeek', () => ({
  default: () => 0,
}))
vi.mock('@/stores/mileageView', () => ({
  useMileageView: () => ({
    vehicles: mockVehicles(),
    fuels: [],
    trips: [],
  }),
}))
vi.mock('@/components/ui/layout/Header', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Header', props),
}))
vi.mock('@/components/ui/touchTarget', () => ({
  MIN_TOUCH_TARGET: 44,
}))
vi.mock('@/components/ui/ListRowMotion', () => ({ default: 'ListRowMotion' }))
vi.mock('@/components/ui/Card', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Card', null, children),
}))
vi.mock('@/components/ui/IconButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('IconButton', props),
}))
vi.mock('@/components/ui/PullDownMenu', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('PullDownMenu', null, children),
}))
vi.mock('@/components/ui/PointerTooltip', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('PointerTooltip', null, children),
}))
vi.mock('@/components/SwipeMonthNavigator', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('SwipeMonthNavigator', null, children),
}))
vi.mock('@/lib/mileage/calc', () => ({
  fromDateKey: () => new Date(2026, 0, 15),
  periodContaining: () => ({
    kind: 'month',
    start: '2026-01-01',
    end: '2026-01-31',
  }),
  periodContainsDate: () => true,
  shiftPeriod: () => ({ start: new Date(2026, 1, 1) }),
  summarizeTrips: () => ({ byVehicle: [], cost: undefined }),
  toDateKey: () => '2026-01-15',
  tripsInPeriod: () => [],
}))
vi.mock('@/lib/mileage/people', () => ({
  currentPersonFilter: () => 'everyone',
  EVERYONE: 'everyone',
  ME: 'me',
  tripsByPerson: () => [],
}))
vi.mock('@/features/mileage/components/PeriodNavigator', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('PeriodNavigator', props),
}))
vi.mock('@/features/mileage/components/MileageSummary', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MileageSummary', props),
}))
vi.mock('@/features/mileage/lib/chartColors', () => ({
  MILEAGE_CHART_HEIGHT: 120,
  getVehicleChartColors: () => [],
}))
vi.mock('@/lib/canvasKit/canvasKitComponent', () => ({
  canvasKitComponent: () => () => React.createElement('MileagePeriodChartStub'),
}))
vi.mock('@/features/mileage/components/TripRow', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('TripRow', props),
}))
vi.mock('@/features/mileage/components/MileageEmptyState', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MileageEmptyState', props),
}))
vi.mock('@/features/mileage/components/LogTripButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('LogTripButton', props),
}))
vi.mock('@/features/mileage/hooks/useMileageFormatter', () => ({
  default: () => ({}),
}))
vi.mock('@/features/mileage/hooks/useMileageIndex', () => ({
  default: () => ({}),
}))
vi.mock('@/features/mileage/hooks/useMileageExport', () => ({
  default: () => ({ exportReport: vi.fn() }),
}))
vi.mock('@/features/mileage/hooks/useLogTrip', () => ({
  default: () => vi.fn(),
}))
vi.mock('@/features/mileage/hooks/useMileageSharing', () => ({
  default: () => ({ enabled: false, ownName: '', sync: vi.fn() }),
  useMileagePeople: () => ({ shared: false, loggedBy: () => null }),
}))
vi.mock('@/features/mileage/components/MileagePersonFilter', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MileagePersonFilter', props),
}))
vi.mock('@/features/mileage/components/SharedCarsNotice', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('SharedCarsNotice', props),
}))
vi.mock('@/components/ui/layout/FoldPane', () => ({
  useFoldColumn: (maxWidth: number | null | undefined) =>
    mockFoldColumn(maxWidth),
}))

import MileageScreen from '@/features/mileage/screens/MileageScreen'
import LogTripButton from '@/features/mileage/components/LogTripButton'

describe('MileageScreen floating LogTripButton fold layout', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    mockFoldColumn.mockReset()
    mockFoldColumn.mockReturnValue(null)
    mockVehicles.mockReset()
    mockVehicles.mockReturnValue([{ id: 'v1', name: 'Civic' }])
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('constrains the floating LogTripButton wrapper to the same fold column as the ScrollView', () => {
    const foldStyle: ViewStyle = {
      alignSelf: 'flex-start',
      width: 330,
      maxWidth: 330,
      marginStart: 0,
    }
    mockFoldColumn.mockReturnValue(foldStyle)

    act(() => {
      renderer = create(<MileageScreen />)
    })

    expect(mockFoldColumn).toHaveBeenCalledWith(720)

    const scrollView = renderer!.root.findByType(ScrollView)
    expect(scrollView.props.contentContainerStyle).toContainEqual(foldStyle)

    const button = renderer!.root.findByType(LogTripButton)
    const columnWrapper = button.parent!
    const overlayAnchor = columnWrapper.parent!

    expect(overlayAnchor.props.pointerEvents).toBe('box-none')
    expect(overlayAnchor.props.style).toEqual({
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 49,
    })

    expect(columnWrapper.props.pointerEvents).toBe('box-none')
    expect(columnWrapper.props.style).toEqual([
      {
        paddingHorizontal: 15,
        width: '100%',
        maxWidth: 720,
        alignSelf: 'center',
      },
      foldStyle,
    ])
    expect(button.props.style).toEqual({ width: '100%' })
  })

  it('centers within the 720pt content column when not folded and updates ScrollView paddingBottom on layout', () => {
    act(() => {
      renderer = create(<MileageScreen />)
    })

    const button = renderer!.root.findByType(LogTripButton)
    const columnWrapper = button.parent!

    expect(columnWrapper.props.style).toEqual([
      {
        paddingHorizontal: 15,
        width: '100%',
        maxWidth: 720,
        alignSelf: 'center',
      },
      null,
    ])

    act(() => {
      columnWrapper.props.onLayout({ nativeEvent: { layout: { height: 80 } } })
    })

    const scrollView = renderer!.root.findByType(ScrollView)
    expect(scrollView.props.contentContainerStyle[0].paddingBottom).toBe(
      34 + 111
    )
  })

  it('omits the floating LogTripButton when there are no vehicles', () => {
    mockVehicles.mockReturnValue([])

    act(() => {
      renderer = create(<MileageScreen />)
    })

    expect(renderer!.root.findAllByType(LogTripButton)).toHaveLength(0)
  })
})
