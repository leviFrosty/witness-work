import { describe, expect, it, vi } from 'vitest'
import {
  inScopeRecordId,
  streetDoNotCallRecordId,
  streetRecordId,
  workedRecordId,
} from '@/lib/sharedSpaces/records'
import { scopeIdForStreet } from '@/lib/sharedSpaces/scopes'
import type { GuestKeysData } from '@/features/territories/guest/codecs'
import type { GuestRecord } from '@/features/territories/guest/session'
import { projectGuestView } from '@/features/territories/guest/view'
import { guestChange } from '@/features/territories/guest/writes'
import {
  logDoor,
  removeDoor,
  updateStreet,
} from '@/features/territories/lib/doors'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

const OAK = '11111111-1111-4111-8111-111111111111'
const S1 = scopeIdForStreet(OAK)
const D1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const D2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const D3 = 'aaaaaaaa-0000-4000-8000-000000000003'
const D4 = 'aaaaaaaa-0000-4000-8000-000000000004'
const D5 = 'aaaaaaaa-0000-4000-8000-000000000005'
const G = 'bbbbbbbb-0000-4000-8000-000000000001'
const N1 = 'cccccccc-0000-4000-8000-000000000001'
const N2 = 'cccccccc-0000-4000-8000-000000000002'
const N3 = 'cccccccc-0000-4000-8000-000000000003'

const guest = { id: G, name: 'Maria' }

const keys = (houseRecords = true): GuestKeysData => ({
  title: '12 · North Hill',
  from: 'Anna',
  houseRecords,
  scopes: { [S1]: { 1: new Uint8Array(32) } },
  expiresAt: 1000,
})

const rec = (
  recordId: string,
  kind: string,
  data: Record<string, unknown> | null,
  deleted = false
): [string, GuestRecord] => [
  recordId,
  { recordId, kind, data, deleted, stamp: 1 },
]

const baseRecords = () =>
  new Map<string, GuestRecord>([
    rec(streetRecordId(S1), 'street', {
      id: OAK,
      name: 'Oak Street',
      numbering: 'both',
      order: 0,
    }),
    rec(inScopeRecordId(S1, D1), 'door', {
      label: '1',
      outcome: 'notHome',
      at: 10,
      tries: 1,
      by: G,
      byName: 'Maria',
    }),
    rec(streetDoNotCallRecordId(S1, D2), 'door', {
      label: '2',
      outcome: 'doNotCall',
      at: 11,
      tries: 1,
      by: 'm1',
      byName: 'Anna',
    }),
    rec(inScopeRecordId(S1, D3), 'door', {
      label: '3',
      outcome: 'doNotCall',
      at: 12,
      tries: 1,
      by: 'm1',
      byName: 'Anna',
    }),
    rec(streetDoNotCallRecordId(S1, N1), 'doNotCall', {
      address: '4 Oak Street',
      at: 13,
      label: '4',
    }),
    rec(inScopeRecordId(S1, N2), 'doNotCall', {
      address: '5 Oak Street',
      at: 14,
      label: '5',
    }),
  ])

describe('guestChange permissions', () => {
  it('emits a tombstone on s.<S>.<uuid> when a guest deletes a normal house entry', () => {
    const view = projectGuestView('space', keys(), baseRecords(), {})
    const after = updateStreet(view.territory, OAK, (street) =>
      removeDoor(street, D1)
    )
    const change = guestChange(view.territory, after, view, guest)
    expect(change.writes).toEqual([
      { recordId: inScopeRecordId(S1, D1), kind: 'door', deleted: true },
    ])
  })

  it('writes a brand new Do Not Call door to s.<S>.d.<uuid>', () => {
    const view = projectGuestView('space', keys(), baseRecords(), {})
    const after = updateStreet(view.territory, OAK, (street) =>
      logDoor(street, {
        id: D4,
        label: '10',
        outcome: 'doNotCall',
        at: 20,
        by: G,
      })
    )
    const change = guestChange(view.territory, after, view, guest)
    expect(change.recorded).toBe(true)
    expect(change.writes).toEqual([
      {
        recordId: streetDoNotCallRecordId(S1, D4),
        kind: 'door',
        data: {
          label: '10',
          outcome: 'doNotCall',
          at: 20,
          tries: 1,
          by: G,
          byName: 'Maria',
        },
      },
    ])
  })

  it('moves a normal house entry to s.<S>.d.<uuid> and tombstones the old door when changed to Do Not Call', () => {
    const view = projectGuestView('space', keys(), baseRecords(), {})
    const after = updateStreet(view.territory, OAK, (street) =>
      logDoor(street, {
        id: D5,
        label: '1',
        outcome: 'doNotCall',
        at: 25,
        by: G,
      })
    )
    const change = guestChange(view.territory, after, view, guest)
    expect(change.writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recordId: streetDoNotCallRecordId(S1, D1),
          kind: 'door',
          data: expect.objectContaining({
            label: '1',
            outcome: 'doNotCall',
            by: G,
          }),
        }),
        {
          recordId: inScopeRecordId(S1, D1),
          kind: 'door',
          deleted: true,
        },
      ])
    )
  })

  it('writes a brand new standalone street Do Not Call to s.<S>.d.<uuid>', () => {
    const view = projectGuestView('space', keys(false), baseRecords(), {})
    const after = {
      ...view.territory,
      doNotCalls: [
        ...view.territory.doNotCalls,
        {
          id: N3,
          address: '9 Oak Street',
          at: 30,
          streetId: OAK,
          label: '9',
          note: 'Side unit',
        },
      ],
    }
    const change = guestChange(view.territory, after, view, guest)
    expect(change.recorded).toBe(true)
    expect(change.writes).toEqual([
      {
        recordId: streetDoNotCallRecordId(S1, N3),
        kind: 'doNotCall',
        data: {
          address: '9 Oak Street',
          at: 30,
          label: '9',
          note: 'Side unit',
        },
      },
    ])
  })

  it('blocks deleting or modifying existing Do Not Call doors (protected and legacy)', () => {
    const view = projectGuestView('space', keys(), baseRecords(), {})
    const deletedProtected = updateStreet(view.territory, OAK, (street) =>
      removeDoor(street, D2)
    )
    expect(
      guestChange(view.territory, deletedProtected, view, guest).writes
    ).toEqual([])

    const deletedLegacy = updateStreet(view.territory, OAK, (street) =>
      removeDoor(street, D3)
    )
    expect(
      guestChange(view.territory, deletedLegacy, view, guest).writes
    ).toEqual([])

    const overwritten = updateStreet(view.territory, OAK, (street) => ({
      ...street,
      doors: street.doors.map((door) =>
        door.id === D2 || door.id === D3
          ? { ...door, outcome: 'spoke', at: 99, by: G }
          : door
      ),
    }))
    expect(
      guestChange(view.territory, overwritten, view, guest).writes
    ).toEqual([])
  })

  it('blocks deleting or modifying existing standalone street Do Not Calls (protected and legacy)', () => {
    const view = projectGuestView('space', keys(false), baseRecords(), {})
    const deletedBoth = {
      ...view.territory,
      doNotCalls: [],
    }
    expect(
      guestChange(view.territory, deletedBoth, view, guest).writes
    ).toEqual([])

    const editedBoth = {
      ...view.territory,
      doNotCalls: view.territory.doNotCalls.map((entry) => ({
        ...entry,
        address: 'Changed',
      })),
    }
    expect(guestChange(view.territory, editedBoth, view, guest).writes).toEqual(
      []
    )
  })

  it('allows updating worked status without tombstoning s.<S>.w', () => {
    const view = projectGuestView('space', keys(false), baseRecords(), {})
    const marked = updateStreet(view.territory, OAK, (street) => ({
      ...street,
      workedAt: 50,
      workedBy: G,
    }))
    const change = guestChange(view.territory, marked, view, guest)
    expect(change.writes).toEqual([
      {
        recordId: workedRecordId(S1),
        kind: 'worked',
        data: { at: 50, by: G, byName: 'Maria' },
      },
    ])
  })
})
