import { describe, expect, it } from 'vitest'
import { createBuffer, createMask, hashBuffer } from '@/lib/pixelArt'
import { DEFAULT_ROOM } from '@/types/pet'
import { SCENE_H, SCENE_W } from '../layout'
import { OPTIC } from '../optics'
import { DEMO_SIGN_DATA } from '../room'
import { createRoomSurfaces } from '../roomSurfaces'
import { composeScene } from '../scene'
import { FLOOR_TOP } from './floor'
import { PondWater } from './pondWater'

const at = (x: number, y: number) => y * SCENE_W + x
const room = {
  ...DEFAULT_ROOM,
  floor: 'koi',
  lamp: 'stand',
  season: 'summer',
  time: 'night',
} as const

function frame(time: number, reduceMotion = false) {
  const maps = createRoomSurfaces()
  composeScene(
    { room, pet: null, sign: DEMO_SIGN_DATA, lampLevel: 0, reduceMotion },
    time,
    undefined,
    undefined,
    maps,
    'gpu'
  )
  return maps
}

describe('koi pond', () => {
  it('keeps the fish luminous with the lamp off and catches a brighter glint on the ripples', () => {
    const { optics, relief } = frame(575)
    let fish = 0
    let glints = 0
    for (let p = at(0, FLOOR_TOP); p < relief.data.length; p++) {
      const k = p * 4
      if (optics.data[k + 3] !== OPTIC.glass) continue
      if (optics.data[k] > 18 && optics.data[k] > optics.data[k + 2]) fish++
      if (optics.data[k + 2] > 180) glints++
    }
    expect(fish).toBeGreaterThan(20)
    expect(glints).toBeGreaterThan(0)
    expect(frame(1350).optics.data[at(20, 74) * 4 + 2]).toBeLessThan(180)
  })

  it('updates water normals and emissions every frame and freezes both under Reduce Motion', () => {
    const still = frame(0, true)
    const moving = frame(1850)
    const frozen = frame(1850, true)
    const sample = ({ relief, optics }: ReturnType<typeof frame>) => {
      const heights = []
      const light = []
      for (let p = at(0, FLOOR_TOP); p < relief.data.length; p++) {
        const k = p * 4
        if (optics.data[k + 3] !== OPTIC.glass || relief.data[p] === 16)
          continue
        heights.push(relief.data[p])
        light.push(optics.data[k], optics.data[k + 1], optics.data[k + 2])
      }
      return { heights, light }
    }
    const initial = sample(still)
    const later = sample(moving)
    expect(later.heights.length).toBeGreaterThan(1000)
    expect(later.heights.every((v) => v >= 17 && v <= 23)).toBe(true)
    expect(later.heights).not.toEqual(initial.heights)
    expect(later.light).not.toEqual(initial.light)
    expect(sample(frozen)).toEqual(initial)
  })

  it('bends submerged colors while excluding foreground pixels from both ends of the ray', () => {
    const water = new PondWater()
    const open = createMask(SCENE_W, SCENE_H)
    open.data.fill(1)
    const sample = (covered: boolean, color: number) => {
      const buf = createBuffer(SCENE_W, SCENE_H)
      const p = at(30, 88)
      open.data[p] = Number(!covered)
      buf.data[p * 4] = color
      water.begin(open, 700)
      water.render(buf, {
        time: room.time,
        season: room.season,
        wallColor: room.wallColor,
        tMs: 700,
        lampLevel: 0,
        patMs: -Infinity,
        coinsMs: -Infinity,
      })
      const value = buf.data[p * 4]
      buf.data[p * 4] = 0
      return { value, surroundings: hashBuffer(buf) }
    }
    const covered = sample(true, 255)
    expect(covered.value).toBe(255)
    expect(covered.surroundings).toEqual(sample(true, 0).surroundings)
    expect(sample(false, 255).surroundings).not.toEqual(
      sample(false, 0).surroundings
    )
  })
})
