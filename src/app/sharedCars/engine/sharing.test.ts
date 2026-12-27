import { randomBytes as nodeRandomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpaceError } from '@/lib/sharedSpaces/client'
import { deriveSpaceMember } from '@/lib/sharedSpaces/crypto'
import { memberRecordId } from '@/lib/sharedSpaces/records'
import {
  createFakeSpacesServer,
  type FakeSpacesServer,
} from '@/lib/sharedSpaces/testing/fakeSpacesServer'
import { enginePeople } from '@/app/sharedCars/testing/enginePeople'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)

const random = (length: number) => new Uint8Array(nodeRandomBytes(length))
const DAY = 24 * 60 * 60 * 1000

let server: FakeSpacesServer

beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  server = createFakeSpacesServer({ now: () => Date.now() })
})

afterEach(() => {
  vi.restoreAllMocks()
})

const { person, ownCar, storedIds } = enginePeople(() => server, random)

function fastDevice(name: string, ahead: number) {
  const clock = { skew: 0, calibrations: 0 }
  const made = new Set<number>()
  const corrected = new Map<number, number>()
  const syncNow = () => Date.now() + clock.skew
  const correct = (stamp: number) => corrected.get(stamp) ?? stamp
  const stamp = (previous = 0) => {
    const next = Math.max(Math.floor(syncNow()), correct(previous) + 1)
    if (clock.skew !== 0) made.add(next)
    return next
  }
  const who = person(name, {
    syncNow,
    overrides: {
      stamp,
      refreshClock: async () => {
        clock.calibrations += 1
        for (const value of made) corrected.set(value, value - clock.skew)
        made.clear()
        clock.skew = 0
      },
      correctStamp: correct,
    },
  })
  return {
    who,
    clock,
    corrected,
    runAhead: () => {
      clock.skew = ahead
    },
  }
}

describe('initial share clock-skew retry', () => {
  it('restamps the owner member record after clock calibration and uploads it', async () => {
    const fast = fastDevice('Anna', 3 * DAY)
    const anna = fast.who
    ownCar(anna)
    fast.runAhead()

    const { spaceId } = await anna.engine.shareCar('car-1')
    const memberId = deriveSpaceMember(anna.seed, spaceId).memberId
    const ownId = memberRecordId(memberId)

    expect(fast.clock.calibrations).toBe(1)
    expect(server.isDeleted(spaceId)).toBe(false)
    expect(storedIds(spaceId)).toContain(ownId)
    expect(anna.car(spaceId).pendingPuts).toEqual([])
    expect(anna.status.getState().cars[spaceId]?.held ?? 0).toBe(0)
    const mine = anna
      .car(spaceId)
      .memberRecords.find((m) => m.memberId === memberId)!
    expect(mine.updatedAt).toBeLessThan(Date.now() + 1000)
    expect(server.spaces.get(spaceId)?.records.get(ownId)?.stamp).toBe(
      mine.updatedAt
    )
  })

  it('persists the corrected member stamp on seeding so a resumed share does not revert to the skewed stamp', async () => {
    const fast = fastDevice('Anna', 3 * DAY)
    const anna = fast.who
    ownCar(anna)
    fast.runAhead()

    let puts = 0
    anna.hooks.beforePut = () => {
      puts += 1
      if (puts === 2) throw new SpaceError('network')
    }

    await expect(anna.engine.shareCar('car-1')).rejects.toMatchObject({
      code: 'network',
    })
    const [spaceId] = Object.keys(anna.store.getState().seeding)
    expect(spaceId).toBeDefined()
    expect(
      anna.store.getState().seeding[spaceId].member?.updatedAt
    ).toBeLessThan(Date.now() + 1000)

    anna.hooks.beforePut = undefined
    fast.corrected.clear()

    await anna.engine.sync()
    const memberId = deriveSpaceMember(anna.seed, spaceId).memberId
    const ownId = memberRecordId(memberId)
    expect(storedIds(spaceId)).toContain(ownId)
    expect(anna.car(spaceId).pendingPuts).toEqual([])
    expect(anna.car(spaceId).memberRecords[0].updatedAt).toBeLessThan(
      Date.now() + 1000
    )
  })

  it('restamps both mileage and member records when the clock was ahead before creating the vehicle', async () => {
    const fast = fastDevice('Anna', 3 * DAY)
    const anna = fast.who
    fast.runAhead()
    ownCar(anna)

    const { spaceId } = await anna.engine.shareCar('car-1')
    const memberId = deriveSpaceMember(anna.seed, spaceId).memberId
    const ownId = memberRecordId(memberId)

    expect(fast.clock.calibrations).toBe(1)
    expect(server.isDeleted(spaceId)).toBe(false)
    expect(storedIds(spaceId)).toContain(ownId)
    expect(anna.car(spaceId).pendingPuts).toEqual([])
    expect(anna.car(spaceId).memberRecords[0].updatedAt).toBeLessThan(
      Date.now() + 1000
    )
  })
})
