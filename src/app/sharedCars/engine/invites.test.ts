import { randomBytes as nodeRandomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpaceError } from '@/lib/sharedSpaces/client'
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

let server: FakeSpacesServer

beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  server = createFakeSpacesServer({ now: () => Date.now() })
})

afterEach(() => {
  vi.restoreAllMocks()
})

const { person, invite, sharedCar } = enginePeople(() => server, random)

describe('joinCar conflict recovery', () => {
  it('keeps the joining mark and recovers key trust via sync when isMember transiently fails after conflict', async () => {
    const anna = person('Anna')
    const joe = person('Joe')
    const spaceId = await sharedCar(anna)
    const first = await invite(anna, spaceId, joe)

    joe.loseNext('join')
    await expect(joe.engine.joinCar(first)).rejects.toMatchObject({
      code: 'network',
    })
    expect(joe.keyring.epochs(spaceId)).toEqual([])
    expect(joe.store.getState().joining[spaceId]).toBeDefined()

    const second = await invite(anna, spaceId, joe)
    joe.hooks.before = (op) => {
      if (op === 'sync') throw new SpaceError('network')
    }
    await expect(joe.engine.joinCar(second)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(joe.car(spaceId)).toBeUndefined()
    expect(joe.store.getState().joining[spaceId]).toBeDefined()

    joe.hooks.before = undefined
    expect(await joe.engine.sync()).toEqual({ [spaceId]: 'synced' })
    expect(joe.keyring.key(spaceId, 1)).toEqual(anna.keyring.key(spaceId, 1))
    expect(joe.car(spaceId).trips).toHaveLength(2)
    expect(joe.store.getState().joining).toEqual({})

    await anna.engine.syncCar(spaceId)
    expect(
      anna
        .car(spaceId)
        .members.map((m) => m.name)
        .sort()
    ).toEqual(['Anna', 'Joe'])
  })

  it('recovers when re-tapping the invite after a transient isMember failure on join conflict', async () => {
    const anna = person('Anna')
    const joe = person('Joe')
    const spaceId = await sharedCar(anna)
    const first = await invite(anna, spaceId, joe)

    joe.loseNext('join')
    await expect(joe.engine.joinCar(first)).rejects.toMatchObject({
      code: 'network',
    })

    const second = await invite(anna, spaceId, joe)
    joe.hooks.before = (op) => {
      if (op === 'sync') throw new SpaceError('network')
    }
    await expect(joe.engine.joinCar(second)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(joe.car(spaceId)).toBeUndefined()
    expect(joe.store.getState().joining[spaceId]).toBeDefined()

    joe.hooks.before = undefined
    await joe.engine.joinCar(second)
    expect(joe.keyring.key(spaceId, 1)).toEqual(anna.keyring.key(spaceId, 1))
    expect(joe.car(spaceId).trips).toHaveLength(2)
    expect(joe.store.getState().joining).toEqual({})
    expect(await joe.engine.syncCar(spaceId)).toBe('synced')
  })
})
