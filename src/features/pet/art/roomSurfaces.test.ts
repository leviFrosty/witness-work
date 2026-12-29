import { describe, expect, it } from 'vitest'
import { createBuffer } from '@/lib/pixelArt'
import { OPTIC } from './optics'
import { overlay, stampLayer } from './roomSurfaces'
import {
  BED_IDS,
  DEFAULT_ROOM,
  FLOOR_IDS,
  LAMP_IDS,
  SHELF_IDS,
  STUDY_IDS,
  WALL_PATTERNS,
} from '@/types/pet'
import {
  composeScene,
  createRoomSurfaces,
  DEMO_SIGN_DATA,
  petFrame,
  SCENE_W,
  VISITOR_SPOTS,
  type ResolvedRoom,
  type SceneInput,
} from '.'

const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 } as const
const room: ResolvedRoom = { ...DEFAULT_ROOM, time: 'day', season: 'autumn' }
const scene: SceneInput = { room, sign: DEMO_SIGN_DATA, lampLevel: 3, pet }
const at = (col: number, row: number) => row * SCENE_W + col

function materialOf(options: Partial<ResolvedRoom> = {}) {
  const surfaces = createRoomSurfaces()
  composeScene(
    { ...scene, pet: null, room: { ...room, ...options } },
    0,
    undefined,
    undefined,
    surfaces
  )
  return (col: number, row: number) => surfaces.material.data[at(col, row)]
}

describe('pixel room material', () => {
  it('retains the last distinct casting plane through repaint and non-casting overlays', () => {
    const maps = createRoomSurfaces()
    const layer = createBuffer(2, 1)
    layer.data[3] = 255
    const stamp = (material: number) => {
      stampLayer(maps, layer, { ...overlay, material })
      return [maps.material.data[0], maps.underlay.data[0]]
    }
    expect(stamp(134)).toEqual([134, 0])
    expect(stamp(78)).toEqual([78, 134])
    expect(stamp(78)).toEqual([78, 134])
    expect(stamp(144 + 74)).toEqual([218, 134])
    expect(stamp(1)).toEqual([1, 218])
    expect(stamp(0)).toEqual([0, 1])
    expect(stamp(2)).toEqual([2, 1])
    expect(stamp(3)).toEqual([3, 1])
    expect(stamp(4 + 83)).toEqual([87, 0])
    expect(maps.underlay.data[1]).toBe(0)
  })

  it('restores static overlaps after the resident moves off the bookcase', () => {
    const maps = createRoomSurfaces()
    const input = { ...scene, room: { ...room, study: 'bookcase' } } as const
    const index = at(35, 46)
    const draw = (left: number) => {
      const frame = { ...petFrame(pet, 0), origin: [left, 30] as const }
      composeScene(input, 0, undefined, frame, maps)
      return [maps.material.data[index], maps.underlay.data[index]]
    }
    expect(draw(52)).toEqual([78, 134])
    expect(draw(19)).toEqual([1, 78])
    expect(draw(52)).toEqual([78, 134])
  })

  it('retains moving study geometry behind the hammock', () => {
    const maps = createRoomSurfaces()
    const input = {
      ...scene,
      pet: null,
      room: { ...room, bed: 'hammock', study: 'rocker' },
    } as const
    composeScene(input, 350, undefined, undefined, maps)
    expect(
      maps.underlay.data.some(
        (code, index) => code === 4 + 74 && maps.material.data[index] === 4 + 94
      )
    ).toBe(true)
  })

  it.each(['koi', 'lilypond', 'shore', 'wood'] as const)(
    'reflects only exposed water on %s',
    (floor) => {
      const surfaces = createRoomSurfaces()
      composeScene(
        { ...scene, room: { ...room, floor, study: 'desk' } },
        0,
        undefined,
        undefined,
        surfaces
      )
      let water = 0
      for (
        let index = at(0, 62);
        index < surfaces.material.data.length;
        index++
      ) {
        if (surfaces.optics.data[index * 4 + 3] !== OPTIC.glass) continue
        expect(surfaces.material.data[index]).toBe(0)
        water++
      }
      expect(water > 0).toBe(floor !== 'wood')
      expect(surfaces.optics.data[at(23, 70) * 4 + 3]).not.toBe(OPTIC.glass)
      expect(surfaces.optics.data[at(68, 85) * 4 + 3]).not.toBe(OPTIC.glass)
    }
  )

  it('keeps gaps, shading and the rug open between opaque furniture pixels', () => {
    const sample = materialOf({ study: 'desk' })
    expect(sample(23, 70)).toBe(4 + 74)
    expect(sample(35, 70)).toBe(0)
    expect(sample(35, 74)).toBe(0)
    expect(sample(35, 60)).toBe(4 + 74)
    expect(sample(120, 91)).toBe(4 + 92)
    expect(sample(136, 84)).toBe(0)
    expect(sample(169, 59)).toBe(4 + 88)
    expect(sample(169, 87)).toBe(4 + 88)
    expect(sample(68, 85)).toBe(0)
    expect(sample(87, 32)).toBe(128 + 6)
    expect(sample(71, 36)).toBe(0)
    expect(sample(148, 19)).toBe(128 + 2)
    expect(materialOf({ sign: 'none' })(148, 19)).toBe(0)
  })

  it('shares a baseline across seats, raised backs and foreground rims', () => {
    const cushion = materialOf({ bed: 'cushion' })
    expect(cushion(68, 85)).toBe(144 + 94)
    expect(cushion(68, 93)).toBe(4 + 94)
    const basket = materialOf({ bed: 'basket' })
    expect(basket(68, 84)).toBe(144 + 92)
    expect(basket(68, 77)).toBe(4 + 92)
    expect(basket(68, 87)).toBe(4 + 92)
    const clam = materialOf({ bed: 'clam' })
    expect(clam(68, 63)).toBeGreaterThan(4)
    expect(clam(68, 81) - 144).toBe(clam(68, 63) - 4)
    const hammock = materialOf({ bed: 'hammock' })
    expect(hammock(68, 79)).toBe(144 + 94)
    expect(hammock(33, 71)).toBe(4 + 94)
    expect(hammock(68, 92)).toBe(0)
  })

  it('excludes water, wakes, scattered leaves and soap bubbles', () => {
    const pool = materialOf({ bed: 'pool' })
    expect(pool(68, 80)).toBe(0)
    expect(pool(49, 81)).toBe(0)
    expect(pool(49, 79)).toBe(4 + 81)
    expect(pool(68, 91)).toBeGreaterThan(4)
    expect(materialOf({ bed: 'hotspring' })(68, 80)).toBe(0)
    expect(materialOf({ bed: 'leafpile' })(33, 94)).toBe(0)
    expect(materialOf({ bed: 'bathtub' })(42, 57)).toBe(0)
  })

  it('lets a worn hat, outlined visitors and the bed front cover earlier layers', () => {
    const surfaces = createRoomSurfaces()
    const frame = { ...petFrame(pet, 0), origin: [71, 34] as const }
    composeScene(scene, 0, undefined, frame, surfaces)
    const shelf = surfaces.material.data.slice(at(0, 24), at(0, 35))
    composeScene(
      { ...scene, room: { ...room, hat: 'tophat' } },
      0,
      undefined,
      frame,
      surfaces
    )
    expect(
      shelf.some(
        (code, index) =>
          code === 134 &&
          surfaces.material.data[at(0, 24) + index] === 1 &&
          surfaces.underlay.data[at(0, 24) + index] === code
      )
    ).toBe(true)
    composeScene(
      {
        ...scene,
        pet: null,
        room: { ...room, study: 'bookcase' },
        visitors: VISITOR_SPOTS.map(() => ({
          ...pet,
          outlined: true,
          hat: 'tophat',
        })),
      },
      0,
      undefined,
      undefined,
      surfaces
    )
    expect(surfaces.material.data.includes(1)).toBe(false)
    expect(surfaces.material.data[at(40, 65)]).toBe(4 + 81)
    expect(surfaces.material.data[at(120, 80)]).toBe(4 + 92)
    composeScene(
      { ...scene, room: { ...room, bed: 'basket' } },
      0,
      undefined,
      { ...frame, origin: [52, 60] },
      surfaces
    )
    expect(surfaces.material.data[at(68, 84)]).toBe(1)
    expect(surfaces.underlay.data[at(68, 84)]).toBe(144 + 92)
    expect(surfaces.material.data[at(68, 87)]).toBe(4 + 92)
    expect(surfaces.underlay.data[at(68, 87)]).toBe(1)
  })

  it('keeps each buddy and hat at a stable casting depth, then clears departures', () => {
    const maps = createRoomSurfaces()
    const visitors = VISITOR_SPOTS.map(() => ({ ...pet, hat: 'tophat' }))
    const input = { ...scene, visitors }
    for (const time of [0, 1300]) {
      composeScene(input, time, undefined, undefined, maps)
      const owners = new Set<number>()
      const hats = new Set<number>()
      const wrongDepth = maps.material.data.some((material, index) => {
        const tag = maps.optics.data[index * 4 + 3]
        const owner = tag >> 3
        if (!owner) return false
        if ((tag & 7) === 6) hats.add(owner)
        else owners.add(owner)
        return material !== 4 + VISITOR_SPOTS[owner - 1][1] + 31
      })
      expect(wrongDepth).toBe(false)
      expect(owners.size).toBe(visitors.length)
      expect(hats.has(1)).toBe(true)
    }
    composeScene(scene, 0, undefined, undefined, maps)
    expect(
      maps.optics.data.some((byte, index) => index % 4 === 3 && byte >= 8)
    ).toBe(false)
    expect(maps.material.data[at(98, 68)]).toBe(0)
  })

  it.each([
    ['rocker', { study: 'rocker' }, 350],
    ['carriage', { study: 'typewriter' }, 800],
    ['page', { study: 'lampdesk' }, 3600],
    ['bunny', { study: 'fort' }, 1700],
    ['hourglass', { shelf: 'hourglass' }, 12200],
    ['volcano', { shelf: 'volcano' }, 80],
    ['boat', { bed: 'pool' }, 800],
    ['blooms', { bed: 'flowerbed' }, 800],
  ] as const)(
    'moves the %s without leaving stale geometry',
    (_, options, time) => {
      const surfaces = createRoomSurfaces()
      const input = {
        ...scene,
        pet: null,
        room: { ...room, ...options },
        hatPatMs: 0,
        hatCoinsMs: 0,
      }
      const draw = (tMs: number) => {
        composeScene(input, tMs, undefined, undefined, surfaces)
        return surfaces.material.data.slice()
      }
      const initial = draw(0)
      const covered = surfaces.underlay.data.slice()
      const moved = draw(time)
      expect(
        moved.some(
          (code, index) =>
            code !== initial[index] && (code >= 4 || initial[index] >= 4)
        )
      ).toBe(true)
      expect(draw(0)).toEqual(initial)
      expect(surfaces.underlay.data).toEqual(covered)
    }
  )
})

describe('pixel room relief', () => {
  it('separates support planes, painted details, raised edges and open gaps', () => {
    const surfaces = createRoomSurfaces()
    composeScene(scene, 1000, undefined, undefined, surfaces)
    const sample = (col: number, row: number) =>
      surfaces.relief.data[at(col, row)]
    expect(sample(30, 20) & 128).toBeTruthy()
    expect(sample(36, 20)).toBeGreaterThan(0)
    expect(sample(36, 44)).toBeGreaterThan(sample(36, 20))
    expect(sample(148, 19) & 128).toBeTruthy()
    expect(sample(87, 32)).toBeGreaterThan(sample(40, 85) & 15)
    expect(sample(71, 36)).toBe(0)
    expect(sample(120, 91) & 15).toBeGreaterThan(0)
    expect(sample(136, 84)).toBe(16)
    expect(sample(122, 76) & 112).toBe(32)
    expect(sample(122, 76) & 15).toBeGreaterThan(sample(132, 76) & 15)
    expect(sample(166, 87) & 15).toBeGreaterThan(0)
    const base = surfaces.relief.data.slice()
    composeScene(
      { ...scene, room: { ...room, time: 'night' } },
      1000,
      undefined,
      undefined,
      surfaces
    )
    expect(surfaces.relief.data).toEqual(base)
  })

  it('follows grounded feet, clears lift and movement, and restores covered layers', () => {
    const surfaces = createRoomSurfaces()
    const frame = petFrame(pet, 1000)
    const draw = (left: number, top: number) => {
      composeScene(
        scene,
        1000,
        undefined,
        { ...frame, origin: [left, top] },
        surfaces
      )
    }
    draw(52, 52)
    const base = surfaces.relief.data.slice()
    expect(base[at(68, 70)] & 128).toBeTruthy()
    expect(base[at(68, 70)] & 15).toBe(0)
    expect(base[at(68, 82)] & 15).toBeGreaterThan(1)
    draw(77, 52)
    expect(surfaces.relief.data[at(68, 82)]).toBe(17)
    expect(surfaces.relief.data[at(93, 82)]).toBe(base[at(68, 82)])
    draw(52, 40)
    expect(surfaces.relief.data[at(68, 70)] & 15).toBe(0)
    expect(surfaces.relief.data[at(68, 82)]).toBe(17)
    draw(52, 52)
    expect(surfaces.relief.data).toEqual(base)
  })

  it('keeps visitor and gift contacts in draw order, without stale occluders', () => {
    const surfaces = createRoomSurfaces()
    const visitors = VISITOR_SPOTS.map(
      () => ({ species: 'dog', coat: 'default' }) as const
    )
    composeScene(scene, 1000, undefined, undefined, surfaces)
    const base = surfaces.relief.data.slice()
    const furnished = {
      ...scene,
      visitors: visitors.slice(0, 1),
      room: { ...room, study: 'bookcase', bed: 'basket', shelf: 'books' },
      moments: { gift: 'fig', sill: ['lily'] },
    } as const
    composeScene(furnished, 1000, undefined, undefined, surfaces)
    expect(surfaces.relief.data[at(97, 80)] & 15).toBeGreaterThan(3)
    expect(surfaces.relief.data[at(97, 88)] & 15).toBeGreaterThan(3)
    expect(surfaces.material.data[at(25, 43)]).toBe(128 + 10)
    expect(surfaces.relief.data[at(25, 43)] & 15).toBeGreaterThan(6)
    expect(surfaces.relief.data[at(68, 87)] & 15).toBeGreaterThan(3)
    expect(surfaces.relief.data[at(30, 54)]).not.toBe(base[at(30, 54)])
    composeScene({ ...scene, visitors }, 1000, undefined, undefined, surfaces)
    expect(surfaces.relief.data[at(120, 80)]).toBe(base[at(120, 80)])
    composeScene(scene, 1000, undefined, undefined, surfaces)
    expect(surfaces.relief.data).toEqual(base)
    expect(surfaces.material.data[at(25, 43)]).toBe(2)
  })

  it('matches the canvas art for all furnishing options and keeps animated geometry live', () => {
    const surfaces = createRoomSurfaces()
    const count = Math.max(
      BED_IDS.length,
      FLOOR_IDS.length,
      LAMP_IDS.length,
      SHELF_IDS.length,
      STUDY_IDS.length,
      WALL_PATTERNS.length
    )
    for (let index = 0; index < count; index++) {
      const input = {
        ...scene,
        room: {
          ...room,
          bed: BED_IDS[index % BED_IDS.length],
          floor: FLOOR_IDS[index % FLOOR_IDS.length],
          wallPattern: WALL_PATTERNS[index % WALL_PATTERNS.length],
          lamp: LAMP_IDS[index % LAMP_IDS.length],
          shelf: SHELF_IDS[index % SHELF_IDS.length],
          study: STUDY_IDS[index % STUDY_IDS.length],
        },
      }
      const art = composeScene(input, 800, undefined, undefined, surfaces)
      const fallback = composeScene(input, 800)
      expect(
        art.data.every((value, pixel) => value === fallback.data[pixel])
      ).toBe(true)
      expect(surfaces.relief.data.every((value) => (value & 112) <= 32)).toBe(
        true
      )
      expect(
        surfaces.material.data.every(
          (code) => code <= 103 || (code >= 129 && code <= 243)
        )
      ).toBe(true)
    }
    const rocking = { ...scene, room: { ...room, study: 'rocker' } } as const
    composeScene(rocking, 0, undefined, undefined, surfaces)
    const original = surfaces.relief.data.slice()
    composeScene(rocking, 350, undefined, undefined, surfaces)
    expect(surfaces.relief.data.slice(at(0, 49), at(0, 75))).not.toEqual(
      original.slice(at(0, 49), at(0, 75))
    )
    composeScene(rocking, 0, undefined, undefined, surfaces)
    expect(surfaces.relief.data).toEqual(original)
  })
})
