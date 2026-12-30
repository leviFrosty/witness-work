import { describe, expect, it } from 'vitest'

import {
  DEFAULT_ROOM,
  HAT_IDS,
  RARE_HAT_IDS,
  UNCOMMON_HAT_IDS,
  type HatId,
} from '@/types/pet'
import { OPTIC } from './optics'
import { DEMO_SIGN_DATA, type ResolvedRoom } from './room'
import { createRoomSurfaces } from './roomSurfaces'
import { composeScene, type SceneInput } from './scene'

const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 } as const
const room: ResolvedRoom = { ...DEFAULT_ROOM, time: 'night', season: 'summer' }

function sources(
  hat: HatId,
  t = 1200,
  options: Partial<SceneInput> = {},
  owner = 0
) {
  const maps = createRoomSurfaces()
  composeScene(
    {
      room: { ...room, hat },
      pet,
      lampLevel: 0,
      sign: DEMO_SIGN_DATA,
      ...options,
    },
    t,
    undefined,
    undefined,
    maps,
    'gpu'
  )
  const lights: number[] = []
  const { data } = maps.optics
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== ((owner << 3) | OPTIC.accessory)) continue
    if (data[i] || data[i + 1] || data[i + 2]) lights.push(i / 4)
  }
  return lights
}

describe('hat lighting', () => {
  it('isolates the actual emitters from the rest of the collection', () => {
    const emitting = new Set<HatId>([
      'hardhat',
      'flowers',
      'cone',
      'umbrella',
      'sailboat',
      ...UNCOMMON_HAT_IDS,
      ...RARE_HAT_IDS,
    ])
    emitting.delete('meadow')
    for (const hat of HAT_IDS) {
      const count = sources(hat).length
      expect(count > 0, hat).toBe(emitting.has(hat))
      expect(count, hat).toBeLessThan(40)
    }
  })

  it.each(['balloon', 'bowl', 'train', 'propeller', 'fig'] as const)(
    'moves %s lights with the art and freezes both under Reduce Motion',
    (hat) => {
      const still = sources(hat, 0)
      expect(sources(hat, 1000)).not.toEqual(still)
      expect(sources(hat, 1000, { reduceMotion: true })).toEqual(still)
    }
  )

  it('extinguishes a caught firefly and a lowered flag', () => {
    expect(sources('frog', 1200, { hatPatMs: 600 })).toEqual([])
    expect(
      sources('frog', 1200, { room: { ...room, hat: 'frog', time: 'day' } })
    ).toEqual([])
    expect(sources('mailbox', 1200, { hatLife: { wentOut: false } })).toEqual(
      []
    )
  })

  it('lights fig buds from the day the sapling is bought', () => {
    expect(sources('fig', 1200, { hatLife: { growth: 0 } })).toHaveLength(1)
    expect(sources('fig').length).toBeGreaterThan(1)
  })

  it('keeps the four headlamp pixels on the correct owner', () => {
    const visitor = { visitors: [{ ...pet, hat: 'hardhat' }] }
    expect(sources('none', 0, visitor, 1)).toHaveLength(4)
    expect(sources('none', 0, visitor)).toHaveLength(0)
    expect(sources('hardhat')).toHaveLength(4)
  })
})
