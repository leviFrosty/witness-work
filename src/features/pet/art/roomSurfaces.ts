import {
  createBuffer,
  createLru,
  createMask,
  readRgb,
  type PixelBuffer,
  type PixelMask,
  type Rgb,
} from '@/lib/pixelArt'
import { hatEmission } from './hatLights'
import { PET_Y, SCENE_H, SCENE_W, SPRITE_SIZE, VISITOR_SPOTS } from './layout'
import { OPTIC, writeOptics, type Category, type Emission } from './optics'
import {
  BED_EMISSION,
  BED_SEATS,
  bedCategory,
  bedFrontLayer,
  drawBookcaseBooks,
  FLOOR_TOP,
  GIFT_COLORS,
  isBedSolid,
  isWindowPane,
  paintRoomFurniture,
  roomBaseKey,
  visitWaterPixels,
  SHELF_EMISSION,
  SIGN_BOUNDS,
  STUDY_COLORS,
  STUDY_EMISSION,
  STUDY_FLOOR_Y,
  STUDY_SHIFT_X,
  WALL_BOTTOM,
  WINDOW_GLASS,
  type BedId,
  type FurniturePart,
  type ResolvedRoom,
  type RoomDecor,
  type SignData,
  type StudyId,
} from './room'
import { bedAccentEmission } from './room/bedLive'
import { FORT_BASELINE, fortCategory } from './room/fort'
import type { LiveLayer } from './room/live'
import {
  hourglassCategory,
  hourglassEmission,
  volcanoEmission,
} from './room/shelfLive'

const WALL = 0
const FLOOR = 16
const TABLE = 32
const PROTECTED = 128

export function createRoomSurfaces() {
  return {
    material: createMask(SCENE_W, SCENE_H),
    underlay: createMask(SCENE_W, SCENE_H),
    relief: createMask(SCENE_W, SCENE_H),
    optics: createBuffer(SCENE_W, SCENE_H),
  }
}

export type RoomSurfaces = ReturnType<typeof createRoomSurfaces>

const BACKDROP = 0
const PET = 1
const GLASS = 2
const LAMP = 3
const floorSolid = (baseline: number, horizontal = false) =>
  (horizontal ? 144 : 4) + Math.max(0, Math.min(SCENE_H - 1, baseline))
const wallSolid = (depth: number) => 128 + Math.max(1, Math.min(15, depth))

function castingPlane(material: number) {
  if (material === PET) return floorSolid(PET_Y + SPRITE_SIZE - 1)
  if (material <= LAMP) return BACKDROP
  return material >= 144 ? material - 144 + 4 : material
}

function stampMaterial(
  target: RoomSurfaces,
  index: number,
  material: number,
  behind: boolean
) {
  const previous = target.material.data[index]
  if (previous === material) return
  const visible = behind ? previous : material
  const hidden = behind ? material : previous
  const plane = castingPlane(visible)
  const covered = castingPlane(hidden)
  if (covered && covered !== plane) target.underlay.data[index] = hidden
  else if (plane && castingPlane(target.underlay.data[index]) === plane)
    target.underlay.data[index] = BACKDROP
  target.material.data[index] = visible
}

type Sample = number | ((col: number, row: number, bottom: number) => number)

interface Surface {
  readonly owner?: number
  readonly material: Sample
  readonly relief: Sample
  readonly category:
    | Category
    | ((color: Rgb, col: number, row: number) => Category)
  readonly emission?: Emission
}

function bedBottom(bed: BedId, layer: PixelBuffer | null) {
  if (!layer) return 0
  for (let index = layer.width * layer.height - 1; index >= 0; index--) {
    if (!layer.data[index * 4 + 3]) continue
    const row = Math.floor(index / layer.width)
    if (isBedSolid(bed, index % layer.width, row)) return row + 1
  }
  return 0
}

export function stampLayer(
  target: RoomSurfaces,
  layer: PixelBuffer,
  { material, relief, category, emission, owner }: Surface,
  left = 0,
  top = 0,
  cover?: PixelMask
) {
  let bottom: number | undefined
  for (let row = layer.height - 1; row >= 0; row--) {
    const sceneRow = top + row
    for (let col = 0; col < layer.width; col++) {
      if (!layer.data[(row * layer.width + col) * 4 + 3]) continue
      bottom ??= sceneRow + 1
      const sceneCol = left + col
      if (
        sceneRow < 0 ||
        sceneRow >= SCENE_H ||
        sceneCol < 0 ||
        sceneCol >= SCENE_W
      )
        continue
      const index = sceneRow * SCENE_W + sceneCol
      const code =
        typeof material === 'number'
          ? material
          : material(sceneCol, sceneRow, bottom)
      const behind = !!cover?.data[index]
      stampMaterial(target, index, code, behind)
      if (behind) continue
      target.relief.data[index] =
        typeof relief === 'number' ? relief : relief(sceneCol, sceneRow, bottom)
      if (typeof category === 'number' && !emission) {
        writeOptics(target.optics, index, category, 0, 0, owner)
      } else {
        const color = readRgb(layer, col, row)
        writeOptics(
          target.optics,
          index,
          typeof category === 'number'
            ? category
            : category(color, sceneCol, sceneRow),
          color,
          emission?.(color) ?? 0,
          owner
        )
      }
    }
  }
}

function shelfHeight(_col: number, row: number) {
  if (row >= 35) return 3
  if (row >= 32) return 6
  return PROTECTED | (row >= 30 ? 9 : 3)
}

const tops: Partial<Record<StudyId, number>> = {
  stool: 62,
  table: 62,
  typewriter: 62,
  desk: 60,
  lampdesk: 60,
  bookstand: 54,
}

function studyBaseline(study: StudyId) {
  return study === 'fort' ? FORT_BASELINE : STUDY_FLOOR_Y
}

function studyHeight(study: StudyId, col: number, row: number) {
  if (study === 'bookcase') {
    const side = col < 22 + STUDY_SHIFT_X || col >= 46 + STUDY_SHIFT_X
    const ledge = row < 50 || (row >= 60 && row < 62) || row >= 72
    return (row < FLOOR_TOP ? WALL : FLOOR) | (side || ledge ? 5 : 1)
  }
  const top = tops[study]
  if (top && row >= top - 2 && row < top + 3) {
    return row < top ? PROTECTED | TABLE | 5 : TABLE
  }
  if (row < FLOOR_TOP) return PROTECTED | 2
  const base = studyBaseline(study) - 1
  return PROTECTED | FLOOR | Math.max(0, Math.min(7, 7 - 2 * (base - row)))
}

function bedHeight(bed: BedId, row: number, front: boolean) {
  if (bed === 'rug') return FLOOR | 1
  if (bed === 'hammock' && row < 90) return PROTECTED
  if (row < 75) return PROTECTED
  if (bed === 'bathtub' && row > 84 && row < 91) return PROTECTED
  if (bed === 'hay' || bed === 'leafpile') return FLOOR | 2
  return FLOOR | (front ? 7 : 3)
}

const grounded: Sample = (_, __, bottom) => floorSolid(bottom)

export const overlay: Surface = {
  material: BACKDROP,
  relief: PROTECTED,
  category: OPTIC.background,
}

function contact(lift = 0, onTable = false): Sample {
  return (_, row, bottom) => {
    const depth = Math.max(0, 11 - 3 * (bottom - 1 - row + lift))
    const plane = onTable ? TABLE : row >= FLOOR_TOP ? FLOOR : WALL
    return PROTECTED | plane | depth
  }
}

function petDepth(owner: number) {
  if (owner === 0) return PET
  return floorSolid(VISITOR_SPOTS[owner - 1][1] + SPRITE_SIZE - 1)
}

export function petSurface(lift: number, owner = 0): Surface {
  return {
    owner,
    material: petDepth(owner),
    relief: contact(lift),
    category: OPTIC.fur,
  }
}

export function hatSurface(hat: string, owner = 0): Surface {
  return {
    owner,
    material: petDepth(owner),
    relief: PROTECTED,
    category: OPTIC.accessory,
    emission: hatEmission(hat),
  }
}

export function lampSurface(onTable: boolean, emission?: Emission): Surface {
  return {
    material: LAMP,
    relief: contact(0, onTable),
    category: OPTIC.lamp,
    emission,
  }
}

const softStudy = new Set([
  STUDY_COLORS.paper,
  STUDY_COLORS.paperShade,
  STUDY_COLORS.ink,
  STUDY_COLORS.fabric,
  STUDY_COLORS.fabricLight,
  STUDY_COLORS.fabricDark,
  STUDY_COLORS.pillow,
  STUDY_COLORS.pillowShade,
  STUDY_COLORS.plaid,
  STUDY_COLORS.plaidDark,
  STUDY_COLORS.plaidLine,
  STUDY_COLORS.ribbon,
  STUDY_COLORS.leather,
  STUDY_COLORS.leatherLight,
  STUDY_COLORS.leatherDark,
  STUDY_COLORS.notebook,
  STUDY_COLORS.notebookDark,
])

function keepsakeCategory(color: Rgb) {
  return color === GIFT_COLORS.q || color === GIFT_COLORS.Q
    ? OPTIC.hard
    : OPTIC.soft
}

function furnitureSurfaces(
  room: ResolvedRoom,
  bedMaterial: (front: boolean) => Sample
) {
  const study = room.study ?? 'none'
  const bed = (color: Rgb, col: number, row: number) =>
    bedCategory(room.bed, color, col, row)
  const shelf = { material: wallSolid(6), relief: shelfHeight }
  return {
    window: {
      category: (_, col, row) =>
        isWindowPane(col, row) ? OPTIC.glass : OPTIC.hard,
      material: (col, row) => {
        if (isWindowPane(col, row)) return GLASS
        return row >= WINDOW_GLASS.y1 ? wallSolid(6) : BACKDROP
      },
      relief: (col, row) => {
        if (isWindowPane(col, row)) return PROTECTED | 2
        return row >= WINDOW_GLASS.y1 ? 6 : 3
      },
    },
    shelf: {
      ...shelf,
      emission: SHELF_EMISSION[room.shelf],
      category: (_, col, row) => {
        if (row >= 32) return OPTIC.hard
        if (room.shelf === 'fishbowl' && row < 31) return OPTIC.glass
        if (
          room.shelf === 'books' ||
          room.shelf === 'hourglass' ||
          room.shelf === 'fruit' ||
          (room.shelf === 'scrolls' && col < 96)
        )
          return OPTIC.soft
        return OPTIC.hard
      },
    },
    hourglass: {
      ...shelf,
      category: hourglassCategory,
      emission: hourglassEmission,
    },
    volcano: { ...shelf, category: OPTIC.hard, emission: volcanoEmission },
    sign: {
      category: (_, col, row) =>
        row > SIGN_BOUNDS.y0 &&
        row < SIGN_BOUNDS.y1 - 1 &&
        col > SIGN_BOUNDS.x0 &&
        col < SIGN_BOUNDS.x1 - 1
          ? OPTIC.soft
          : OPTIC.hard,
      material: (_, row) => wallSolid(row < SIGN_BOUNDS.y0 ? 1 : 2),
      relief: (_, row) => PROTECTED | (row < SIGN_BOUNDS.y0 ? 1 : 2),
    },
    sill: {
      material: wallSolid(10),
      relief: PROTECTED | 10,
      category: keepsakeCategory,
    },
    plant: {
      category: (_, __, row) => (row < 70 ? OPTIC.soft : OPTIC.hard),
      material: grounded,
      relief: (_, row) => (row >= 84 ? FLOOR | 7 : PROTECTED),
    },
    stool: {
      category: OPTIC.hard,
      material: grounded,
      relief: (_, row) => {
        if (row === 79) return PROTECTED | TABLE | 3
        if (row < 82) return TABLE
        return PROTECTED | FLOOR | Math.max(0, (row - 88) * 2)
      },
    },
    study: {
      emission: STUDY_EMISSION[study],
      category: (color) =>
        study === 'fort'
          ? fortCategory(color)
          : softStudy.has(color)
            ? OPTIC.soft
            : OPTIC.hard,
      material: floorSolid(studyBaseline(study)),
      relief: (col, row) => studyHeight(study, col, row),
    },
    bedAccent: { ...overlay, emission: bedAccentEmission },
    bed: {
      emission: BED_EMISSION[room.bed],
      category: bed,
      material: bedMaterial(false),
      relief: (_, row) => bedHeight(room.bed, row, false),
    },
    bedFront: {
      emission: BED_EMISSION[room.bed],
      category: bed,
      material: bedMaterial(true),
      relief: (_, row) => bedHeight(room.bed, row, true),
    },
    gift: {
      material: grounded,
      relief: PROTECTED | FLOOR | 8,
      category: keepsakeCategory,
    },
    bunny: { material: grounded, relief: contact(), category: OPTIC.fur },
    boat: { material: grounded, relief: contact(), category: OPTIC.soft },
  } satisfies Record<FurniturePart | LiveLayer['part'], Surface>
}

function buildBase(room: ResolvedRoom, sign: SignData, decor: RoomDecor) {
  const maps = createRoomSurfaces()
  maps.relief.data.fill(1, WALL_BOTTOM * SCENE_W, FLOOR_TOP * SCENE_W)
  maps.relief.data.fill(FLOOR, FLOOR_TOP * SCENE_W)
  const layer = createBuffer(SCENE_W, SCENE_H)
  visitWaterPixels(layer, room.floor, (index) => {
    writeOptics(maps.optics, index, OPTIC.glass)
  })
  let bedBaseline = 0
  const seat = BED_SEATS[room.bed]
  const profiles = furnitureSurfaces(room, (front) => (col, row) => {
    if (!isBedSolid(room.bed, col, row)) return BACKDROP
    return floorSolid(bedBaseline, !front && seat?.(col, row))
  })
  paintRoomFurniture(layer, room, sign, decor, (part) => {
    if (part === 'bed') {
      bedBaseline = Math.max(
        bedBottom(room.bed, layer),
        bedBottom(room.bed, bedFrontLayer(room.bed))
      )
    }
    stampLayer(maps, layer, profiles[part])
    layer.data.fill(0)
    if (part === 'study' && room.study === 'bookcase') {
      drawBookcaseBooks(layer)
      stampLayer(maps, layer, {
        category: OPTIC.soft,
        material: profiles.study.material,
        relief: (_, row) => PROTECTED | (row < FLOOR_TOP ? WALL : FLOOR) | 6,
      })
      layer.data.fill(0)
    }
  })
  return { maps, profiles }
}

const bases = createLru<ReturnType<typeof buildBase>>(4)

export function resetRoomSurfaces(
  target: RoomSurfaces,
  room: ResolvedRoom,
  sign: SignData,
  decor: RoomDecor
) {
  const base = bases.getOrCreate(roomBaseKey(room, sign, decor), () =>
    buildBase(room, sign, decor)
  )
  target.material.data.set(base.maps.material.data)
  target.underlay.data.set(base.maps.underlay.data)
  target.relief.data.set(base.maps.relief.data)
  target.optics.data.set(base.maps.optics.data)
  return base.profiles
}
