import { describe, expect, it } from 'vitest'
import { readRgb, type PixelBuffer } from '@/lib/pixelArt'
import { DEFAULT_ROOM, LAMP_IDS, WALL_PATTERNS } from '@/types/pet'
import {
  applyLighting,
  composeScene,
  createRoomSurfaces,
  DEMO_SIGN_DATA,
  drawRoomBase,
  LAMPS,
  lampProfile,
  lampSprite,
  petFrame,
  SCENE_W,
  type ResolvedRoom,
  type SceneInput,
} from '.'
import { OPTIC } from './optics'
import { FORT_BULBS, FORT_LANTERN } from './room/fort'

const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 } as const
const room: ResolvedRoom = { ...DEFAULT_ROOM, time: 'day', season: 'summer' }
const scene: SceneInput = {
  room,
  sign: DEMO_SIGN_DATA,
  lampLevel: 0,
  pet: null,
}
const category = (optics: PixelBuffer, col: number, row: number) =>
  optics.data[(row * SCENE_W + col) * 4 + 3] & 7

function sources(optics: PixelBuffer) {
  const result: number[] = []
  const data = optics.data
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset] || data[offset + 1] || data[offset + 2])
      result.push(offset / 4)
  }
  return result
}

describe('room optics', () => {
  it.each(LAMP_IDS)('defers lighting exactly once for %s on GPU', (lamp) => {
    const input = { ...scene, room: { ...room, lamp }, lampLevel: 3 }
    const maps = createRoomSurfaces()
    const raw = composeScene(input, 400, undefined, undefined, maps, 'gpu')
    const canvas = composeScene(input, 400)
    const upperWall = (frame: PixelBuffer) =>
      frame.data.subarray(0, SCENE_W * 4)
    const base = drawRoomBase(input.room, input.sign)
    expect(upperWall(raw)).toEqual(upperWall(base))
    expect(upperWall(raw)).not.toEqual(upperWall(canvas))
    applyLighting(raw, lamp, input.lampLevel, room.time, 400)
    expect(upperWall(raw)).toEqual(upperWall(canvas))
    const profile = lampProfile(lamp)
    expect(profile.sourceRadius).toBeGreaterThan(0)
    expect(Number.isFinite(profile.beam)).toBe(true)
    expect(Number.isFinite(profile.pulse)).toBe(true)
  })

  it('separates active decor, hat and lamp emitters across changing rooms', () => {
    const maps = createRoomSurfaces()
    const hats = ['cottage', 'carousel', 'dome'] as const
    const count = Math.max(LAMP_IDS.length, WALL_PATTERNS.length)
    for (let index = 0; index < count; index++) {
      const lamp = LAMP_IDS[index % LAMP_IDS.length]
      const hat = hats[index % hats.length]
      const wallPattern = WALL_PATTERNS[index % WALL_PATTERNS.length]
      const input: SceneInput = {
        ...scene,
        pet,
        room: {
          ...room,
          lamp,
          hat,
          wallPattern,
          time: 'night',
          shelf: 'volcano',
          bed: 'basket',
          study: 'lampdesk',
        },
        lampLevel: 5,
        hatCoinsMs: 0,
      }
      composeScene(input, 520, undefined, undefined, maps, 'gpu')
      const emitters = new Set(
        sources(maps.optics).map((pixel) => maps.optics.data[pixel * 4 + 3] & 7)
      )
      expect(emitters.has(OPTIC.lamp), lamp).toBe(true)
      expect(emitters.has(OPTIC.accessory), hat).toBe(true)
      expect(readRgb(maps.optics, 92, 13), wallPattern).not.toBe(0)
      expect(readRgb(maps.optics, 23, 54)).not.toBe(0)
      expect(maps.underlay.data.some((code) => code !== 0)).toBe(true)
    }
    composeScene(scene, 520, undefined, undefined, maps, 'gpu')
    expect(sources(maps.optics)).toEqual([])
    const fresh = createRoomSurfaces()
    composeScene(scene, 520, undefined, undefined, fresh, 'gpu')
    expect(maps.underlay.data).toEqual(fresh.underlay.data)
  })

  it('packs the frontmost material without turning painted highlights or the analytic window into lights', () => {
    const maps = createRoomSurfaces()
    const { optics } = maps
    composeScene(
      {
        ...scene,
        pet,
        visitors: [{ species: 'dog', coat: 'default', hat: 'cap' }],
        room: { ...room, study: 'armchair' },
      },
      0,
      undefined,
      undefined,
      maps
    )
    expect([optics.width, optics.height]).toEqual([180, 100])
    expect(sources(optics)).toEqual([])
    expect(category(optics, 51, 15)).toBe(5)
    expect(category(optics, 36, 15)).toBe(3)
    expect(category(optics, 169, 59)).toBe(2)
    expect(category(optics, 169, 87)).toBe(3)
    expect(category(optics, 35, 55)).toBe(2)
    expect(category(optics, 25, 71)).toBe(3)
    expect(category(optics, 68, 70)).toBe(1)
    expect(category(optics, 98, 68)).toBe(1)
    expect(
      optics.data.some((value, offset) => offset % 4 === 3 && (value & 7) === 6)
    ).toBe(true)
    const frame = { ...petFrame(pet, 0), origin: [52, 68] as const }
    composeScene(
      { ...scene, pet, room: { ...room, bed: 'basket' } },
      0,
      undefined,
      frame,
      maps
    )
    expect(category(optics, 68, 85)).toBe(1)
    expect(category(optics, 68, 86)).toBe(3)
    composeScene(scene, 0, undefined, undefined, maps)
    expect(category(optics, 68, 70)).toBe(0)
    expect(category(optics, 68, 86)).toBe(2)
  })

  it.each(LAMP_IDS)(
    'marks only lit source pixels in the %s lamp, never its housing or smoke',
    (lamp) => {
      const maps = createRoomSurfaces()
      const { optics } = maps
      const { ox, oy } = LAMPS[lamp]
      for (const lampLevel of [5, 1, 0]) {
        composeScene(
          { ...scene, room: { ...room, lamp }, lampLevel },
          400,
          undefined,
          undefined,
          maps
        )
        const sprite = lampSprite(lamp, lampLevel, 400)
        let lit = 0
        let unlit = 0
        for (let row = 0; row < sprite.height; row++) {
          for (let col = 0; col < sprite.width; col++) {
            if (!sprite.data[(row * sprite.width + col) * 4 + 3]) continue
            expect(category(optics, ox + col, oy + row)).toBe(4)
            if (readRgb(optics, ox + col, oy + row)) lit++
            else unlit++
          }
        }
        expect(unlit).toBeGreaterThan(0)
        expect(lit > 0).toBe(lampLevel > 0)
        expect(
          sources(optics).every(
            (index) => (optics.data[index * 4 + 3] & 7) === 4
          )
        ).toBe(true)
        if (!lampLevel) expect(sources(optics)).toEqual([])
      }
    }
  )

  it('tracks the actual ribbons, preserving gaps, occlusion, and reduced motion', () => {
    const maps = createRoomSurfaces()
    const { optics } = maps
    const input = {
      ...scene,
      room: {
        ...room,
        wallPattern: 'aurora',
        time: 'night',
        shelf: 'hourglass',
      },
    } as const
    const art = composeScene(input, 0, undefined, undefined, maps)
    const plain = composeScene(
      { ...input, room: { ...input.room, wallPattern: 'plain' } },
      0
    )
    const lit = sources(optics)
    expect(lit.length).toBeGreaterThan(800)
    expect(lit.length).toBeLessThan(5200)
    expect(Math.max(...optics.data)).toBeLessThanOrEqual(102)
    expect(Math.max(...optics.data)).toBeGreaterThan(45)
    expect(
      lit.every((index) => {
        const col = index % SCENE_W
        const row = Math.floor(index / SCENE_W)
        return (
          row < 52 &&
          category(optics, col, row) === 0 &&
          readRgb(art, col, row) !== readRgb(plain, col, row)
        )
      })
    ).toBe(true)
    const original = optics.data.slice(0, SCENE_W * 52 * 4)
    composeScene(input, 2200, undefined, undefined, maps)
    expect(sources(optics)).not.toEqual(lit)
    composeScene(
      { ...input, reduceMotion: true },
      2200,
      undefined,
      undefined,
      maps
    )
    expect(optics.data.slice(0, original.length)).toEqual(original)
    composeScene(
      { ...input, pet },
      0,
      undefined,
      { ...petFrame(pet, 0), origin: [48, 14] },
      maps
    )
    expect(sources(optics).length).toBeLessThan(lit.length)
    expect(
      sources(optics).every((index) => (optics.data[index * 4 + 3] & 7) === 0)
    ).toBe(true)
  })

  it('moves hot lava with the cone, hides it under fur, and clears it on removal', () => {
    const maps = createRoomSurfaces()
    const { optics } = maps
    const input = { ...scene, room: { ...room, shelf: 'volcano' } } as const
    composeScene(input, 0, undefined, undefined, maps)
    expect(readRgb(optics, 92, 17)).toBe(0xffb347)
    expect(readRgb(optics, 92, 28)).toBe(0)
    composeScene({ ...input, hatPatMs: 0 }, 0, undefined, undefined, maps)
    expect(readRgb(optics, 94, 17)).toBe(0)
    expect(readRgb(optics, 89, 17)).not.toBe(0)
    composeScene({ ...input, hatCoinsMs: 0 }, 520, undefined, undefined, maps)
    expect(readRgb(optics, 92, 13)).not.toBe(0)
    expect(category(optics, 92, 13)).toBe(0)
    expect(maps.material.data[SCENE_W * 13 + 92]).toBe(0)
    composeScene(
      { ...input, pet },
      0,
      undefined,
      { ...petFrame(pet, 0), origin: [76, 0] },
      maps
    )
    expect(category(optics, 92, 17)).toBe(1)
    expect(readRgb(optics, 92, 17)).toBe(0)
    composeScene(scene, 0, undefined, undefined, maps)
    expect(sources(optics)).toEqual([])
  })

  it('separates bulb cores from glow, desk highlights and unlit accessory windows', () => {
    const maps = createRoomSurfaces()
    const { optics } = maps
    const draw = (options: Partial<ResolvedRoom>, time = 0) =>
      composeScene(
        { ...scene, pet, room: { ...room, ...options } },
        time,
        undefined,
        undefined,
        maps
      )
    draw({ study: 'lampdesk' })
    expect(sources(optics)).toEqual(
      Array.from({ length: 8 }, (_, index) => 54 * SCENE_W + 23 + index)
    )
    const day = readRgb(optics, 23, 54)
    draw({ study: 'lampdesk', time: 'night' })
    expect(readRgb(optics, 23, 54)).toBeGreaterThan(day)
    const fort = { ...room, study: 'fort', time: 'night' } as const
    composeScene({ ...scene, room: fort }, 0, undefined, undefined, maps)
    expect(readRgb(optics, ...FORT_LANTERN)).not.toBe(0)
    for (const [col, row] of FORT_BULBS) {
      expect(readRgb(optics, col, row), `bulb ${col},${row}`).not.toBe(0)
      expect(readRgb(optics, col, row + 1)).not.toBe(0)
    }
    draw(fort)
    const covered = FORT_BULBS.filter(
      ([col, row]) => category(optics, col, row) === 1
    )
    expect(covered.length).toBeGreaterThan(0)
    for (const [col, row] of covered) expect(readRgb(optics, col, row)).toBe(0)
    draw({ hat: 'cottage' })
    expect(sources(optics)).toEqual([])
    draw({ hat: 'cottage', time: 'night' })
    expect(sources(optics).length).toBeGreaterThan(10)
    expect(
      sources(optics).every((index) => (optics.data[index * 4 + 3] & 7) === 6)
    ).toBe(true)
    draw({ floor: 'forest', time: 'night' }, 1050)
    expect(sources(optics).length).toBeGreaterThan(0)
    expect(sources(optics).length).toBeLessThan(100)
  })
})
