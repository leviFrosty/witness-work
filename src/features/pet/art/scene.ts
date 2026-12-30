import {
  blit,
  copyInto,
  createBuffer,
  createMask,
  isOpaque,
  maskOpaque,
  opaqueBounds,
  rgbPalette,
  setPixel,
  type PixelBuffer,
  type PixelMask,
  type Viewport,
} from '@/lib/pixelArt'

import {
  evaluateMotion,
  REST_POSE,
  WAKE,
  type MotionTable,
  type Pose,
} from '../motion'
import type { BigHatId } from '@/types/pet'

import {
  HAT_ANCHOR_Y,
  HAT_EARS_THROUGH,
  hatEarsThrough,
  hatFrame,
  hatOrigin,
  hatSprite,
  isBigHat,
} from './hats'
import { darken } from './fx'
import { drawHatRoom, type HatFxPlace } from './hatRoomFx'
import { FULL_GROWTH, type HatLife, type HatMoment } from './hatsLive'
import { applyLighting } from './lighting'
import { PET_X, PET_Y, SCENE_H, SCENE_W, VISITOR_SPOTS } from './layout'
import { OPTIC, writeOptics } from './optics'
import { draw as drawParticles, type ParticleState } from './particles'
import {
  bedFrontLayer,
  drawRoomBase,
  LAMPS,
  lampSprite,
  roomLayerMasks,
  stoolLayer,
  type GiftKind,
  type ResolvedRoom,
  type SignData,
} from './room'
import { roomLiveDim, roomLiveParts, type RoomMoment } from './roomLive'
import {
  createRoomSurfaces,
  hatSurface,
  lampSurface,
  overlay,
  petSurface,
  resetRoomSurfaces,
  stampLayer,
  type RoomSurfaces,
} from './roomSurfaces'
import {
  greyModeFor,
  idlePose,
  MOUTH_CLOSING_MS,
  petSprite,
  stampEyeHighlights,
  type SpriteKey,
} from './sprite'
import type { GreyMode, PetMood, PetSpeciesId } from './types'
import { drawParadiseWalkers, drawShootingStar } from './windowExtras'

export interface ActiveMotion {
  readonly table: MotionTable
  readonly startMs: number
}

export interface ScenePet {
  readonly species: PetSpeciesId
  readonly coat: string

  readonly mood: PetMood

  readonly seed: number

  readonly patUntilMs?: number

  readonly squishUntilMs?: number

  readonly motion?: ActiveMotion | null

  readonly wakeStartMs?: number | null
}

export interface SceneVisitor {
  readonly species: PetSpeciesId
  readonly coat: string

  readonly joyUntilMs?: number

  readonly outlined?: boolean

  readonly hat?: string

  readonly hatGrowth?: number
}

export interface SceneMoments {
  readonly rainbow?: boolean
  readonly paradise?: boolean
  readonly star?: boolean
  readonly gold?: boolean

  readonly gift?: GiftKind | null

  readonly sill?: readonly GiftKind[]
}

export interface SceneInput {
  readonly room: ResolvedRoom
  readonly sign: SignData

  readonly lampLevel: number
  readonly pet: ScenePet | null

  readonly visitors?: readonly SceneVisitor[]
  readonly moments?: SceneMoments
  readonly particles?: ParticleState | null

  readonly reduceMotion?: boolean

  readonly hatLife?: HatLife

  readonly hatPatMs?: number

  readonly hatPatRunMs?: number

  readonly hatCoinsMs?: number

  readonly hatGrowMs?: number

  readonly clockMs?: number | null
}

export interface PetFrame {
  readonly mood: PetMood
  readonly sprite: SpriteKey

  readonly pose: Pose

  readonly origin: readonly [number, number]

  readonly colorFromRow: number | null
}

export function petFrame(
  pet: ScenePet,
  tMs: number,
  reduceMotion = false
): PetFrame {
  let pose: Pose = REST_POSE
  let mood = pet.mood
  let colorFromRow: number | null = null
  let wakeGrey: GreyMode | null = null
  let moving = false
  if (pet.motion) {
    pose = evaluateMotion(pet.motion.table, tMs - pet.motion.startMs).pose
    mood = pose.mood
    moving = true
  }
  if (pet.wakeStartMs !== undefined && pet.wakeStartMs !== null) {
    const u = tMs - pet.wakeStartMs
    pose = evaluateMotion(WAKE, u).pose
    mood = pose.mood
    colorFromRow = WAKE.colorFromRow(u)

    wakeGrey = greyModeFor(pet.mood === 'dead' ? 'weak' : pet.mood)
    moving = true
  }
  if (!moving && pet.patUntilMs !== undefined && tMs < pet.patUntilMs)
    mood = 'joy'
  if (reduceMotion) pose = { ...REST_POSE, mood: pose.mood }

  const squish = pet.squishUntilMs !== undefined && tMs < pet.squishUntilMs
  const idle = idlePose(mood, reduceMotion ? 0 : tMs, pet.seed, { squish })
  const sprite: SpriteKey = {
    face: idle.face,
    bob: idle.bob + pose.bobAdd,
    tail: idle.tail,
    blink: reduceMotion ? false : idle.blink,
    flip: pose.flip,
    lie: idle.lie || pose.lie,
    grey: wakeGrey ?? greyModeFor(mood),
  }
  return {
    mood,
    sprite,
    pose,
    origin: [Math.round(PET_X + pose.dx), Math.round(PET_Y + pose.dy)],
    colorFromRow,
  }
}

function hatMomentOf(
  input: SceneInput,
  pet: Pick<ScenePet, 'species' | 'coat'>,
  tMs: number,
  reduceMotion: boolean
): HatMoment {
  return {
    tMs: reduceMotion ? 0 : tMs,
    species: pet.species,
    coat: pet.coat,
    season: input.room.season,
    time: input.room.time,
    growth: input.hatLife?.growth ?? FULL_GROWTH,
    wentOut: input.hatLife?.wentOut ?? true,
    patMs: reduceMotion ? -Infinity : (input.hatPatMs ?? -Infinity),
    patRunMs: reduceMotion
      ? -Infinity
      : (input.hatPatRunMs ?? input.hatPatMs ?? -Infinity),
    coinsMs: reduceMotion ? -Infinity : (input.hatCoinsMs ?? -Infinity),
    growMs: reduceMotion ? -Infinity : (input.hatGrowMs ?? -Infinity),
    clockMs: input.clockMs ?? null,
  }
}

function petHat(
  pet: Pick<ScenePet, 'species'>,
  frame: PetFrame,
  hat: string,
  growth?: number
): { sprite: PixelBuffer; at: [number, number]; grey: GreyMode } | null {
  if (hat === 'none' || frame.sprite.lie) return null
  const bob = frame.sprite.bob
  const cut = frame.colorFromRow
  const grey =
    cut !== null && cut > HAT_ANCHOR_Y[pet.species] + bob
      ? 'full'
      : (frame.sprite.grey ?? 'none')
  const sprite = hatSprite(hat, { flip: frame.sprite.flip, grey, growth })
  if (!sprite) return null
  return { sprite, at: hatOrigin(pet.species, frame.origin, bob, hat), grey }
}

const spriteBounds = new WeakMap<PixelBuffer, Viewport | null>()

function boundsOf(buf: PixelBuffer): Viewport | null {
  let bounds = spriteBounds.get(buf)
  if (bounds === undefined) {
    bounds = opaqueBounds(buf)
    spriteBounds.set(buf, bounds)
  }
  return bounds
}

export function petBox(
  pet: Pick<ScenePet, 'species' | 'coat'>,
  frame: PetFrame,
  hat = 'none',
  growth?: number
): Viewport | null {
  const boxes: Viewport[] = []
  const body = boundsOf(petSprite(pet.species, pet.coat, frame.sprite))
  if (body)
    boxes.push([
      body[0] + frame.origin[0],
      body[1] + frame.origin[1],
      body[2],
      body[3],
    ])
  const worn = petHat(pet, frame, hat, growth)
  const top = worn && boundsOf(worn.sprite)
  if (worn && top)
    boxes.push([top[0] + worn.at[0], top[1] + worn.at[1], top[2], top[3]])
  if (boxes.length === 0) return null
  const x0 = Math.min(...boxes.map((b) => b[0]))
  const y0 = Math.min(...boxes.map((b) => b[1]))
  const x1 = Math.max(...boxes.map((b) => b[0] + b[2]))
  const y1 = Math.max(...boxes.map((b) => b[1] + b[3]))
  return [x0, y0, x1 - x0, y1 - y0]
}

function drawPet(
  buf: PixelBuffer,
  pet: ScenePet,
  frame: PetFrame,
  subject: PixelMask,
  hat: string,
  moment: HatMoment,
  surfaces?: RoomSurfaces
): void {
  drawPetBody(buf, pet, frame, subject, surfaces)
  const worn = petHat(pet, frame, hat, moment.growth)
  if (!worn) return
  const shown = isBigHat(hat)
    ? hatFrame(hat, moment, { flip: frame.sprite.flip, grey: worn.grey })
    : worn.sprite
  blit(buf, shown, worn.at[0], worn.at[1])
  maskOpaque(subject, shown, worn.at[0], worn.at[1])
  if (surfaces) stampLayer(surfaces, shown, hatSurface(hat), ...worn.at)
  const ears = HAT_EARS_THROUGH[pet.species]
  if (!ears || !hatEarsThrough(hat)) return

  const lastRow = HAT_ANCHOR_Y[pet.species] + frame.sprite.bob - 2
  const cut = frame.colorFromRow
  const sprite = petSprite(pet.species, pet.coat, {
    ...frame.sprite,
    ...(cut !== null && cut > lastRow ? { grey: 'full' as const } : {}),
  })
  blit(buf, sprite, frame.origin[0], frame.origin[1], (color, col, row) => {
    if (row > lastRow || (col > ears[0] && col < ears[1])) return null
    if (surfaces)
      writeOptics(
        surfaces.optics,
        (row + frame.origin[1]) * SCENE_W + col + frame.origin[0],
        OPTIC.fur
      )
    return color
  })
}

function drawPetBody(
  buf: PixelBuffer,
  pet: ScenePet,
  frame: PetFrame,
  subject: PixelMask,
  surfaces?: RoomSurfaces
): void {
  const [ox, oy] = frame.origin
  const color = petSprite(pet.species, pet.coat, frame.sprite)
  maskOpaque(subject, color, ox, oy)
  if (surfaces) {
    stampLayer(surfaces, color, petSurface(Math.max(0, PET_Y - oy)), ox, oy)
    stampEyeHighlights(surfaces.optics, color, ox, oy)
  }
  const cut = frame.colorFromRow
  if (cut === null) {
    blit(buf, color, ox, oy)
    return
  }
  const grey = petSprite(pet.species, pet.coat, {
    ...frame.sprite,
    grey: 'full',
  })
  blit(buf, grey, ox, oy, (c, _x, y) => (y < cut ? c : null))
  blit(buf, color, ox, oy, (c, _x, y) => (y >= cut ? c : null))
}

function drawVisitor(
  buf: PixelBuffer,
  visitor: SceneVisitor,
  index: number,
  tMs: number,
  reduceMotion: boolean,
  subject: PixelMask,
  input: SceneInput,
  surfaces?: RoomSurfaces
): void {
  const [x, y] = VISITOR_SPOTS[index]
  const seed = 777 + index * 131
  const owner = index + 1
  const until = visitor.joyUntilMs
  const joy = until !== undefined && tMs < until
  const idle = idlePose(joy ? 'joy' : 'happy', reduceMotion ? 0 : tMs, seed)
  const sprite = petSprite(visitor.species, visitor.coat, {
    ...idle,
    blink: reduceMotion ? false : idle.blink,
    mouthClosing: until !== undefined && !joy && tMs < until + MOUTH_CLOSING_MS,
    flip: true,
    lie: false,
  })

  const shown = visitor.outlined ? outlinedSprite(sprite) : sprite
  const at = visitor.outlined ? 2 : 0
  blit(buf, shown, x - at, y - at)
  maskOpaque(subject, shown, x - at, y - at)
  if (surfaces) {
    if (visitor.outlined) stampLayer(surfaces, shown, overlay, x - at, y - at)
    stampLayer(surfaces, sprite, petSurface(0, owner), x, y)
    stampEyeHighlights(surfaces.optics, sprite, x, y, owner)
  }
  const hat = visitor.hat
  if (!hat || hat === 'none') return
  const [hx, hy] = hatOrigin(visitor.species, [x, y], idle.bob, hat)
  const worn = isBigHat(hat)
    ? hatFrame(
        hat,
        {
          ...hatMomentOf(input, visitor, tMs + seed * 97, reduceMotion),
          growth: visitor.hatGrowth ?? FULL_GROWTH,
          wentOut: true,
          patMs: -Infinity,
          coinsMs: -Infinity,
        },
        { flip: true }
      )
    : hatSprite(hat, { flip: true })
  if (!worn) return
  blit(buf, worn, hx, hy)
  maskOpaque(subject, worn, hx, hy)
  if (surfaces) stampLayer(surfaces, worn, hatSurface(hat, owner), hx, hy)
}

const OUTLINE = rgbPalette({ light: '#fffbe6', dark: '#3a2a20' })

function outlinedSprite(sprite: PixelBuffer): PixelBuffer {
  const out = createBuffer(sprite.width + 4, sprite.height + 4)
  const inside = (x: number, y: number) =>
    x >= 0 &&
    y >= 0 &&
    x < sprite.width &&
    y < sprite.height &&
    isOpaque(sprite, x, y)
  const ring =
    (filled: (x: number, y: number) => boolean) => (x: number, y: number) =>
      !filled(x, y) &&
      (filled(x - 1, y) ||
        filled(x + 1, y) ||
        filled(x, y - 1) ||
        filled(x, y + 1))
  const light = ring(inside)
  const dark = ring((x, y) => inside(x, y) || light(x, y))
  for (let y = -2; y < sprite.height + 2; y++) {
    for (let x = -2; x < sprite.width + 2; x++) {
      if (light(x, y)) setPixel(out, x + 2, y + 2, OUTLINE.light)
      else if (dark(x, y)) setPixel(out, x + 2, y + 2, OUTLINE.dark)
    }
  }
  blit(out, sprite, 2, 2)
  return out
}

function drawVisitors(
  buf: PixelBuffer,
  visitors: readonly SceneVisitor[],
  tMs: number,
  reduceMotion: boolean,
  subject: PixelMask,
  input: SceneInput,
  surfaces?: RoomSurfaces
): void {
  visitors
    .slice(0, VISITOR_SPOTS.length)
    .map((visitor, i) => ({ visitor, i, spot: VISITOR_SPOTS[i] }))
    .sort(
      (a, b) =>
        Number(!!a.visitor.outlined) - Number(!!b.visitor.outlined) ||
        a.spot[1] - b.spot[1]
    )
    .forEach(({ visitor, i }) =>
      drawVisitor(buf, visitor, i, tMs, reduceMotion, subject, input, surfaces)
    )
}

const subject = createMask(SCENE_W, SCENE_H)
const exposed = createMask(SCENE_W, SCENE_H)

let canvasSurfaces: RoomSurfaces | undefined

const frontLayer = createBuffer(SCENE_W, SCENE_H)

const SPARKLE = rgbPalette({ core: '#fffbe6', ray: '#ffd34a' })
const SPARKLE_SHAPE: readonly (readonly [number, number])[] = [
  [0, -1],
  [-1, 0],
  [0, 0],
  [1, 0],
  [0, 1],
]

function drawGiftSparkle(
  buf: PixelBuffer,
  tMs: number,
  optics?: PixelBuffer
): void {
  if (Math.floor(tMs / 400) % 3 !== 0) return
  const sx = 98 + Math.round(Math.sin(tMs / 300) * 4)
  const sy = 84 + Math.round(Math.cos(tMs / 300) * 2)
  SPARKLE_SHAPE.forEach(([a, b], i) => {
    const color = i === 2 ? SPARKLE.core : SPARKLE.ray
    setPixel(buf, sx + a, sy + b, color)
    if (optics)
      writeOptics(
        optics,
        (sy + b) * SCENE_W + sx + a,
        OPTIC.background,
        color,
        i === 2 ? 1 : 0.55
      )
  })
}

export function composeScene(
  input: SceneInput,
  tMs: number,
  out: PixelBuffer = createBuffer(SCENE_W, SCENE_H),
  frame?: PetFrame | null,
  surfaces?: RoomSurfaces,
  lighting: 'canvas' | 'gpu' = 'canvas'
): PixelBuffer {
  if (!surfaces && lighting === 'canvas') {
    canvasSurfaces ??= createRoomSurfaces()
    surfaces = canvasSurfaces
  }
  const { room, moments = {}, reduceMotion = false } = input
  const level = Math.max(0, Math.min(5, Math.round(input.lampLevel)))
  const decor = {
    rainbow: moments.rainbow,
    sill: moments.sill,
    gift: moments.gift,
  }
  copyInto(out, drawRoomBase(room, input.sign, decor))
  const profiles =
    surfaces && resetRoomSurfaces(surfaces, room, input.sign, decor)

  const live = roomLiveParts(room)
  const masks = roomLayerMasks(room, input.sign, decor)
  if (moments.paradise) drawParadiseWalkers(out, tMs, masks.glass)
  if (moments.star) drawShootingStar(out, tMs, masks.glass)
  const roomMoment: RoomMoment = {
    optics: surfaces?.optics,
    relief: surfaces?.relief,
    bed: masks.bed,
    tMs: reduceMotion ? 0 : tMs,
    time: room.time,
    season: room.season,
    wallColor: room.wallColor,
    lampLevel: level,
    patMs: reduceMotion ? -Infinity : (input.hatPatMs ?? -Infinity),
    coinsMs: reduceMotion ? -Infinity : (input.hatCoinsMs ?? -Infinity),
  }
  const effects =
    live.fx.length > 0 || (input.pet && isBigHat(room.hat ?? 'none'))
  if (effects) exposed.data.set(masks.open.data)
  for (const { back, solid } of live.back) {
    back?.(out, roomMoment, masks.open)
    if (!solid || (back && !surfaces && !effects)) continue
    frontLayer.data.fill(0)
    solid.paint(frontLayer, roomMoment)
    const cover = solid.part === 'study' ? masks.bed : undefined
    if (surfaces && profiles)
      stampLayer(surfaces, frontLayer, profiles[solid.part], 0, 0, cover)
    if (cover) {
      const bed = cover.data
      for (let index = 0; index < bed.length; index++) {
        if (bed[index]) frontLayer.data[index * 4 + 3] = 0
      }
    }
    if (!back) blit(out, frontLayer, 0, 0)
    if (effects) maskOpaque(exposed, frontLayer, 0, 0, false)
  }

  subject.data.fill(0)
  drawVisitors(
    out,
    input.visitors ?? [],
    tMs,
    reduceMotion,
    subject,
    input,
    surfaces
  )

  const lamp = LAMPS[room.lamp]
  if (lamp.stool && input.visitors?.length) {
    const stool = stoolLayer()
    blit(out, stool, 0, 0)
    maskOpaque(subject, stool, 0, 0, false)
    if (surfaces && profiles) stampLayer(surfaces, stool, profiles.stool)
  }
  const lampImage = lampSprite(room.lamp, level, roomMoment.tMs)
  blit(out, lampImage, lamp.ox, lamp.oy)
  if (effects) maskOpaque(exposed, lampImage, lamp.ox, lamp.oy, false)
  maskOpaque(subject, lampImage, lamp.ox, lamp.oy, false)
  if (surfaces)
    stampLayer(
      surfaces,
      lampImage,
      lampSurface(lamp.stool, lampImage.emission),
      lamp.ox,
      lamp.oy
    )
  let origin: readonly [number, number] = [PET_X, PET_Y]
  let worn: {
    hat: BigHatId
    moment: HatMoment
    place: HatFxPlace
  } | null = null
  if (input.pet) {
    const pet = frame ?? petFrame(input.pet, tMs, reduceMotion)
    const hat = room.hat ?? 'none'
    const moment = hatMomentOf(input, input.pet, tMs, reduceMotion)
    drawPet(out, input.pet, pet, subject, hat, moment, surfaces)
    origin = pet.origin
    if (isBigHat(hat) && !pet.sprite.lie) {
      const [x, y] = hatOrigin(
        input.pet.species,
        pet.origin,
        pet.sprite.bob,
        hat
      )
      worn = { hat, moment, place: { x, y, flip: !!pet.sprite.flip } }
    }
  }

  const bedFront = bedFrontLayer(room.bed)
  if (bedFront) {
    blit(out, bedFront, 0, 0)
    if (effects) maskOpaque(exposed, bedFront, 0, 0, false)
    maskOpaque(subject, bedFront, 0, 0, false)
    if (surfaces && profiles) stampLayer(surfaces, bedFront, profiles.bedFront)
  }
  for (const front of live.front) {
    frontLayer.data.fill(0)
    front.paint(frontLayer, roomMoment)
    blit(out, frontLayer, 0, 0)
    if (effects) maskOpaque(exposed, frontLayer, 0, 0, false)
    maskOpaque(subject, frontLayer, 0, 0, false)
    if (surfaces && profiles)
      stampLayer(surfaces, frontLayer, profiles[front.part])
  }
  if (lighting === 'canvas')
    applyLighting(
      out,
      room.lamp,
      level,
      room.time,
      roomMoment.tMs,
      subject,
      masks.glass,
      surfaces?.optics
    )
  const roomDim = roomLiveDim(live, roomMoment)
  if (worn)
    drawHatRoom(
      out,
      worn.hat,
      worn.moment,
      worn.place,
      subject,
      exposed,
      roomDim,
      surfaces?.optics
    )
  else if (roomDim > 0) darken(out, roomDim)
  for (const fx of live.fx) fx(out, roomMoment, subject, exposed)

  if (moments.gift) drawGiftSparkle(out, roomMoment.tMs, surfaces?.optics)
  if (input.particles) {
    drawParticles(out, input.particles, tMs, origin, {
      frozen: reduceMotion,
      optics: surfaces?.optics,
    })
  }
  return out
}
