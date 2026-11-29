import { describe, expect, it } from 'vitest'

import { opaqueBounds } from '@/lib/pixelArt'
import { BIG_HAT_IDS, RARE_HAT_IDS, UNCOMMON_HAT_IDS } from '@/types/pet'

import {
  composeScene,
  DEMO_SIGN_DATA,
  PET_SPECIES_IDS,
  type ResolvedRoom,
  type SceneInput,
} from '.'

const BASE_ROOM: ResolvedRoom = {
  time: 'day',
  season: 'summer',
  wallColor: 'sand',
  wallPattern: 'plain',
  floor: 'wood',
  bed: 'rug',
  shelf: 'scrolls',
  lamp: 'clay',
  sign: 'none',
}

const makeInput = (
  over: Partial<SceneInput> = {},
  room: Partial<ResolvedRoom> = {}
): SceneInput => ({
  room: { ...BASE_ROOM, ...room },
  sign: DEMO_SIGN_DATA,
  lampLevel: 5,
  pet: { species: 'lion', coat: 'default', mood: 'happy', seed: 1 },
  ...over,
})

describe('pet scene composition smoke test', () => {
  it('renders every species without throwing', () => {
    for (const species of PET_SPECIES_IDS) {
      const frame = composeScene(
        makeInput({
          pet: { species, coat: 'default', mood: 'happy', seed: 1 },
        }),
        0
      )
      expect(opaqueBounds(frame)).not.toBeNull()
    }
  })

  it('renders every hat variant without throwing', () => {
    for (const hat of [...UNCOMMON_HAT_IDS, ...RARE_HAT_IDS, ...BIG_HAT_IDS]) {
      const frame = composeScene(makeInput({}, { hat }), 500)
      expect(opaqueBounds(frame)).not.toBeNull()
    }
  })
})
