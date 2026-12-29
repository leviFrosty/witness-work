import { describe, expect, it } from 'vitest'
import { createBuffer, pixelAt } from '@/lib/pixelArt'
import {
  BED_IDS,
  DEFAULT_ROOM,
  FLOOR_IDS,
  GIFT_KINDS,
  LAMP_IDS,
  SEASONS,
  SHELF_IDS,
  SIGN_IDS,
  STUDY_IDS,
  TIMES_OF_DAY,
  WALL_PATTERNS,
} from '@/types/pet'
import { SCENE_H, SCENE_W } from './layout'
import { OPTIC } from './optics'
import {
  DEMO_SIGN_DATA,
  drawBedBack,
  drawKeepsake,
  drawRoomBase,
  drawSign,
  drawSill,
  isWindowPane,
  paintRoomFurniture,
  roomLayerMasks,
  RUG_GIFT_POS,
  STUDY_COLORS,
  STUDY_FLOOR_Y,
  type ResolvedRoom,
  type RoomDecor,
} from './room'
import { visitWaterPixels } from './room/floor'
import { createRoomSurfaces, resetRoomSurfaces } from './roomSurfaces'

const room: ResolvedRoom = { ...DEFAULT_ROOM, time: 'night', season: 'autumn' }
const at = (col: number, row: number) => row * SCENE_W + col
const layer = () => createBuffer(SCENE_W, SCENE_H)

function base(options: Partial<ResolvedRoom>, decor: RoomDecor = {}) {
  const input = { ...room, ...options }
  const maps = createRoomSurfaces()
  resetRoomSurfaces(maps, input, DEMO_SIGN_DATA, decor)
  return {
    art: drawRoomBase(input, DEMO_SIGN_DATA, decor),
    ...roomLayerMasks(input, DEMO_SIGN_DATA, decor),
    ...maps,
  }
}

describe('static room layers', () => {
  it.each([
    ['bookcase', STUDY_COLORS.woodTop, OPTIC.hard, 5],
    ['armchair', STUDY_COLORS.fabricLight, OPTIC.soft, 128 | 2],
  ] as const)(
    'places the %s in front of the sill',
    (study, color, type, depth) => {
      const { art, material, relief, optics } = base({ study })
      const behind = base({ study: 'none' })
      const index = at(35, 46)
      expect(pixelAt(art, 35, 46)).toBe(color)
      expect(material.data[index]).toBe(4 + STUDY_FLOOR_Y)
      expect(relief.data[index]).toBe(depth)
      expect(optics.data[index * 4 + 3]).toBe(type)
      expect(behind.material.data[index]).toBe(128 + 6)
      expect(pixelAt(art, 21, 46)).toBe(pixelAt(behind.art, 21, 46))
    }
  )

  it.each(SIGN_IDS)('keeps the %s sign and hanger above wallpaper', (sign) => {
    const { art, material, optics, open } = base({
      sign,
      wallPattern: 'aurora',
    })
    const signArt = layer()
    drawSign(signArt, sign, DEMO_SIGN_DATA, room.wallColor)
    for (const [col, row, depth, category] of [
      [147, 8, 1, OPTIC.hard],
      [134, 12, 2, OPTIC.hard],
      [148, 19, 2, OPTIC.soft],
    ]) {
      const index = at(col, row)
      if (sign !== 'none')
        expect(pixelAt(art, col, row)).toBe(pixelAt(signArt, col, row))
      expect(open.data[index]).toBe(Number(sign === 'none'))
      expect(material.data[index]).toBe(sign === 'none' ? 0 : 128 + depth)
      expect(optics.data[index * 4 + 3]).toBe(
        sign === 'none' ? OPTIC.background : category
      )
    }
  })

  it('reveals glass through keepsake gaps and restores it when cleared', () => {
    const empty = base({})
    const { art, glass, material, optics } = base({}, { sill: GIFT_KINDS })
    const gifts = layer()
    drawSill(gifts, GIFT_KINDS)
    expect(
      glass.data.every((value, index) => {
        const col = index % SCENE_W
        const row = Math.floor(index / SCENE_W)
        const color = pixelAt(gifts, col, row)
        if (color === null) return value === Number(isWindowPane(col, row))
        return (
          value === 0 &&
          pixelAt(art, col, row) === color &&
          material.data[index] === 128 + 10 &&
          optics.data[index * 4 + 3] !== OPTIC.glass
        )
      })
    ).toBe(true)
    expect(base({}).glass).toBe(empty.glass)
    expect(glass.data[at(24, 43)]).toBe(0)
    expect(empty.glass.data[at(24, 43)]).toBe(1)
  })

  it('lets the hammock post cover books without hiding the adjacent spine', () => {
    const { art, material, relief, optics, bed } = base({
      study: 'bookcase',
      bed: 'hammock',
    })
    const post = at(33, 67)
    const spine = at(32, 67)
    expect(pixelAt(art, 33, 67)).toBe(
      pixelAt(base({ bed: 'hammock' }).art, 33, 67)
    )
    expect(bed.data[post]).toBe(1)
    expect(material.data[post]).toBe(4 + 94)
    expect(relief.data[post]).toBe(128)
    expect(optics.data[post * 4 + 3]).toBe(OPTIC.hard)
    expect(bed.data[spine]).toBe(0)
    expect(material.data[spine]).toBe(4 + STUDY_FLOOR_Y)
    expect(optics.data[spine * 4 + 3]).toBe(OPTIC.soft)
  })

  it('distinguishes the fort peg and bunny from the surrounding quilt', () => {
    const { optics } = base({ study: 'fort' })
    expect(optics.data[at(41, 48) * 4 + 3]).toBe(OPTIC.hard)
    expect(optics.data[at(43, 55) * 4 + 3]).toBe(OPTIC.soft)
    expect(
      optics.data.some(
        (value, offset) => offset % 4 === 3 && value === OPTIC.fur
      )
    ).toBe(true)
  })

  it('masks bed backs and gifts, but not their shadows, across furnishings', () => {
    const count = Math.max(
      BED_IDS.length,
      STUDY_IDS.length,
      SHELF_IDS.length,
      LAMP_IDS.length,
      FLOOR_IDS.length,
      WALL_PATTERNS.length
    )
    for (let index = 0; index < count; index++) {
      const input = {
        ...room,
        bed: BED_IDS[index % BED_IDS.length],
        study: STUDY_IDS[index % STUDY_IDS.length],
        shelf: SHELF_IDS[index % SHELF_IDS.length],
        lamp: LAMP_IDS[index % LAMP_IDS.length],
        floor: FLOOR_IDS[index % FLOOR_IDS.length],
        wallPattern: WALL_PATTERNS[index % WALL_PATTERNS.length],
        time: TIMES_OF_DAY[index % TIMES_OF_DAY.length],
        season: SEASONS[index % SEASONS.length],
      }
      const gift = GIFT_KINDS[index % GIFT_KINDS.length]
      const decor = { gift, sill: [gift], rainbow: true }
      const { art, open, bed, glass, material, optics } = base(input, decor)
      const foreground = layer()
      drawBedBack(foreground, input.bed, null)
      drawKeepsake(foreground, gift, ...RUG_GIFT_POS)
      const furniture = layer()
      paintRoomFurniture(furniture, input, DEMO_SIGN_DATA, decor)
      const water = new Set<number>()
      visitWaterPixels(layer(), input.floor, (pixel) => water.add(pixel))
      expect(
        bed.data.findIndex((value, pixel) => {
          const alpha = pixel * 4 + 3
          if (open.data[pixel] !== Number(!furniture.data[alpha])) return true
          if (glass.data[pixel] !== Number(material.data[pixel] === 2))
            return true
          if (open.data[pixel]) {
            const expected = water.has(pixel) ? OPTIC.glass : OPTIC.background
            if (material.data[pixel] || optics.data[alpha] !== expected)
              return true
          }
          if (!foreground.data[alpha]) return value !== 0
          const col = pixel % SCENE_W
          const row = Math.floor(pixel / SCENE_W)
          return (
            value !== 1 ||
            pixelAt(art, col, row) !== pixelAt(foreground, col, row)
          )
        }),
        input.bed
      ).toBe(-1)
    }
  })
})
