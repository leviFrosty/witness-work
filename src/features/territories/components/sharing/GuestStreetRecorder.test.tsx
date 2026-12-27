import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  inScopeRecordId,
  streetRecordId,
  workedRecordId,
} from '@/lib/sharedSpaces/records'
import { scopeIdForStreet } from '@/lib/sharedSpaces/scopes'
import type { GuestKeysData } from '@/features/territories/guest/codecs'
import type { GuestRecord } from '@/features/territories/guest/session'
import { projectGuestView } from '@/features/territories/guest/view'
import { guestChange } from '@/features/territories/guest/writes'
import type {
  DoorOutcome,
  Territory,
  TerritoryDoor,
  TerritoryStreet,
} from '@/features/territories/types/territory'

const mockToastUndo = vi.fn()
const mockToastInfo = vi.fn()
const mockToastDismissKey = vi.fn()
const mockRandomUUID = vi.fn()

let latestDoorRecorderProps: {
  onPick: (outcome: DoorOutcome, logged?: string) => void
} | null = null

vi.mock('react-native', () => ({
  ScrollView: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('lucide-react-native', () => ({
  Ban: () => null,
  DoorClosed: () => null,
  History: () => null,
  MessageCircle: () => null,
  UserCheck: () => null,
  UserPlus: () => null,
}))
vi.mock('expo-crypto', () => ({
  randomUUID: () => mockRandomUUID(),
}))
vi.mock('react-native-keyboard-controller', () => ({
  KeyboardStickyView: ({ children }: { children?: React.ReactNode }) =>
    children,
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))
vi.mock('@/components/ui/inputs/InputLayout', () => ({
  inputLayout: { horizontalPadding: 16 },
}))
vi.mock('@/components/ui/inputs/Section', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/layout/ContentColumn', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/components/ui/MyText', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({ colors: { textAlt: '#888' } }),
}))
vi.mock('@/hooks/useKeyboardControllerEnabled', () => ({
  default: vi.fn(),
}))
vi.mock('@/lib/dates', () => ({
  formatDate: () => 'Jan 1',
}))
vi.mock('@/lib/haptics', () => ({
  default: { light: vi.fn() },
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/toastDock', () => ({
  useToastDock: vi.fn(),
}))
vi.mock('@/stores/toasts', () => ({
  toast: {
    undo: (...args: unknown[]) => mockToastUndo(...args),
    info: (...args: unknown[]) => mockToastInfo(...args),
    dismissKey: (...args: unknown[]) => mockToastDismissKey(...args),
  },
}))
vi.mock('@/features/territories/components/DoorRecorder', () => ({
  default: (props: {
    onPick: (outcome: DoorOutcome, logged?: string) => void
  }) => {
    latestDoorRecorderProps = props
    return null
  },
}))
vi.mock('@/features/territories/components/DoorRow', () => ({
  default: () => null,
}))
vi.mock('@/features/territories/components/sharing/GuestDoorSheet', () => ({
  default: () => null,
}))
vi.mock('@/features/territories/components/TerritoryDoNotCallSection', () => ({
  default: () => null,
}))
vi.mock('@/features/territories/hooks/useFreshDoors', () => ({
  default: () => new Set<string>(),
}))

import GuestStreetRecorder, {
  revertRecordedDoor,
} from '@/features/territories/components/sharing/GuestStreetRecorder'

const OAK = '11111111-1111-4111-8111-111111111111'
const SCOPE = scopeIdForStreet(OAK)
const DOOR_EXISTING = 'aaaaaaaa-0000-4000-8000-000000000001'
const DOOR_RECORDED = 'aaaaaaaa-0000-4000-8000-000000000002'
const DOOR_REMOTE = 'aaaaaaaa-0000-4000-8000-000000000003'
const GUEST_A = 'bbbbbbbb-0000-4000-8000-000000000001'
const GUEST_B = 'bbbbbbbb-0000-4000-8000-000000000002'

const guestA = { id: GUEST_A, name: 'Maria' }

const keys = (): GuestKeysData => ({
  title: '12 · North Hill',
  from: 'Anna',
  houseRecords: true,
  scopes: { [SCOPE]: { 1: new Uint8Array(32) } },
  expiresAt: 100_000,
})

const makeRecord = (
  recordId: string,
  kind: string,
  data: Record<string, unknown> | null,
  deleted = false
): [string, GuestRecord] => [
  recordId,
  { recordId, kind, data, deleted, stamp: 1 },
]

function createSessionHarness() {
  const records = new Map<string, GuestRecord>([
    makeRecord(streetRecordId(SCOPE), 'street', {
      id: OAK,
      name: 'Oak Street',
      numbering: 'odd',
      first: 101,
      order: 0,
    }),
    makeRecord(inScopeRecordId(SCOPE, DOOR_EXISTING), 'door', {
      label: '101',
      outcome: 'notHome',
      at: 1000,
      tries: 1,
      by: GUEST_B,
      byName: 'Carlos',
    }),
  ])
  const nextByStreet: Record<string, number> = {}
  let latestView = projectGuestView('space', keys(), records, nextByStreet)
  const writeHistory: ReturnType<typeof guestChange>[] = []

  const refresh = () => {
    latestView = projectGuestView('space', keys(), records, nextByStreet)
    return latestView
  }

  const onChange = (apply: (current: Territory) => Territory) => {
    const current = latestView
    const change = guestChange(
      current.territory,
      apply(current.territory),
      current,
      guestA
    )
    writeHistory.push(change)
    for (const write of change.writes) {
      records.set(write.recordId, {
        recordId: write.recordId,
        kind: write.kind,
        data: write.deleted ? null : (write.data ?? null),
        deleted: write.deleted === true,
        stamp: 2,
      })
    }
    for (const entry of change.next) nextByStreet[entry.streetId] = entry.next
    refresh()
  }

  return {
    records,
    nextByStreet,
    writeHistory,
    getView: () => latestView,
    refresh,
    onChange,
  }
}

let renderer: ReactTestRenderer | undefined

beforeEach(() => {
  vi.clearAllMocks()
  latestDoorRecorderProps = null
  mockRandomUUID.mockReturnValue(DOOR_RECORDED)
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.restoreAllMocks()
})

describe('GuestStreetRecorder undo concurrency safety', () => {
  it('reverts only the newly recorded door and preserves concurrent remote doors, edits, and workedAt', () => {
    vi.spyOn(Date, 'now').mockReturnValue(2000)
    const harness = createSessionHarness()
    const initialView = harness.getView()

    act(() => {
      renderer = create(
        <GuestStreetRecorder
          territory={initialView.territory}
          street={initialView.streets[0]}
          guestId={GUEST_A}
          ownerName='Anna'
          header={null}
          onChange={harness.onChange}
        />
      )
    })

    act(() => {
      latestDoorRecorderProps!.onPick('notHome')
    })

    expect(mockToastUndo).toHaveBeenCalledTimes(1)
    const undoCall = mockToastUndo.mock.calls[0][0] as { onUndo: () => void }

    harness.records.set(
      inScopeRecordId(SCOPE, DOOR_REMOTE),
      makeRecord(inScopeRecordId(SCOPE, DOOR_REMOTE), 'door', {
        label: '105',
        outcome: 'spoke',
        at: 2500,
        tries: 1,
        by: GUEST_B,
        byName: 'Carlos',
      })[1]
    )
    harness.records.set(
      inScopeRecordId(SCOPE, DOOR_EXISTING),
      makeRecord(inScopeRecordId(SCOPE, DOOR_EXISTING), 'door', {
        label: '101',
        outcome: 'spoke',
        at: 2600,
        tries: 1,
        by: GUEST_B,
        byName: 'Carlos',
      })[1]
    )
    harness.records.set(
      workedRecordId(SCOPE),
      makeRecord(workedRecordId(SCOPE), 'worked', {
        at: 2700,
        by: GUEST_B,
        byName: 'Carlos',
      })[1]
    )
    harness.refresh()

    act(() => {
      undoCall.onUndo()
    })

    const undoChange = harness.writeHistory.at(-1)!
    expect(undoChange.writes).toEqual([
      {
        recordId: inScopeRecordId(SCOPE, DOOR_RECORDED),
        kind: 'door',
        deleted: true,
      },
    ])

    const finalStreet = harness.getView().streets[0]
    expect(
      finalStreet.doors.map((d) => ({ id: d.id, outcome: d.outcome }))
    ).toEqual([
      { id: DOOR_EXISTING, outcome: 'spoke' },
      { id: DOOR_REMOTE, outcome: 'spoke' },
    ])
    expect(finalStreet.workedAt).toBe(2700)
    expect(finalStreet.workedBy).toBe(GUEST_B)
    expect(finalStreet.next).toBe(103)
  })

  it('restores only the updated door on undo without clobbering concurrent remote changes', () => {
    vi.spyOn(Date, 'now').mockReturnValue(2000)
    const harness = createSessionHarness()
    const initialView = harness.getView()

    act(() => {
      renderer = create(
        <GuestStreetRecorder
          territory={initialView.territory}
          street={initialView.streets[0]}
          guestId={GUEST_A}
          ownerName='Anna'
          header={null}
          onChange={harness.onChange}
        />
      )
    })

    act(() => {
      latestDoorRecorderProps!.onPick('spoke', '101')
    })

    expect(mockToastUndo).toHaveBeenCalledTimes(1)
    const undoCall = mockToastUndo.mock.calls[0][0] as { onUndo: () => void }

    harness.records.set(
      inScopeRecordId(SCOPE, DOOR_REMOTE),
      makeRecord(inScopeRecordId(SCOPE, DOOR_REMOTE), 'door', {
        label: '105',
        outcome: 'tryLater',
        at: 2500,
        tries: 1,
        by: GUEST_B,
        byName: 'Carlos',
      })[1]
    )
    harness.records.set(
      workedRecordId(SCOPE),
      makeRecord(workedRecordId(SCOPE), 'worked', {
        at: 2600,
        by: GUEST_B,
        byName: 'Carlos',
      })[1]
    )
    harness.refresh()

    act(() => {
      undoCall.onUndo()
    })

    const undoChange = harness.writeHistory.at(-1)!
    expect(undoChange.writes).toEqual([
      {
        recordId: inScopeRecordId(SCOPE, DOOR_EXISTING),
        kind: 'door',
        data: expect.objectContaining({
          label: '101',
          outcome: 'notHome',
          at: 1000,
          tries: 1,
          by: GUEST_B,
        }),
      },
    ])

    const finalStreet = harness.getView().streets[0]
    expect(finalStreet.doors).toEqual([
      expect.objectContaining({
        id: DOOR_EXISTING,
        label: '101',
        outcome: 'notHome',
        at: 1000,
        by: GUEST_B,
      }),
      expect.objectContaining({
        id: DOOR_REMOTE,
        label: '105',
        outcome: 'tryLater',
        by: GUEST_B,
      }),
    ])
    expect(finalStreet.workedAt).toBe(2600)
    expect(finalStreet.workedBy).toBe(GUEST_B)
  })

  it('does not delete or overwrite the same door if another participant concurrently edited it', () => {
    vi.spyOn(Date, 'now').mockReturnValue(2000)
    const harness = createSessionHarness()
    const initialView = harness.getView()

    act(() => {
      renderer = create(
        <GuestStreetRecorder
          territory={initialView.territory}
          street={initialView.streets[0]}
          guestId={GUEST_A}
          ownerName='Anna'
          header={null}
          onChange={harness.onChange}
        />
      )
    })

    act(() => {
      latestDoorRecorderProps!.onPick('notHome')
    })

    const undoCall = mockToastUndo.mock.calls[0][0] as { onUndo: () => void }

    harness.records.set(
      inScopeRecordId(SCOPE, DOOR_RECORDED),
      makeRecord(inScopeRecordId(SCOPE, DOOR_RECORDED), 'door', {
        label: '103',
        outcome: 'spoke',
        at: 3000,
        tries: 1,
        by: GUEST_B,
        byName: 'Carlos',
      })[1]
    )
    harness.refresh()

    act(() => {
      undoCall.onUndo()
    })

    const undoChange = harness.writeHistory.at(-1)!
    expect(undoChange.writes).toEqual([])
    expect(
      harness.getView().streets[0].doors.find((d) => d.id === DOOR_RECORDED)
    ).toMatchObject({
      outcome: 'spoke',
      at: 3000,
      by: GUEST_B,
    })
  })
})

describe('revertRecordedDoor', () => {
  const street = (doors: TerritoryDoor[], next = 105): TerritoryStreet => ({
    id: OAK,
    name: 'Oak Street',
    numbering: 'odd',
    next,
    doors,
  })

  it('is a no-op when called twice or when a newly recorded door was merged with a concurrent visit', () => {
    const recorded: TerritoryDoor = {
      id: DOOR_RECORDED,
      label: '103',
      outcome: 'notHome',
      at: 2000,
      tries: 1,
      by: GUEST_A,
    }
    const undo = {
      doorId: DOOR_RECORDED,
      recordedAt: 2000,
      recordedBy: GUEST_A,
      recordedOutcome: 'notHome' as const,
      previousDoor: undefined,
      previousNext: 103,
    }

    const once = revertRecordedDoor(street([recorded]), undo)
    expect(once.doors).toEqual([])
    expect(once.next).toBe(103)

    const twice = revertRecordedDoor(once, undo)
    expect(twice).toBe(once)

    const folded = street([
      {
        ...recorded,
        history: [{ at: 1900, outcome: 'spoke' }],
      },
    ])
    expect(revertRecordedDoor(folded, undo)).toBe(folded)
  })
})
