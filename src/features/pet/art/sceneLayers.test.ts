import { describe, expect, it } from 'vitest'
import { pixelAt } from '@/lib/pixelArt'
import { DEFAULT_ROOM, defaultCoatFor, PET_SPECIES_IDS } from '@/types/pet'
import { darken } from './fx'
import { SCENE_W, SPRITE_SIZE, VISITOR_SPOTS } from './layout'
import { OPTIC } from './optics'
import { DEMO_SIGN_DATA, roomLayerMasks, type ResolvedRoom } from './room'
import { lampLightHeight, lampLightOrigin } from './room/lamp'
import { createRoomSurfaces } from './roomSurfaces'
import { composeScene, petFrame, type SceneInput } from './scene'

const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 } as const
const room: ResolvedRoom = { ...DEFAULT_ROOM, time: 'night', season: 'autumn' }
const scene: SceneInput = { room, sign: DEMO_SIGN_DATA, lampLevel: 0, pet }

function draw(
  input: SceneInput,
  time: number,
  origin?: readonly [number, number]
) {
  const maps = createRoomSurfaces()
  const frame = origin && { ...petFrame(pet, time), origin }
  const art = composeScene(input, time, undefined, frame, maps)
  return { art, ...maps }
}

describe('live room layers', () => {
  it.each(PET_SPECIES_IDS)('preserves %s eyes for both owners', (species) => {
    const actor = { ...pet, species, coat: defaultCoatFor(species) }
    const input = { ...scene, pet: actor, visitors: [actor] }
    const { optics, material, art } = draw(input, 1000)
    expect(art.data).toEqual(composeScene(input, 1000).data)
    const counts = [0, 0]
    material.data.forEach((surface, index) => {
      const offset = index * 4
      const tag = optics.data[offset + 3]
      if ((tag & 7) !== OPTIC.eye) return
      counts[tag >> 3]++
      expect(surface).toBe(tag >> 3 ? VISITOR_SPOTS[0][1] + SPRITE_SIZE + 3 : 1)
      expect([...optics.data.subarray(offset, offset + 3)]).toEqual([0, 0, 0])
    })
    expect(counts).toEqual(species === 'dog' ? [4, 4] : [8, 8])
  })

  it('keeps the candle base fixed and excludes the lamp from shadow receivers', () => {
    for (const lampLevel of [0, 2, 5]) {
      const [, flameY] = lampLightOrigin('candle', lampLevel)
      expect(flameY + lampLightHeight('candle', lampLevel)).toBe(76)
      const { material } = draw(
        { ...scene, lampLevel, room: { ...room, lamp: 'candle' } },
        0
      )
      expect(material.data[74 * SCENE_W + 126]).toBe(3)
      expect(material.data[82 * SCENE_W + 110]).toBe(0)
    }
    const [, standY] = lampLightOrigin('stand', 3)
    expect(standY + lampLightHeight('stand', 3)).toBeGreaterThan(83)
  })

  it('exports the moving silhouette and glass without changing the art', () => {
    const surfaces = createRoomSurfaces()
    const frame = composeScene(scene, 0, undefined, undefined, surfaces)
    expect(frame.data).toEqual(composeScene(scene, 0).data)
    expect(surfaces.material.data[20 * SCENE_W + 30]).toBe(2)
    expect(surfaces.material.data[20 * SCENE_W + 36]).toBe(0)
    expect(surfaces.material.data[26 * SCENE_W + 30]).toBe(0)
    expect(surfaces.material.data[70 * SCENE_W + 68]).toBe(1)
    composeScene({ ...scene, pet: null }, 0, undefined, undefined, surfaces)
    expect(surfaces.material.data.includes(1)).toBe(false)
  })

  it('keeps only visible, open eyes and never makes them light sources', () => {
    const input = {
      ...scene,
      visitors: [{ species: 'dog', coat: 'gold' }],
    } as const
    const maps = createRoomSurfaces()
    const eyes = (time: number, overlap = false) => {
      const frame = overlap
        ? { ...petFrame(pet, time), origin: VISITOR_SPOTS[0] }
        : undefined
      composeScene(input, time, undefined, frame, maps)
      const owners: number[] = []
      maps.material.data.forEach((material, index) => {
        const offset = index * 4
        const tag = maps.optics.data[offset + 3]
        if ((tag & 7) !== OPTIC.eye) return
        expect(material).not.toBe(2)
        expect(
          maps.optics.data.subarray(offset, offset + 3).every((value) => !value)
        ).toBe(true)
        owners.push(tag >> 3)
      })
      return owners.sort()
    }
    const resident = Array(8).fill(0)
    const visitor = Array(4).fill(1)
    expect(eyes(1000)).toEqual([...resident, ...visitor])
    expect(eyes(1000, true)).toEqual(resident)
    expect(eyes(3400)).toEqual(visitor)
  })

  it.each([
    ['paradise', 2000, [24, 15]],
    ['star', 300, [24, 6]],
  ] as const)('keeps %s behind pets in the window', (event, time, origin) => {
    const outside = { ...scene, pet: null }
    const moments = { [event]: true }
    const empty = draw(outside, time)
    const animated = draw({ ...outside, moments }, time)
    const idle = draw(scene, time, origin)
    const shown = draw({ ...scene, moments }, time, origin)
    let covered = 0
    shown.material.data.forEach((material, index) => {
      const col = index % SCENE_W
      const row = Math.floor(index / SCENE_W)
      if (pixelAt(empty.art, col, row) === pixelAt(animated.art, col, row))
        return
      expect(empty.material.data[index]).toBe(2)
      if (material !== 1) return
      covered++
      expect(pixelAt(shown.art, col, row)).toBe(pixelAt(idle.art, col, row))
    })
    expect(covered).toBeGreaterThan(0)
  })

  it('lights a pet in front of the window like the same pet against a wall', () => {
    const pane = draw(scene, 1000, [24, 15])
    const wall = draw(scene, 1000, [84, 15])
    expect(pane.material.data[31 * SCENE_W + 40]).toBe(1)
    expect(pixelAt(pane.art, 40, 31)).toBe(pixelAt(wall.art, 100, 31))
  })

  it.each(['hammock', 'clam', 'bathtub'] as const)(
    'keeps the rocker behind the %s in art and lighting',
    (bed) => {
      const input = { ...scene, room: { ...room, bed }, pet: null }
      const plain = draw(input, 350)
      const rocker = draw(
        { ...input, room: { ...input.room, study: 'rocker' } },
        350
      )
      const mask = roomLayerMasks(input.room, scene.sign).bed
      expect(
        mask.data.findIndex((covered, index) => {
          if (!covered) return false
          const col = index % SCENE_W
          const row = Math.floor(index / SCENE_W)
          return (
            pixelAt(plain.art, col, row) !== pixelAt(rocker.art, col, row) ||
            plain.material.data[index] !== rocker.material.data[index] ||
            plain.relief.data[index] !== rocker.relief.data[index] ||
            plain.optics.data[index * 4 + 3] !==
              rocker.optics.data[index * 4 + 3]
          )
        })
      ).toBe(-1)
    }
  )

  it.each(['bookcase', 'rocker'] as const)(
    'keeps aurora and pond effects behind the %s and other solids',
    (study) => {
      const interior = { ...room, study, lamp: 'stand' } as const
      const plain = draw({ ...scene, room: interior }, 350)
      darken(plain.art, 0.6)
      const lit = draw(
        {
          ...scene,
          room: { ...interior, wallPattern: 'aurora', floor: 'koi' },
          hatCoinsMs: 0,
        },
        350
      )
      expect(
        lit.material.data.findIndex((material, index) => {
          if (!material) return false
          const col = index % SCENE_W
          const row = Math.floor(index / SCENE_W)
          return (
            pixelAt(plain.art, col, row) !== pixelAt(lit.art, col, row) ||
            plain.optics.data[index * 4 + 3] !== lit.optics.data[index * 4 + 3]
          )
        })
      ).toBe(-1)
    }
  )
})
