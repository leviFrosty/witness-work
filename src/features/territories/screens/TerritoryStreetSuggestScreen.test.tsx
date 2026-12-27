import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Territory } from '@/features/territories/types/territory'

const mockReverseGeocodeAsync = vi.fn()
const mockLocationRequest = vi.fn()
let mockDataProtectionMode = false
let mockTerritory: Territory | undefined

vi.mock('react-native', () => ({
  ActivityIndicator: () => React.createElement('ActivityIndicator'),
  Platform: {
    OS: 'ios',
    select: (spec: Record<string, unknown>) => spec.ios ?? spec.default,
  },
  ScrollView: ({ children }: { children?: React.ReactNode }) => children,
  View: ({
    children,
    testID,
  }: {
    children?: React.ReactNode
    testID?: string
  }) => React.createElement('View', { testID }, children),
}))
vi.mock('expo-crypto', () => ({
  randomUUID: () => '11111111-1111-4111-8111-111111111111',
}))
vi.mock('expo-location', () => ({
  reverseGeocodeAsync: (...args: unknown[]) => mockReverseGeocodeAsync(...args),
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))
vi.mock('lucide-react-native', () => ({
  Plus: () => null,
}))
vi.mock('@/components/LocationNotice', () => ({
  default: () => null,
}))
vi.mock('@/components/ui/ActionButton', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/inputs/InputLayout', () => ({
  inputLayout: { horizontalPadding: 16 },
}))
vi.mock('@/components/ui/inputs/InputRowButton', () => ({
  default: ({
    testID,
    label,
    onPress,
  }: {
    testID?: string
    label?: string
    onPress?: () => void
  }) => React.createElement('InputRowButton', { testID, label, onPress }),
}))
vi.mock('@/components/ui/inputs/Section', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/layout/ContentColumn', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/layout/Header', () => ({
  default: () => null,
}))
vi.mock('@/components/ui/MyText', () => ({
  default: ({
    children,
    testID,
  }: {
    children?: React.ReactNode
    testID?: string
  }) => React.createElement('Text', { testID }, children),
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { background: '#000', textAlt: '#888' },
    fonts: { semiBold: 'semiBold' },
    fontSize: () => 14,
  }),
}))
vi.mock('@/hooks/useLocationAccess', () => ({
  default: () => ({
    granted: true,
    notice: null,
    access: null,
    fix: null,
    request: mockLocationRequest,
    runFix: vi.fn(),
  }),
}))
vi.mock('@/lib/analytics', () => ({
  analytics: { capture: vi.fn() },
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/stores/toasts', () => ({
  toast: { success: vi.fn() },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: (selector: (s: { dataProtectionMode: boolean }) => unknown) =>
    selector({ dataProtectionMode: mockDataProtectionMode }),
}))
vi.mock('@/features/territories/components/sharing/PickMark', () => ({
  default: () => null,
}))
vi.mock('@/features/territories/stores/territories', () => ({
  useTerritories: (selector: (s: { update: unknown }) => unknown) =>
    selector({ update: vi.fn() }),
  useTerritory: () => mockTerritory,
}))

import TerritoryStreetSuggestScreen from '@/features/territories/screens/TerritoryStreetSuggestScreen'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const territoryFixture: Territory = {
  id: 'territory-1',
  number: '12',
  checkedOutAt: 100,
  createdAt: 100,
  outline: [
    { latitude: 40.7128, longitude: -74.006 },
    { latitude: 40.7138, longitude: -74.006 },
    { latitude: 40.7138, longitude: -74.005 },
  ],
  streets: [],
  doNotCalls: [],
}

describe('TerritoryStreetSuggestScreen', () => {
  beforeEach(() => {
    mockReverseGeocodeAsync.mockReset()
    mockLocationRequest.mockReset()
    mockTerritory = territoryFixture
    mockDataProtectionMode = false
  })

  it('does not spin indefinitely or reverse-geocode when dataProtectionMode is enabled', () => {
    mockDataProtectionMode = true
    const navigation = {
      goBack: vi.fn(),
      replace: vi.fn(),
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        React.createElement(TerritoryStreetSuggestScreen, {
          route: {
            key: 'suggest',
            name: 'TerritoryStreetSuggest',
            params: { territoryId: 'territory-1' },
          },
          navigation: navigation as never,
        })
      )
    })

    const hostByTestID = (testID: string) =>
      renderer.root.findAll(
        (node) => typeof node.type === 'string' && node.props.testID === testID
      )

    expect(mockReverseGeocodeAsync).not.toHaveBeenCalled()
    expect(hostByTestID('suggest-progress')).toHaveLength(0)
    expect(hostByTestID('suggest-none')).toHaveLength(1)
    expect(hostByTestID('suggest-add-by-hand')).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })

  it('runs reverse geocoding normally when dataProtectionMode is disabled', async () => {
    mockDataProtectionMode = false
    mockReverseGeocodeAsync.mockResolvedValue([{ street: 'Oak Street' }])
    const navigation = {
      goBack: vi.fn(),
      replace: vi.fn(),
    }

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(
        React.createElement(TerritoryStreetSuggestScreen, {
          route: {
            key: 'suggest',
            name: 'TerritoryStreetSuggest',
            params: { territoryId: 'territory-1' },
          },
          navigation: navigation as never,
        })
      )
      await Promise.resolve()
    })

    expect(mockReverseGeocodeAsync).toHaveBeenCalled()
    const hostByTestID = (testID: string) =>
      renderer.root.findAll(
        (node) => typeof node.type === 'string' && node.props.testID === testID
      )
    expect(hostByTestID('suggest-street-0')).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })
})
