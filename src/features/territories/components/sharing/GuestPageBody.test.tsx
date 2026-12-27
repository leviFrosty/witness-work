import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { scopeIdForStreet } from '@/lib/sharedSpaces/scopes'
import type { GuestKeysData } from '@/features/territories/guest/codecs'
import type { GuestRecord } from '@/features/territories/guest/session'
import { projectGuestView } from '@/features/territories/guest/view'
import { guestChange } from '@/features/territories/guest/writes'
import type {
  Territory,
  TerritoryStreet,
} from '@/features/territories/types/territory'

const mockToastUndo = vi.fn()
const mockToastDismissKey = vi.fn()

vi.mock('react-native', () => ({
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
  randomUUID: () => 'cccccccc-0000-4000-8000-000000000001',
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))
vi.mock('lucide-react-native', () => ({
  Check: () => null,
}))
vi.mock('@/components/ui/ActionButton', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/Button', () => ({
  default: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode
    onPress?: () => void
    testID?: string
  }) => React.createElement('Button', { testID, onPress }, children),
}))
vi.mock('@/components/ui/Card', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/inputs/InputLayout', () => ({
  inputLayout: { horizontalPadding: 16 },
}))
vi.mock('@/components/ui/layout/ContentColumn', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/LucideIcon', () => ({
  default: () => null,
}))
vi.mock('@/components/ui/MyText', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/Sheet', () => ({
  default: Object.assign(
    ({ children }: { children?: React.ReactNode }) => children,
    {
      ScrollView: ({ children }: { children?: React.ReactNode }) => children,
    }
  ),
}))
vi.mock('@/components/ui/TextInput', () => ({
  default: () => null,
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      text: '#000',
      textAlt: '#888',
      accent: '#00f',
      accent3: '#00c',
      accentTranslucent: '#eef',
      border: '#ccc',
      backgroundLighter: '#eee',
    },
    fonts: { bold: 'bold', semiBold: 'semiBold' },
    fontSize: () => 14,
  }),
}))
vi.mock('@/lib/dates', () => ({
  formatDate: () => 'Jan 1',
  formatDateTime: () => 'Jan 1, 12:00',
  formatTime: () => '12:00',
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/stores/toasts', () => ({
  toast: {
    undo: (...args: unknown[]) => mockToastUndo(...args),
    dismissKey: (...args: unknown[]) => mockToastDismissKey(...args),
  },
}))
vi.mock('@/features/territories/components/sharing/GuestHeader', () => ({
  default: () => null,
}))
vi.mock('@/features/territories/components/sharing/GuestShareSheet', () => ({
  default: () => null,
}))
vi.mock('@/features/territories/components/sharing/GuestStreetList', () => ({
  GUEST_STREET_SEARCH_FROM: 10,
  default: () => null,
  GuestStreetRows: ({ children }: { children?: React.ReactNode }) => children,
  GuestStreetRow: ({ trailing }: { trailing?: React.ReactNode }) => trailing,
  GuestStreetSearch: () => null,
}))
vi.mock(
  '@/features/territories/components/sharing/GuestStreetRecorder',
  () => ({
    default: () => null,
  })
)
vi.mock('@/features/territories/components/TerritoryDoNotCallSection', () => ({
  default: () => null,
}))

import GuestPageBody from '@/features/territories/components/sharing/GuestPageBody'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const OAK = '11111111-1111-4111-8111-111111111111'
const SCOPE = scopeIdForStreet(OAK)
const OTHER = 'm1'
const GUEST = 'bbbbbbbb-0000-4000-8000-000000000002'

const keys: GuestKeysData = {
  title: '12',
  from: 'Owner',
  expiresAt: Date.now() + 60 * 60 * 1000,
  houseRecords: false,
  scopes: { [SCOPE]: { 1: new Uint8Array(32) } },
}

const workedStreet = (
  patch: Partial<TerritoryStreet> = {}
): TerritoryStreet => ({
  id: OAK,
  name: 'Oak Street',
  numbering: 'both',
  next: 1,
  doors: [],
  workedAt: 1000,
  workedBy: OTHER,
  ...patch,
})

const makeTerritory = (street: TerritoryStreet): Territory => ({
  id: 'territory-1',
  number: '12',
  checkedOutAt: 100,
  createdAt: 100,
  streets: [street],
  doNotCalls: [],
  people: [
    { id: OTHER, name: 'Owner', kind: 'buddy' },
    { id: GUEST, name: 'Guest', kind: 'guest' },
  ],
})

describe('GuestPageBody privacy-mode toggleWorked', () => {
  beforeEach(() => {
    mockToastUndo.mockReset()
    mockToastDismissKey.mockReset()
  })

  it('clears workedBy on unmark and restores original workedBy on undo', () => {
    let current = makeTerritory(workedStreet())
    const records = new Map<string, GuestRecord>([
      [
        `s.${SCOPE}`,
        {
          recordId: `s.${SCOPE}`,
          stamp: 1,
          deleted: false,
          kind: 'street',
          data: { id: OAK, name: 'Oak Street', numbering: 'both', order: 0 },
        },
      ],
      [
        `s.${SCOPE}.w`,
        {
          recordId: `s.${SCOPE}.w`,
          stamp: 2,
          deleted: false,
          kind: 'worked',
          data: { at: 1000, by: OTHER, byName: 'Owner' },
        },
      ],
    ])
    const published: ReturnType<typeof guestChange>[] = []
    const onChange = (apply: (territory: Territory) => Territory) => {
      const view = projectGuestView('guest', keys, records, {})
      const next = apply(current)
      published.push(
        guestChange(current, next, view, { id: GUEST, name: 'Guest' })
      )
      current = next
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        React.createElement(GuestPageBody, {
          territory: current,
          streets: current.streets,
          title: '12',
          ownerName: 'Owner',
          endsAt: keys.expiresAt,
          live: true,
          guest: { id: GUEST, name: 'Guest' },
          houseRecords: false,
          onJoin: vi.fn(),
          onChange,
        })
      )
    })

    const button = renderer.root.findByProps({
      testID: `guest-worked-${OAK}`,
    })
    act(() => {
      button.props.onPress()
    })

    expect(current.streets[0]?.workedAt).toBeUndefined()
    expect(current.streets[0]?.workedBy).toBeUndefined()

    const undoCall = mockToastUndo.mock.calls[0]?.[0] as {
      onUndo: () => void
    }
    expect(undoCall).toBeDefined()

    act(() => {
      undoCall.onUndo()
    })

    expect(current.streets[0]?.workedAt).toBe(1000)
    expect(current.streets[0]?.workedBy).toBe(OTHER)
    expect(published[1]?.writes[0]?.data).toMatchObject({
      at: 1000,
      by: OTHER,
      byName: 'Owner',
    })

    act(() => {
      renderer.unmount()
    })
  })
})
