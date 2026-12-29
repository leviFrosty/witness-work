import { describe, expect, it } from 'vitest'

import { createBuffer, greyOf, pixelAt, type PixelBuffer } from '@/lib/pixelArt'

import { SPRITE_SIZE } from './layout'
import { coatIdsFor, defaultCoatFor, PET_SPECIES_IDS } from './species'
import { greyModeFor, idlePose, petSprite, stampEyeHighlights } from './sprite'

function tags(optics: PixelBuffer) {
  const result: number[][] = []
  for (let index = 0; index < optics.width * optics.height; index++) {
    const tag = optics.data[index * 4 + 3]
    if (tag)
      result.push([index % optics.width, Math.floor(index / optics.width), tag])
  }
  return result
}

const openEyes = {
  cat: [11, 19, 11],
  dog: [13, 18, 8],
  donkey: [11, 19, 11],
  lamb: [12, 18, 12],
  lion: [11, 19, 11],
}

describe.each(PET_SPECIES_IDS)('%s eye highlights', (species) => {
  it('tracks the open eyes across coats, bob, expression, grey and flip', () => {
    const [left, right, baseRow] = openEyes[species]
    const width = species === 'dog' ? 1 : 2
    for (const coat of coatIdsFor(species)) {
      for (const mood of [
        'happy',
        'content',
        'ok',
        'low',
        'weak',
        'wide',
      ] as const) {
        const idle = idlePose(mood, 1000, 0)
        const pose = {
          ...idle,
          flip: mood !== 'happy',
          grey: greyModeFor(mood),
        }
        const sprite = petSprite(species, coat, pose)
        expect(petSprite(species, coat, pose)).toBe(sprite)
        const optics = createBuffer(40, 40)
        stampEyeHighlights(optics, sprite, 3, 5, 20)
        const row =
          baseRow +
          idle.bob +
          (idle.face === 'low' ? 1 : idle.face === 'wide' ? -1 : 0)
        const cols = pose.flip
          ? [SPRITE_SIZE - width - right, SPRITE_SIZE - width - left]
          : [left, right]
        expect(tags(optics)).toEqual(
          [row + 5, row + 6].flatMap((top) =>
            cols.flatMap((col) =>
              Array.from({ length: width }, (_, dx) => [
                col + 3 + dx,
                top,
                (20 << 3) | 7,
              ])
            )
          )
        )
        for (const col of cols) {
          expect(pixelAt(optics, col + 3, row + 5)).toBe(0)
          if (species !== 'dog')
            expect(pixelAt(sprite, col + Number(pose.flip), row)).toBe(
              mood === 'weak' ? greyOf(0xffffff, 0.35) : 0xffffff
            )
        }
      }
    }
  })

  it('skips closed eyes and blinks', () => {
    const optics = createBuffer(SPRITE_SIZE, SPRITE_SIZE)
    for (const mood of ['joy', 'nap', 'dead', 'happy', 'weak'] as const) {
      const pose = idlePose(mood, 3400, 0)
      const sprite = petSprite(species, defaultCoatFor(species), pose)
      stampEyeHighlights(optics, sprite, 0, 0)
    }
    expect(tags(optics)).toEqual([])
  })
})

it('keeps reflections inside single-column dog pupils at the scene edge', () => {
  const sprite = petSprite('dog', 'gold', idlePose('happy', 0, 0))
  const optics = createBuffer(10, 10)
  stampEyeHighlights(optics, sprite, -18, 0)
  expect(tags(optics)).toEqual([
    [0, 8, 7],
    [0, 9, 7],
  ])
  for (const col of [13, 18]) {
    expect(pixelAt(sprite, col, 8)).toBe(0x24160e)
    expect(pixelAt(sprite, col, 9)).toBe(0x24160e)
  }
  for (const col of [12, 19]) {
    expect(pixelAt(sprite, col, 8)).not.toBe(0x24160e)
    expect(pixelAt(sprite, col, 9)).not.toBe(0x24160e)
  }
})
