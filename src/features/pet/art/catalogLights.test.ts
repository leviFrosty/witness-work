import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ROOM,
  GIFT_KINDS,
  LAMP_IDS,
  RARE_ROOM_ITEMS,
  UNCOMMON_ROOM_ITEMS,
} from '@/types/pet'
import { readRgb } from '@/lib/pixelArt'
import { applyLighting } from './lighting'
import { DEMO_SIGN_DATA, type ResolvedRoom } from './room'
import { createRoomSurfaces } from './roomSurfaces'
import { composeScene, type SceneInput } from './scene'

const room: ResolvedRoom = {
  ...DEFAULT_ROOM,
  time: 'night',
  season: 'summer',
  lamp: 'stand',
}
const input: SceneInput = {
  room,
  pet: { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 },
  sign: DEMO_SIGN_DATA,
  lampLevel: 0,
}

function emits(scene: SceneInput, time: number) {
  const maps = createRoomSurfaces()
  composeScene(scene, time, undefined, undefined, maps, 'gpu')
  return maps.optics.data.some(
    (channel, offset) => offset % 4 !== 3 && channel > 0
  )
}

describe('pet collection lighting', () => {
  it.each([...UNCOMMON_ROOM_ITEMS, ...RARE_ROOM_ITEMS])(
    'gives %s a visible source at night',
    (item) => {
      const [part, id] = item.split(':')
      const scene = {
        ...input,
        room: { ...room, [part]: id },
        lampLevel: part === 'lamp' ? 4 : 0,
      }
      expect([0, 575, 1200, 2400, 3600].some((t) => emits(scene, t))).toBe(true)
    }
  )

  it.each(LAMP_IDS)(
    'freezes the %s lamp with the room under Reduce Motion',
    (lamp) => {
      const scene = {
        ...input,
        room: { ...room, lamp },
        lampLevel: 4,
        reduceMotion: true,
      }
      const a = createRoomSurfaces()
      const b = createRoomSurfaces()
      const start = composeScene(scene, 0, undefined, undefined, a)
      const later = composeScene(scene, 3200, undefined, undefined, b)
      expect(a.optics.data.every((v, i) => v === b.optics.data[i])).toBe(true)
      expect(start.data.every((v, i) => v === later.data[i])).toBe(true)
    }
  )

  it.each([
    { wallPattern: 'trellis' },
    { wallPattern: 'clouds' },
    { wallPattern: 'leaves' },
    { wallPattern: 'meadow' },
    { wallPattern: 'honeycomb' },
    { floor: 'grass' },
    { floor: 'lilypond' },
    { floor: 'shore' },
  ] as const)(
    'lights %o only after dusk and freezes its sources with reduced motion',
    (item) => {
      const scene = { ...input, room: { ...room, ...item } }
      expect(emits(scene, 1200)).toBe(true)
      expect(
        emits({ ...scene, room: { ...scene.room, time: 'day' } }, 1200)
      ).toBe(false)
      const sources = (t: number) => {
        const maps = createRoomSurfaces()
        composeScene(
          { ...scene, reduceMotion: true },
          t,
          undefined,
          undefined,
          maps,
          'gpu'
        )
        return maps.optics.data
      }
      expect(sources(0)).toEqual(sources(3200))
    }
  )

  it('keeps flower centers visible in canvas previews without lighting adjacent pixels', () => {
    const scene = { ...input, room: { ...room, floor: 'grass' } } as const
    const canvas = composeScene(scene, 1200)
    const maps = createRoomSurfaces()
    const original = composeScene(
      scene,
      1200,
      undefined,
      undefined,
      maps,
      'gpu'
    )
    applyLighting(original, room.lamp, 0, room.time, 1200)
    expect(readRgb(canvas, 33, 78)).toBeGreaterThan(readRgb(original, 33, 78))
    expect(readRgb(canvas, 34, 78)).toBe(readRgb(original, 34, 78))
  })

  it.each(GIFT_KINDS)(
    'lights the sparkle over a %s until it is collected',
    (gift) => {
      const scene = { ...input, moments: { gift } }
      expect(emits(scene, 0)).toBe(true)
      expect(emits(scene, 700)).toBe(false)
      expect(emits({ ...scene, reduceMotion: true }, 700)).toBe(true)
      expect(emits({ ...input, moments: { sill: [gift] } }, 0)).toBe(false)
    }
  )
})
