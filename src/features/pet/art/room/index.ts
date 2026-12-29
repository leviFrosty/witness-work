import {
  createBuffer,
  createLru,
  createMask,
  maskOpaque,
  type PixelBuffer,
  type PixelMask,
} from '@/lib/pixelArt'
import {
  DEFAULT_ROOM,
  HAT_IDS,
  roomItemId,
  STARTER_ROOM_ITEMS,
  UNLOCK_ORDER,
  type HatId,
  type PetRoomSettings,
  type RoomItemId,
} from '@/types/pet'

import { SCENE_H, SCENE_W } from '../layout'
import { BED_IDS, drawBedBack, type BedId } from './bed'
import { drawFloor, FLOOR_IDS, type FloorId } from './floor'
import {
  drawKeepsake,
  drawSill,
  RUG_GIFT_POS,
  SILL_SLOTS,
  type GiftKind,
} from './keepsakes'
import { drawStool, LAMP_IDS, LAMPS, type LampId } from './lamp'
import { drawPlant } from './plant'
import { drawShelf, SHELF_IDS, type ShelfId } from './shelf'
import { drawSign, SIGN_IDS, type SignData, type SignId } from './sign'
import { drawStudy, STUDY_IDS, type StudyId } from './study'
import {
  drawWall,
  WALL_COLOR_IDS,
  WALL_PATTERN_IDS,
  type WallColor,
  type WallPattern,
} from './wall'
import {
  drawWindow,
  isWindowPane,
  SEASONS,
  TIMES_OF_DAY,
  type Season,
  type TimeOfDay,
} from './window'

export * from './bed'
export * from './floor'
export * from './keepsakes'
export * from './lamp'
export type { RoomLive, RoomLiveSet, RoomMoment } from './live'
export * from './shelf'
export * from './sign'
export * from './study'
export * from './wall'
export * from './window'
export { drawPlant } from './plant'

export type WindowTime = 'live' | TimeOfDay

export type WindowSeason = 'live' | Season

export type RoomConfig = PetRoomSettings

export const DEFAULT_ROOM_CONFIG: RoomConfig = DEFAULT_ROOM

export const STARTER_ITEMS: readonly RoomItemId[] = STARTER_ROOM_ITEMS
export { roomItemId, UNLOCK_ORDER }
export type { RoomItemId }

export interface RoomPart<T extends string> {
  readonly options: readonly T[]
  readonly starter: readonly T[]
}

function startersOf<T extends string>(
  part: string,
  options: readonly T[]
): T[] {
  const starters = STARTER_ITEMS as readonly string[]
  return options.filter((o) => starters.includes(`${part}:${o}`))
}

const unlockable = <T extends string>(
  part: string,
  options: readonly T[]
): RoomPart<T> => ({
  options,
  starter: startersOf(part, options),
})

const free = <T extends string>(options: readonly T[]): RoomPart<T> => ({
  options,
  starter: options,
})

export const ROOM_PARTS = {
  windowTime: free<WindowTime>(['live', ...TIMES_OF_DAY]),
  windowSeason: free<WindowSeason>(['live', ...SEASONS]),
  wallColor: unlockable<WallColor>('wallColor', WALL_COLOR_IDS),
  wallPattern: unlockable<WallPattern>('wallPattern', WALL_PATTERN_IDS),
  floor: unlockable<FloorId>('floor', FLOOR_IDS),
  bed: unlockable<BedId>('bed', BED_IDS),
  shelf: unlockable<ShelfId>('shelf', SHELF_IDS),
  lamp: unlockable<LampId>('lamp', LAMP_IDS),
  study: unlockable<StudyId>('study', STUDY_IDS),
  sign: free<SignId>(SIGN_IDS),
  hat: unlockable<HatId>('hat', HAT_IDS),
} as const

export type RoomPartId = keyof typeof ROOM_PARTS

export type RoomPartOption<P extends RoomPartId> =
  (typeof ROOM_PARTS)[P]['options'][number]

export function isRoomOption<P extends RoomPartId>(
  part: P,
  value: unknown
): value is RoomPartOption<P> {
  return (
    typeof value === 'string' &&
    (ROOM_PARTS[part].options as readonly string[]).includes(value)
  )
}

export interface ResolvedRoom {
  readonly time: TimeOfDay
  readonly season: Season
  readonly wallColor: WallColor
  readonly wallPattern: WallPattern
  readonly floor: FloorId
  readonly bed: BedId
  readonly shelf: ShelfId
  readonly lamp: LampId
  readonly sign: SignId

  readonly hat?: HatId

  readonly study?: StudyId
}

export function resolveRoom(
  config: RoomConfig,
  live: { readonly time: TimeOfDay; readonly season: Season }
): ResolvedRoom {
  return {
    time: config.window.time === 'live' ? live.time : config.window.time,
    season:
      config.window.season === 'live' ? live.season : config.window.season,
    wallColor: config.wallColor,
    wallPattern: config.wallPattern,
    floor: config.floor,
    bed: config.bed,
    shelf: config.shelf,
    lamp: config.lamp,
    sign: config.sign,
    hat: config.hat,
    study: config.study,
  }
}

export interface RoomDecor {
  readonly rainbow?: boolean

  readonly sill?: readonly GiftKind[]

  readonly gift?: GiftKind | null
}

export function paintRoomBase(
  buf: PixelBuffer,
  room: ResolvedRoom,
  sign: SignData,
  decor: RoomDecor = {}
): void {
  drawWall(buf, room.wallColor, room.wallPattern)
  drawFloor(buf, room.floor)
  paintRoomFurniture(buf, room, sign, decor)
}

export type FurniturePart =
  | 'window'
  | 'shelf'
  | 'sign'
  | 'sill'
  | 'plant'
  | 'stool'
  | 'study'
  | 'bed'
  | 'gift'

export function paintRoomFurniture(
  buf: PixelBuffer,
  room: ResolvedRoom,
  sign: SignData,
  decor: RoomDecor,
  finishGeometry?: (part: FurniturePart) => void,
  shadows: PixelBuffer | null = finishGeometry ? null : buf
): void {
  drawWindow(buf, {
    time: room.time,
    season: room.season,
    rainbow: decor.rainbow,
  })
  finishGeometry?.('window')
  drawShelf(buf, room.shelf)
  finishGeometry?.('shelf')
  if (room.sign !== 'none') {
    drawSign(buf, room.sign, sign, room.wallColor)
    finishGeometry?.('sign')
  }
  if (decor.sill?.length) {
    drawSill(buf, decor.sill)
    finishGeometry?.('sill')
  }
  drawPlant(buf)
  finishGeometry?.('plant')
  if (LAMPS[room.lamp].stool) {
    drawStool(buf)
    finishGeometry?.('stool')
  }
  if (room.study && room.study !== 'none') {
    drawStudy(buf, room.study, shadows)
    finishGeometry?.('study')
  }
  drawBedBack(buf, room.bed, shadows)
  finishGeometry?.('bed')
  if (decor.gift) {
    drawKeepsake(buf, decor.gift, ...RUG_GIFT_POS)
    finishGeometry?.('gift')
  }
}

const bases = createLru<PixelBuffer>(8)

const roomSignKeys = new WeakMap<ResolvedRoom, WeakMap<SignData, string>>()

function roomSignKey(room: ResolvedRoom, sign: SignData): string {
  let bySign = roomSignKeys.get(room)
  if (!bySign) {
    bySign = new WeakMap()
    roomSignKeys.set(room, bySign)
  }
  let key = bySign.get(sign)
  if (key === undefined) {
    key = JSON.stringify([
      room.time,
      room.season,
      room.wallColor,
      room.wallPattern,
      room.floor,
      room.bed,
      room.shelf,
      room.lamp,
      room.study ?? 'none',
      room.sign,
      room.sign === 'none' ? null : sign,
    ])
    bySign.set(sign, key)
  }
  return key
}

export function roomBaseKey(
  room: ResolvedRoom,
  sign: SignData,
  decor: RoomDecor = {}
): string {
  const sill = decor.sill?.slice(0, SILL_SLOTS).join(',') ?? ''
  return `${roomSignKey(room, sign)}|${decor.rainbow ? 1 : 0}|${sill}|${decor.gift ?? ''}`
}

export function drawRoomBase(
  room: ResolvedRoom,
  sign: SignData,
  decor: RoomDecor = {}
): PixelBuffer {
  return bases.getOrCreate(roomBaseKey(room, sign, decor), () => {
    const buf = createBuffer(SCENE_W, SCENE_H)
    paintRoomBase(buf, room, sign, decor)
    return buf
  })
}

export interface RoomLayerMasks {
  readonly open: PixelMask
  readonly glass: PixelMask
  readonly bed: PixelMask
}

const layerMasks = createLru<RoomLayerMasks>(4)

export function roomLayerMasks(
  room: ResolvedRoom,
  sign: SignData,
  decor: RoomDecor = {}
): RoomLayerMasks {
  return layerMasks.getOrCreate(roomBaseKey(room, sign, decor), () => {
    const open = createMask(SCENE_W, SCENE_H)
    const glass = createMask(SCENE_W, SCENE_H)
    const bed = createMask(SCENE_W, SCENE_H)
    const layer = createBuffer(SCENE_W, SCENE_H)
    const shadows = createBuffer(SCENE_W, SCENE_H)
    open.data.fill(1)
    paintRoomFurniture(
      layer,
      room,
      sign,
      decor,
      (part) => {
        const coversStudy = part === 'bed' || part === 'gift'
        for (let index = 0; index < open.data.length; index++) {
          if (!layer.data[index * 4 + 3]) continue
          open.data[index] = 0
          glass.data[index] = Number(
            part === 'window' &&
              isWindowPane(index % SCENE_W, Math.floor(index / SCENE_W))
          )
          bed.data[index] = Number(coversStudy)
        }
        layer.data.fill(0)
      },
      shadows
    )
    maskOpaque(open, shadows, 0, 0, false)
    return { open, glass, bed }
  })
}
