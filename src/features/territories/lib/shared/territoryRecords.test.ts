import { describe, expect, it } from 'vitest'
import {
  doNotCallData,
  doorData,
  readDoNotCallData,
  readDoorData,
  readTerritoryData,
  readWorkedData,
  sameData,
  territoryData,
  workedData,
} from '@/features/territories/lib/shared/territoryRecords'

describe('territoryRecords empty-string optional fields', () => {
  it('omits empty optional fields in territoryData and round-trips cleanly', () => {
    const serialized = territoryData(
      {
        id: 't1',
        number: '12',
        name: '',
        link: '',
        checkedOutAt: 100,
        createdAt: 100,
      },
      true
    )
    expect('name' in serialized).toBe(false)
    expect('link' in serialized).toBe(false)

    const readBack = readTerritoryData(serialized)
    expect(readBack).not.toBeNull()
    expect(
      sameData(serialized, territoryData(readBack!, readBack!.houseRecords))
    ).toBe(true)
  })

  it('omits empty byName in workedData and readWorkedData', () => {
    const serialized = workedData(500, 'm1', '')
    expect('byName' in serialized).toBe(false)
    expect(serialized).toEqual({ at: 500, by: 'm1' })

    const readFromEmpty = readWorkedData({ at: 500, by: 'm1', byName: '' })
    expect('byName' in readFromEmpty).toBe(false)
    expect(
      sameData(
        serialized,
        workedData(readFromEmpty.at, readFromEmpty.by!, readFromEmpty.byName)
      )
    ).toBe(true)
  })

  it('omits empty description and byName in doorData and readDoorData', () => {
    const serialized = doorData(
      {
        id: 'd1',
        label: '12',
        outcome: 'notHome',
        at: 500,
        tries: 1,
        description: '',
      },
      'm1',
      ''
    )
    expect('description' in serialized).toBe(false)
    expect('byName' in serialized).toBe(false)

    const readFromEmpty = readDoorData({
      ...serialized,
      description: '',
      byName: '',
    })
    expect(readFromEmpty).not.toBeNull()
    expect('description' in readFromEmpty!).toBe(false)
    expect('byName' in readFromEmpty!).toBe(false)
    expect(
      sameData(
        serialized,
        doorData(
          { id: 'd1', ...readFromEmpty! },
          readFromEmpty!.by!,
          readFromEmpty!.byName
        )
      )
    ).toBe(true)
  })

  it('omits empty label in doNotCallData and round-trips cleanly', () => {
    const serialized = doNotCallData({
      id: 'dnc1',
      address: '12 Oak St',
      at: 500,
      label: '',
    })
    expect('label' in serialized).toBe(false)

    const readBack = readDoNotCallData(serialized)
    expect(readBack).not.toBeNull()
    expect(
      sameData(serialized, doNotCallData({ id: 'dnc1', ...readBack! }))
    ).toBe(true)
  })
})
