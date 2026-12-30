import { describe, expect, it } from 'vitest'
import { readRgb } from '@/lib/pixelArt'
import { BED_IDS, DEFAULT_ROOM, SHELF_IDS, STUDY_IDS } from '@/types/pet'
import { SCENE_W } from '../layout'
import { DEMO_SIGN_DATA, type ResolvedRoom } from '../room'
import { createRoomSurfaces } from '../roomSurfaces'
import { composeScene, petFrame } from '../scene'

const room: ResolvedRoom = { ...DEFAULT_ROOM, time: 'night', season: 'summer' }
const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 } as const

function sources(options: Partial<ResolvedRoom>, ms = 0, reduceMotion = false) {
  const maps = createRoomSurfaces()
  composeScene(
    {
      room: { ...room, ...options },
      pet: null,
      sign: DEMO_SIGN_DATA,
      lampLevel: 0,
      reduceMotion,
    },
    ms,
    undefined,
    undefined,
    maps,
    'gpu'
  )
  const lit: number[] = []
  const data = maps.optics.data
  for (let i = 0; i < data.length; i += 4)
    if (data[i] || data[i + 1] || data[i + 2])
      lit.push(i / 4, data[i], data[i + 1], data[i + 2])
  return lit
}

describe('furniture light sources', () => {
  it('lights only furnishings with a source, with the room lamp off', () => {
    expect(BED_IDS.filter((bed) => sources({ bed }).length)).toEqual([
      'leafpile',
      'pool',
      'hotspring',
      'flowerbed',
      'clam',
      'rowboat',
      'hammock',
      'bathtub',
    ])
    expect(SHELF_IDS.filter((shelf) => sources({ shelf }).length)).toEqual([
      'hourglass',
      'tea',
      'gramophone',
      'volcano',
      'ship',
      'shells',
      'globe',
      'robot',
      'telescope',
      'fishbowl',
    ])
    expect(STUDY_IDS.filter((study) => sources({ study }).length)).toEqual([
      'rocker',
      'typewriter',
      'lampdesk',
      'fort',
    ])
  })

  it.each([
    { bed: 'leafpile' },
    { bed: 'pool' },
    { bed: 'hotspring' },
    { bed: 'flowerbed' },
    { shelf: 'hourglass' },
    { shelf: 'gramophone' },
    { study: 'rocker' },
    { study: 'typewriter' },
  ] as const)(
    'anchors moving lights and freezes them with reduced motion for %o',
    (item) => {
      const still = sources(item)
      expect(sources(item, 1000)).not.toEqual(still)
      expect(sources(item, 1000, true)).toEqual(still)
    }
  )

  it('hides the robot eyes under a pet without lighting its tin housing', () => {
    const maps = createRoomSurfaces()
    const input = {
      room: { ...room, shelf: 'robot' },
      pet,
      sign: DEMO_SIGN_DATA,
      lampLevel: 0,
    } as const
    const draw = (top: number) => {
      composeScene(
        input,
        0,
        undefined,
        { ...petFrame(pet, 0), origin: [74, top] },
        maps,
        'gpu'
      )
      return readRgb(maps.optics, 90, 15)
    }
    const eye = draw(52)
    expect(eye).not.toBe(0)
    expect(readRgb(maps.optics, 90, 20)).toBe(0)
    expect(draw(0)).toBe(0)
    expect(maps.material.data[15 * SCENE_W + 90]).toBe(1)
    expect(draw(52)).toBe(eye)
  })
})
