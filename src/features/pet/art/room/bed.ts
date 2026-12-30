import {
  createBuffer,
  createRng,
  dim,
  fillEllipse,
  fillRect,
  isOpaque,
  mix,
  pixelAt,
  plot,
  readRgb,
  rgb,
  rgbPalette,
  type PixelBuffer,
  type Rgb,
} from '@/lib/pixelArt'
import { BED_IDS, type BedId } from '@/types/pet'

import { SCENE_H, SCENE_W } from '../layout'
import { emissionFor, OPTIC, type Category, type Emission } from '../optics'

export { BED_IDS }
export type { BedId }

const C = {
  rugEdge: rgb('#8e3b37'),
  rugRed: rgb('#b8504a'),
  rugOrange: rgb('#d9824f'),
  cushionShadow: rgb('#3f6b8a'),
  cushion: rgb('#5a8ab0'),
  cushionLight: rgb('#7aa6c8'),
  cushionBase: rgb('#2f5470'),
  basketRim: rgb('#7a5230'),
  basketInside: rgb('#5a3a22'),
  basketCloth: rgb('#d9c39a'),
  weaveA: rgb('#a8743f'),
  weaveB: rgb('#8e5f31'),
  weaveTop: rgb('#c08a50'),
  hayDark: rgb('#c9a24a'),
  hay: rgb('#e0bf62'),
  strawDark: rgb('#a8822e'),
  strawLight: rgb('#f2d98a'),
}

type Paint = (x: number, y: number) => Rgb | null

function ell(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): number {
  const a = (x + 0.5 - cx) / rx
  const b = (y + 0.5 - cy) / ry
  return a * a + b * b
}

function inTilted(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  deg: number
): boolean {
  const t = (deg * Math.PI) / 180
  const dx = x + 0.5 - cx
  const dy = y + 0.5 - cy
  const u = (dx * Math.cos(t) + dy * Math.sin(t)) / rx
  const v = (-dx * Math.sin(t) + dy * Math.cos(t)) / ry
  return u * u + v * v <= 1
}

function paintBox(
  buf: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  paint: Paint,
  edge?: Paint
): void {
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  const hit = new Uint8Array(w * h)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const c = paint(x, y)
      if (c === null) continue
      plot(buf, x, y, c)
      hit[(y - y0) * w + (x - x0)] = 1
    }
  }
  if (!edge) return
  const at = (x: number, y: number) =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1 && hit[(y - y0) * w + (x - x0)]
  for (let y = y0 - 1; y <= y1 + 1; y++) {
    for (let x = x0 - 1; x <= x1 + 1; x++) {
      if (at(x, y)) continue
      if (!at(x - 1, y) && !at(x + 1, y) && !at(x, y - 1) && !at(x, y + 1))
        continue
      const c = edge(x, y)
      if (c !== null) plot(buf, x, y, c)
    }
  }
}

function line(
  buf: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  c: Rgb
): void {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1)
  for (let i = 0; i <= n; i++) {
    plot(buf, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c)
  }
}

function nearSegment(
  x: number,
  y: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number
): boolean {
  const px = x + 0.5 - x0
  const py = y + 0.5 - y0
  const dx = x1 - x0
  const dy = y1 - y0
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - t * dx, py - t * dy) <= r
}

function floorShadow(
  buf: PixelBuffer | null,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  f = 0.8
): void {
  if (!buf) return
  for (let y = Math.floor(cy - ry); y <= cy + ry; y++) {
    for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
      if (ell(x, y, cx, cy, rx, ry) <= 1)
        plot(buf, x, y, dim(readRgb(buf, x, y), f))
    }
  }
}

function bubble(
  buf: PixelBuffer,
  cx: number,
  cy: number,
  r: number,
  body: Rgb,
  rim: Rgb,
  glint: Rgb
): void {
  paintBox(
    buf,
    Math.floor(cx - r),
    Math.floor(cy - r),
    Math.ceil(cx + r),
    Math.ceil(cy + r),
    (x, y) => {
      const e = ell(x, y, cx, cy, r, r)
      if (e > 1) return null
      const lower = y + 0.5 - cy > 0.2 * r && x + 0.5 - cx > -0.3 * r
      return e > 0.5 && lower ? rim : body
    }
  )
  if (r >= 1.5) plot(buf, cx - r * 0.45, cy - r * 0.45, glint)
}

const TEA = rgbPalette({
  china: '#f7f4ee',
  light: '#ffffff',
  shade: '#dcd9d4',
  deep: '#b6b5bf',
  line: '#7f7c8e',
  inside: '#ebe5dc',
  insideDeep: '#cfc6ba',
  gold: '#e2ae38',
  goldLight: '#f8dc80',
  goldDark: '#a8781c',
  blue: '#3d6db3',
  blueLight: '#86aee2',
  blueDark: '#294f8c',
})

const CUP_Y = 76
const CUP_RX = 22
const CUP_RY = 4
const CUP_DEPTH = 14
const CUP_IN_RX = 20.5
const CUP_IN_RY = 3

const cupFront: Paint = (x, y) => {
  const fx = x + 0.5 - 68
  const a = fx / CUP_RX
  const inRim = ell(x, y, 68, CUP_Y, CUP_RX, CUP_RY) <= 1
  const inBowl = ell(x, y, 68, CUP_Y, CUP_RX, CUP_DEPTH) <= 1 && y + 0.5 > CUP_Y
  if (!inRim && !inBowl) {
    if (ell(x, y, 68, 89.5, 10, 2) <= 1) return y >= 90 ? TEA.deep : TEA.shade
    return null
  }
  if (ell(x, y, 68, CUP_Y, CUP_IN_RX, CUP_IN_RY) <= 1) return null
  if (y + 0.5 <= CUP_Y) return null
  if (inRim)
    return a < -0.35 ? TEA.goldLight : a > 0.6 ? TEA.goldDark : TEA.gold

  const d = y + 0.5 - (CUP_Y + CUP_RY * Math.sqrt(Math.max(0, 1 - a * a)))
  if (d >= 3 && d < 5) {
    if (d < 4 && (x & 3) === 1) return TEA.blueLight
    return a > 0.55 ? TEA.blueDark : TEA.blue
  }
  if (d >= 5 && d < 6) {
    return (x & 3) === 1 || (x & 3) === 2
      ? a > 0.55
        ? TEA.blueDark
        : TEA.blue
      : bodyTone(a, y)
  }
  if (d >= 9.5 && d < 10.5 && Math.abs(a) < 0.8) return TEA.gold
  return bodyTone(a, y)
}

function bodyTone(a: number, y: number): Rgb {
  if (a < -0.62 && a > -0.8 && y < 86) return TEA.light
  if (a > 0.82 || (y >= 88 && a > 0.2)) return TEA.deep
  if (a > 0.5 || y >= 88) return TEA.shade
  return TEA.china
}

const CLAM = rgbPalette({
  outline: '#7e5f45',
  lip: '#f3e4cb',
  lipLight: '#fff8ec',
  inside: '#efdcbd',
  insideLight: '#f9eedb',
  insideShade: '#dcc39d',
  groove: '#bd9a6c',
  hinge: '#a8835c',
  hingeDark: '#8a6a4a',
  outer: '#e6c99c',
  outerLight: '#f2dcb6',
  outerShade: '#cfae7f',
  outerDeep: '#b38f62',
  pearl: '#f7f3f2',
  pearlRim: '#cbbfd4',
  pearlGlint: '#ffffff',
})

const CLAM_HX = 68
const CLAM_HY = 80
const CLAM_R = 28
const CLAM_RIBS = 7

const CLAM_A0 = 0.44
const CLAM_A1 = Math.PI - 0.44

const CLAM_EAR_TOP = 70
const CLAM_EAR_FOOT = 77

const clamUpper: Paint = (x, y) => {
  const dx = x + 0.5 - CLAM_HX
  const yc = y + 0.5
  const dy = CLAM_HY - yc
  const th = Math.atan2(dy, dx)
  const inFan = dy >= 0 && th >= CLAM_A0 && th <= CLAM_A1

  if (yc >= CLAM_EAR_TOP && yc < CLAM_EAR_FOOT) {
    const reach = 12 + (yc - CLAM_EAR_TOP)
    if (Math.abs(dx) <= reach) {
      if (yc >= CLAM_EAR_FOOT - 1) return CLAM.hingeDark
      if (yc >= CLAM_EAR_FOOT - 2) return CLAM.hinge
      if (!inFan) return dx < 0 ? CLAM.insideShade : CLAM.groove
    }
  }
  if (!inFan) return null
  const r = Math.hypot(dx, dy) / CLAM_R
  const span = (th - CLAM_A0) / (CLAM_A1 - CLAM_A0)
  const rib = span * CLAM_RIBS
  const f = rib - Math.floor(rib)

  const edge = 0.96 + 0.04 * Math.sin(Math.PI * f)
  if (r > edge) return null
  if (r > edge - 0.07) return dx < -6 ? CLAM.lipLight : CLAM.lip

  if (r > 0.3 && (f < 0.1 || f > 0.92)) return CLAM.groove
  if (dx < -10) return CLAM.insideLight
  return dx > 10 ? CLAM.insideShade : CLAM.inside
}

const clamInside: Paint = (x, y) => {
  if (ell(x, y, 68, 81, 27, 4.5) > 1) return null
  if (ell(x, y, 68, 81, 25, 3.3) > 1) return x < 56 ? CLAM.lipLight : CLAM.lip
  return x > 82 ? CLAM.insideShade : CLAM.inside
}

const clamLower: Paint = (x, y) => {
  const fx = x + 0.5 - 68
  const yc = y + 0.5
  if (yc < 81 || ell(x, y, 68, 81, 28, 12) > 1) return null
  if (ell(x, y, 68, 81, 27, 4.5) <= 1) return null
  const ang = Math.atan2(fx, 99 - yc)
  const rib = ang * 5
  const f = rib - Math.floor(rib)
  const lip = 81 + 4.5 * Math.sqrt(Math.max(0, 1 - (fx / 27) ** 2))
  if (yc < lip + 1) return fx < -12 ? CLAM.lipLight : CLAM.lip
  if (f < 0.12) return CLAM.outerDeep
  if (yc > 90) return CLAM.outerShade
  if (fx < -12) return CLAM.outerLight
  return fx > 14 ? CLAM.outerShade : CLAM.outer
}

const BOAT = rgbPalette({
  paint: '#3e8f98',
  paintLight: '#5fb1b4',
  paintShade: '#2d6e79',
  seam: '#235660',
  bottom: '#a9452f',
  bottomShade: '#83321f',
  gunwale: '#7a4a26',
  gunwaleLight: '#a8703f',
  outline: '#2e2420',
  stripe: '#f0e4c6',
  stripeShade: '#cbbd9a',
  inner: '#9a6136',
  innerLight: '#bb7f48',
  floor: '#7a4a28',
  seat: '#cf9a5e',
  oar: '#e2b676',
  oarShade: '#b08248',
  oarTip: '#c9483a',
  lantern: '#ffce67',
})

const boatU = (x: number) => (x + 0.5 - 68) / 31
const boatGun = (u: number) => 80 - 1.5 * u * u - (u < 0 ? 6 * u ** 4 : 0)
const boatOpen = (u: number) =>
  u < 0
    ? 5.5 * Math.max(0, 1 - u * u) ** 0.75
    : 5.5 * Math.sqrt(Math.max(0, 1 - (u / 1.15) ** 2))
const boatKeel = (u: number) => (u < 0 ? 92 - 16 * u ** 4 : 92 - 11 * u ** 4)

const boatHull: Paint = (x, y) => {
  const u = boatU(x)
  if (u < -1 || u > 1) return null
  const gun = boatGun(u)
  const keel = boatKeel(u)
  const yc = y + 0.5
  const d = yc - gun
  if (d < 0 || yc > keel) return null
  if (d < 1) return u < -0.2 ? BOAT.gunwaleLight : BOAT.gunwale
  if (d < 2) return BOAT.gunwale
  if (d < 3) return u > 0.55 ? BOAT.stripeShade : BOAT.stripe
  if (keel - yc < 2.5) return u > 0.4 ? BOAT.bottomShade : BOAT.bottom
  if (Math.floor(d - 3) % 3 === 2) return BOAT.seam
  if (u > 0.93 || u > 0.45) return BOAT.paintShade
  return u < -0.5 ? BOAT.paintLight : BOAT.paint
}

const boatEdge: Paint = (x, y) => {
  const u = Math.max(-1, Math.min(1, boatU(x)))
  return y + 0.5 > boatGun(u) + 1 ? BOAT.outline : null
}

const boatInside: Paint = (x, y) => {
  const u = boatU(x)
  if (u < -1 || u > 1) return null
  const gun = boatGun(u)
  const far = gun - boatOpen(u)
  const yc = y + 0.5
  if (yc < far - 1 || yc >= gun) return null
  if (yc < far) return BOAT.gunwale
  if (x >= 86 && x <= 88) return BOAT.seat
  if (yc < far + 1.5) return BOAT.innerLight
  return yc < far + 3 ? BOAT.inner : BOAT.floor
}

const DONUT = rgbPalette({
  dough: '#e2a864',
  doughLight: '#f2c88c',
  doughShade: '#bb7d3f',
  doughDark: '#8c5629',
  hole: '#6e4020',
  glaze: '#f392b4',
  glazeLight: '#ffc6da',
  glazeShade: '#d96b94',
  crumb: '#f8deb0',
  outline: '#6a3c1c',
})

const SPRINKLE = rgbPalette({
  white: '#fff8ec',
  yellow: '#ffd23f',
  blue: '#4fb3f0',
  green: '#6fd06a',
  purple: '#9b6cf0',
})
type SprinkleColor = keyof typeof SPRINKLE

const DONUT_RX = 27
const HOLE_X = 68
const HOLE_Y = 77
const HOLE_RX = 13
const HOLE_RY = 3.2

const SPRINKLES: ReadonlyMap<number, Rgb> = (() => {
  const strokes: readonly (readonly [
    number,
    number,
    '-' | '|' | '\\' | '/',
    SprinkleColor,
  ])[] = [
    [43, 79, '|', 'yellow'],
    [46, 75, '/', 'blue'],
    [47, 80, '-', 'white'],
    [50, 73, '-', 'green'],
    [51, 77, '\\', 'purple'],
    [45, 83, '-', 'green'],
    [50, 83, '/', 'yellow'],
    [54, 81, '|', 'blue'],

    [56, 72, '\\', 'yellow'],
    [79, 72, '/', 'white'],

    [57, 85, '-', 'white'],
    [61, 83, '/', 'purple'],
    [64, 86, '\\', 'yellow'],
    [68, 83, '-', 'green'],
    [72, 86, '/', 'blue'],
    [75, 83, '\\', 'white'],
    [79, 85, '-', 'purple'],

    [82, 81, '|', 'yellow'],
    [85, 78, '\\', 'green'],
    [87, 83, '/', 'white'],
    [90, 81, '-', 'blue'],
    [84, 74, '-', 'purple'],
  ]
  const out = new Map<number, Rgb>()
  for (const [x, y, dir, color] of strokes) {
    const [dx, dy] =
      dir === '-'
        ? [1, 0]
        : dir === '|'
          ? [0, 1]
          : dir === '/'
            ? [1, -1]
            : [1, 1]
    out.set(y * SCENE_W + x, SPRINKLE[color])
    out.set((y + dy) * SCENE_W + x + dx, SPRINKLE[color])
  }
  return out
})()

const BITES: readonly (readonly [number, number, number])[] = [
  [88, 73, 4.2],
  [94.5, 78, 4],
]

const biteAt = (x: number, y: number) =>
  Math.min(...BITES.map(([bx, by, r]) => ell(x, y, bx, by, r, r)))

const donutAt: Paint = (x, y) => {
  const fx = x + 0.5 - 68
  const a = fx / DONUT_RX
  if (Math.abs(a) > 1) return null
  const inGlaze = ell(x, y, 68, 79.5, DONUT_RX, 9) <= 1
  const inDough = ell(x, y, 68, 83, DONUT_RX, 10) <= 1
  if (!inGlaze && !inDough) return null

  const bite = biteAt(x, y)
  if (bite <= 1) return null
  if (bite <= 1.7) return DONUT.crumb
  if (ell(x, y, HOLE_X, HOLE_Y, HOLE_RX, HOLE_RY) <= 1)
    return y + 0.5 < HOLE_Y ? DONUT.doughDark : DONUT.hole
  if (ell(x, y, HOLE_X, HOLE_Y, HOLE_RX + 1.6, HOLE_RY + 1.1) <= 1)
    return y + 0.5 < HOLE_Y ? DONUT.doughShade : DONUT.dough

  const drip = [0, 1, 2, 1, 0, 0, 0][((x % 7) + 7) % 7]
  const glazeEnd = 79.5 + 9 * Math.sqrt(1 - a * a) - 2 + drip
  if (inGlaze && y + 0.5 < glazeEnd) {
    const sprinkle = SPRINKLES.get(y * SCENE_W + x)
    if (sprinkle && y + 1 < glazeEnd) return sprinkle
    const top = (y + 0.5 - 70.5) / 9
    if (a < -0.5 && top < 0.55 && a > -0.85) return DONUT.glazeLight
    if (a > 0.6 || y + 1.5 >= glazeEnd) return DONUT.glazeShade
    return DONUT.glaze
  }
  if (y >= 91 || a > 0.7) return DONUT.doughShade
  return a < -0.6 ? DONUT.doughLight : DONUT.dough
}

function donutCut(x: number): number {
  const a = (x + 0.5 - HOLE_X) / (HOLE_RX + 1.6)
  return Math.abs(a) < 1
    ? HOLE_Y + (HOLE_RY + 1.1) * Math.sqrt(1 - a * a)
    : HOLE_Y
}

const POUF = rgbPalette({
  top: '#c4673b',
  topLight: '#d9824f',
  leather: '#b2552d',
  light: '#cd7444',
  shade: '#8c3f20',
  dark: '#682c16',
  piping: '#5c2612',
  stitch: '#f2deb6',
  emboss: '#8f421f',
})

const POUF_RX = 23
const POUF_TOP = 78
const POUF_BOTTOM = 92

const poufW = (y: number) =>
  POUF_RX +
  1.6 *
    Math.sin(
      Math.PI *
        Math.max(0, Math.min(1, (y - POUF_TOP) / (POUF_BOTTOM - POUF_TOP)))
    )

const poufAt: Paint = (x, y) => {
  const fx = x + 0.5 - 68
  const yc = y + 0.5
  if (ell(x, y, 68, POUF_TOP, POUF_RX, 5) <= 1) {
    if (ell(x, y, 68, POUF_TOP, POUF_RX - 1.3, 4) > 1) return POUF.piping

    const ring = ell(x, y, 68, POUF_TOP, 15, 2.8)
    if (ring <= 1 && ell(x, y, 68, POUF_TOP, 13.5, 2) > 1)
      return (x & 1) === 0 ? POUF.stitch : POUF.top
    const ang = Math.atan2((yc - POUF_TOP) * 4.8, fx)
    const s8 = (ang / Math.PI) * 8
    const f = s8 - Math.floor(s8)
    if (ring > 1 && (f < 0.08 || f > 0.92)) return POUF.shade
    return fx < -8 && yc < POUF_TOP + 1 ? POUF.topLight : POUF.top
  }
  const w = poufW(yc)
  const a = fx / w
  if (yc < POUF_TOP || Math.abs(a) > 1) return null
  if (yc > POUF_BOTTOM + 4 * Math.sqrt(Math.max(0, 1 - a * a))) return null

  const d = yc - (POUF_TOP + 5 * Math.sqrt(Math.max(0, 1 - a * a)))
  if (d < 1) return POUF.piping
  const tone =
    a < -0.62
      ? POUF.light
      : a > 0.78
        ? POUF.dark
        : a > 0.45
          ? POUF.shade
          : POUF.leather
  if (d >= 3 && d < 8) {
    const row = Math.floor(d - 3)
    if (row === 0 || row === 4) return POUF.emboss
    const k = ((x % 6) + 6) % 6
    const zig = k < 3 ? k : 6 - k
    if (row - 1 === zig || (row === 2 && k === 0)) {
      return Math.abs(a) > 0.86 ? POUF.emboss : POUF.stitch
    }
    return Math.abs(a) > 0.8 ? POUF.dark : POUF.emboss
  }

  for (const s of [-0.75, -0.3, 0.3, 0.75]) {
    if (Math.abs(a - s) * w < 0.5) return a > 0.45 ? POUF.dark : POUF.shade
  }
  if (d >= 11) return a > 0.2 ? POUF.dark : POUF.shade
  return tone
}

const NEST = rgbPalette({
  moss: '#6f9444',
  mossLight: '#93b85c',
  mossDark: '#4e6e30',
  outline: '#4a4642',
  white: '#f5f2ea',
  whiteShade: '#cfc8ba',
  quill: '#9a8a70',
  brown: '#b88a58',
  brownDark: '#6e4f30',
})

const PEBBLE_TONES = [
  '#a39b90',
  '#8f8c88',
  '#b8a68c',
  '#9ca5a8',
  '#c4baac',
  '#a8927a',
].map(rgb)

interface Pebble {
  x: number
  y: number
  rx: number
  ry: number
  tone: Rgb
  front: boolean
}

const PEBBLES: readonly Pebble[] = (() => {
  const r = createRng(11)
  const out: Pebble[] = []
  const n = 15
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2 + (r() - 0.5) * 0.18
    const y = 84 + Math.sin(th) * 6.5
    out.push({
      x: 68 + Math.cos(th) * 26.5,
      y,
      rx: 3.6 + r() * 1.2,
      ry: 2.6 + r() * 0.7,
      tone: PEBBLE_TONES[Math.floor(r() * PEBBLE_TONES.length)],
      front: Math.sin(th) > 0.55,
    })
  }
  return out.sort((p, q) => p.y - q.y)
})()

function drawPebble(buf: PixelBuffer, p: Pebble): void {
  paintBox(
    buf,
    Math.floor(p.x - p.rx),
    Math.floor(p.y - p.ry),
    Math.ceil(p.x + p.rx),
    Math.ceil(p.y + p.ry),
    (x, y) => {
      const e = ell(x, y, p.x, p.y, p.rx, p.ry)
      if (e > 1) return null
      const dx = x + 0.5 - p.x
      const dy = y + 0.5 - p.y
      if (dx < -0.2 * p.rx && dy < -0.15 * p.ry && e < 0.6)
        return mix(p.tone, rgb('#ffffff'), 0.35)
      if (dy > 0.35 * p.ry || dx > 0.6 * p.rx) return dim(p.tone, 0.8)
      return p.tone
    },
    (x, y) => (y + 0.5 > p.y - p.ry * 0.6 ? NEST.outline : null)
  )
}

function feather(
  buf: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  vane: Rgb,
  vaneShade: Rgb,
  quill: Rgb,
  barred?: Rgb
): void {
  const len = Math.hypot(x1 - x0, y1 - y0)
  const deg = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI
  const cx = (x0 + x1) / 2 + (x1 - x0) * 0.12
  const cy = (y0 + y1) / 2 + (y1 - y0) * 0.12
  paintBox(
    buf,
    Math.floor(Math.min(x0, x1) - 3),
    Math.floor(Math.min(y0, y1) - 3),
    Math.ceil(Math.max(x0, x1) + 3),
    Math.ceil(Math.max(y0, y1) + 3),
    (x, y) => {
      if (!inTilted(x, y, cx, cy, len * 0.42, 1.9, deg)) return null

      const side = (x + 0.5 - x0) * (y1 - y0) - (y + 0.5 - y0) * (x1 - x0)
      if (barred && (Math.round(x + y) & 3) === 0) return barred
      return side > 0 ? vaneShade : vane
    }
  )
  line(buf, x0, y0, x0 + (x1 - x0) * 0.85, y0 + (y1 - y0) * 0.85, quill)
}

const CHEESE = rgbPalette({
  top: '#f5d364',
  topLight: '#fbe38e',
  cut: '#f8df82',
  cutShade: '#ebc75c',
  hole: '#d9aa3c',
  holeDark: '#b98a24',
  rind: '#d98a26',
  rindLight: '#eba63e',
  rindShade: '#b06a18',
  outline: '#7e5214',
})

const WHEEL_RX = 27
const WHEEL_RY = 6.5
const WHEEL_TOP = 79
const WHEEL_H = 12
const WEDGE_FROM = (12 * Math.PI) / 180
const WEDGE_TO = (74 * Math.PI) / 180

const inWedge = (th: number) => th >= WEDGE_FROM && th <= WEDGE_TO

const wheelAngle = (x: number, y: number) =>
  Math.atan2((y - WHEEL_TOP) / WHEEL_RY, (x - 68) / WHEEL_RX)

const TOP_HOLES: readonly (readonly [number, number, number, number])[] = [
  [48, 78.5, 2.6, 1.3],
  [56, 82.5, 1.8, 1],
  [84, 76, 1.8, 0.9],
  [44, 82, 1.5, 0.8],
  [60, 75, 1.4, 0.7],
  [76, 74.5, 1.3, 0.6],
]

const CUT_HOLES: readonly (readonly [number, number, number])[] = [
  [0.7, 4.5, 2],
  [0.9, 9, 1.4],
  [0.48, 9, 1.5],
  [0.86, 2.2, 1.1],
  [0.58, 1.6, 0.9],
]

function cutFace(x: number, y: number): Rgb | null {
  const px = WHEEL_RX * Math.cos(WEDGE_FROM)
  const py = WHEEL_RY * Math.sin(WEDGE_FROM)
  const t = (x + 0.5 - 68) / px
  if (t < 0 || t > 1) return null
  const d = y + 0.5 - (WHEEL_TOP + t * py)
  if (d < 0 || d > WHEEL_H) return null
  if (t > 0.95) return CHEESE.rindShade
  for (const [ht, hd, hr] of CUT_HOLES) {
    const e = (((t - ht) * px) ** 2 + (d - hd) ** 2) / (hr * hr)
    if (e <= 1) return d < hd ? CHEESE.holeDark : CHEESE.hole
  }
  if (d < 1) return CHEESE.topLight
  return d > WHEEL_H - 2 || t < 0.12 ? CHEESE.cutShade : CHEESE.cut
}

const cheeseAt: Paint = (x, y) => {
  const fx = x + 0.5 - 68
  const a = fx / WHEEL_RX
  if (Math.abs(a) > 1) return null
  const yc = y + 0.5
  if (ell(x, y, 68, WHEEL_TOP, WHEEL_RX, WHEEL_RY) <= 1) {
    if (!inWedge(wheelAngle(x + 0.5, yc))) {
      if (ell(x, y, 68, WHEEL_TOP, WHEEL_RX - 1.2, WHEEL_RY - 0.9) > 1)
        return a < -0.3 ? CHEESE.rindLight : CHEESE.rind
      for (const [hx, hy, hrx, hry] of TOP_HOLES) {
        if (ell(x, y, hx, hy, hrx, hry) <= 1)
          return yc < hy ? CHEESE.holeDark : CHEESE.hole
      }
      return a < -0.45 && yc < WHEEL_TOP ? CHEESE.topLight : CHEESE.top
    }
    return cutFace(x, y)
  }
  const front = WHEEL_TOP + WHEEL_RY * Math.sqrt(1 - a * a)
  if (yc < front || yc > front + WHEEL_H) return null
  const side = Math.atan2(Math.sqrt(1 - a * a), a)
  if (inWedge(side)) return cutFace(x, y)

  if (
    inWedge(
      Math.atan2(
        Math.sqrt(Math.max(0, 1 - ((fx + 1) / WHEEL_RX) ** 2)),
        (fx + 1) / WHEEL_RX
      )
    )
  )
    return CHEESE.rindShade
  if (a < -0.65) return CHEESE.rindLight
  if (a > 0.55 || yc > front + WHEEL_H - 2) return CHEESE.rindShade
  return CHEESE.rind
}

const HAMMOCK = rgbPalette({
  red: '#c9483a',
  cream: '#f1e3c2',
  teal: '#2f8b8a',
  mustard: '#e6b23c',
  inner: '#a63a2f',
  innerCream: '#cdbd9c',
  innerTeal: '#256e6d',
  innerMustard: '#bf9030',
  outline: '#5a2a24',
  post: '#9a6a3e',
  postLight: '#b98654',
  postDark: '#6a4424',
  rope: '#d8c49a',
  ropeShade: '#a8936a',
  lantern: '#fff0aa',
})

const HM_X0 = 42
const HM_X1 = 94
const hmU = (x: number) => ((x + 0.5 - HM_X0) / (HM_X1 - HM_X0)) * 2 - 1

const hmBack = (u: number) => 72.5 + 5 * (1 - u * u)
const hmLip = (u: number) => 74 + 6.5 * (1 - u * u)
const hmBelly = (u: number) => 76.5 + 10 * (1 - u * u)
const STRIPES = [
  'red',
  'cream',
  'teal',
  'cream',
  'mustard',
  'cream',
  'red',
] as const

const hammockInside: Paint = (x, y) => {
  const u = hmU(x)
  if (u < -1 || u > 1) return null
  const yc = y + 0.5
  if (yc < hmBack(u) || yc >= hmLip(u)) return null
  const k = Math.floor(((yc - hmBack(u)) / (hmLip(u) - hmBack(u))) * 3)
  return [HAMMOCK.inner, HAMMOCK.innerCream, HAMMOCK.innerTeal][Math.min(2, k)]
}

const hammockFront: Paint = (x, y) => {
  const u = hmU(x)
  if (u < -1 || u > 1) return null
  const yc = y + 0.5
  const lip = hmLip(u)
  const belly = hmBelly(u)
  if (yc < lip || yc > belly) return null
  const k = Math.floor(((yc - lip) / (belly - lip)) * STRIPES.length)
  const c = HAMMOCK[STRIPES[Math.min(STRIPES.length - 1, k)]]
  return u > 0.55 || yc > belly - 1 ? dim(c, 0.85) : c
}

const hammockEdge: Paint = (x, y) => {
  const u = hmU(x)
  return u >= -1.1 && u <= 1.1 && y + 0.5 > hmLip(Math.max(-1, Math.min(1, u)))
    ? HAMMOCK.outline
    : null
}

function hammockStand(buf: PixelBuffer, x: number, side: -1 | 1): void {
  fillRect(buf, x, 64, x + 2, 93, HAMMOCK.post)
  fillRect(
    buf,
    side < 0 ? x : x + 1,
    64,
    side < 0 ? x + 1 : x + 2,
    93,
    side < 0 ? HAMMOCK.postLight : HAMMOCK.postDark
  )
  fillRect(buf, x - 4, 92, x + 6, 94, HAMMOCK.postDark)
  fillRect(buf, x - 4, 92, x + 6, 93, HAMMOCK.post)
  fillRect(buf, x - 1, 63, x + 3, 65, HAMMOCK.postDark)
  fillRect(buf, x, 60, x + 2, 63, HAMMOCK.lantern)
  fillRect(buf, x - 1, 59, x + 3, 60, HAMMOCK.postDark)
  fillRect(buf, x, 58, x + 2, 59, HAMMOCK.post)
  line(buf, x + 1 - side * 4, 91, x + 1 - side * 1, 85, HAMMOCK.postDark)
}

const BREAD = rgbPalette({
  crust: '#d68d38',
  crustLight: '#e6a64e',
  crustTop: '#f2c069',
  crustShade: '#a8622a',
  crustDark: '#6a3814',
  crumb: '#f3dca4',
  crumbShade: '#dcb874',
  flour: '#f7f0e2',
})

const LOAF_RX = 28
const LOAF_MID = 86
const LOAF_UP = 10.5
const LOAF_DOWN = 5

const SCORES: readonly (readonly [number, number, number])[] = [
  [45, 82, 4.4],
  [55, 79, 5],
  [68, 77.5, 5.5],
  [81, 79, 5],
  [91, 82, 4.4],
]

const loafS = (a: number) => 1 - Math.abs(a) ** 2.6

function loafEar(x: number): number {
  for (const [sx, , len] of SCORES) {
    const t = (x + 0.5 - (sx - len * 0.85)) / (len * 1.7)
    if (t >= 0 && t <= 1) return 1.6 * t
  }
  return 0
}

const loafAt: Paint = (x, y) => {
  const fx = x + 0.5 - 68
  const a = fx / LOAF_RX
  if (Math.abs(a) >= 1) return null
  const yc = y + 0.5
  const s = loafS(a)
  const top = LOAF_MID - LOAF_UP * s - loafEar(x) * s
  const bottom = LOAF_MID + LOAF_DOWN * Math.sqrt(s)
  if (yc < top || yc > bottom) return null
  for (const [sx, sy, len] of SCORES) {
    const tilt = -32
    if (inTilted(x, y, sx, sy, len, 1.9, tilt))
      return inTilted(x, y + 1, sx, sy, len, 1.9, tilt)
        ? BREAD.crumb
        : BREAD.crumbShade
    if (inTilted(x, y - 1, sx, sy, len, 1.9, tilt)) return BREAD.crustDark
  }
  const up = (LOAF_MID - yc) / (LOAF_UP * s)
  if (yc > bottom - 1.5) return BREAD.crustDark
  if (yc > LOAF_MID + 2) return a > 0.1 ? BREAD.crustShade : BREAD.crust
  if (yc < top + 1.2 && up > 0.3) return BREAD.crustTop
  if (up > 0.55 && a < 0.4) return a < -0.2 ? BREAD.crustTop : BREAD.crustLight
  if (a > 0.72) return BREAD.crustShade
  return a < -0.5 ? BREAD.crustLight : BREAD.crust
}

const TUB = rgbPalette({
  enamel: '#f8f7f3',
  light: '#ffffff',
  shade: '#dde2e8',
  deep: '#b3bcc9',
  outline: '#6f7a8c',
  inside: '#dfe6ee',
  gold: '#e7b42e',
  goldLight: '#fbe08a',
  goldDark: '#a3741a',
  foam: '#ffffff',
  foamRim: '#cfe3f0',
  foamGlint: '#f7d9f0',
  duck: '#ffd23f',
  duckShade: '#e3a51c',
  beak: '#f08a24',
  eye: '#3a2a1a',
})

const TUB_Y = 77
const TUB_RX = 28
const TUB_RY = 3.6
const TUB_IN_RX = 26
const TUB_IN_RY = 2.4
const TUB_DEPTH = 13

const tubPlan = (x: number, y: number, rx: number, ry: number) =>
  Math.abs((x + 0.5 - 68) / rx) ** 4 + Math.abs((y + 0.5 - TUB_Y) / ry) ** 2

const tubFront: Paint = (x, y) => {
  const fx = x + 0.5 - 68
  const yc = y + 0.5
  const inRim = tubPlan(x, y, TUB_RX, TUB_RY) <= 1
  const bodyRx = TUB_RX - 1 - Math.max(0, yc - TUB_Y) * 0.18
  const inBody =
    yc > TUB_Y &&
    Math.abs(fx / bodyRx) ** 4 + ((yc - TUB_Y) / TUB_DEPTH) ** 2 <= 1
  if (!inRim && !inBody) return null
  if (yc <= TUB_Y || tubPlan(x, y, TUB_IN_RX, TUB_IN_RY) <= 1) return null
  const a = fx / TUB_RX
  if (inRim) return a < -0.5 ? TUB.light : a > 0.75 ? TUB.shade : TUB.enamel
  if (yc > TUB_Y + TUB_DEPTH - 2.5 || a > 0.82) return TUB.deep
  if (a > 0.5) return TUB.shade
  if (a < -0.66 && a > -0.84) return TUB.light

  const lip = TUB_Y + TUB_RY * Math.sqrt(Math.max(0, 1 - a ** 4))
  if (yc - lip > 1 && yc - lip < 2 && Math.abs(a) < 0.86) return TUB.gold
  return TUB.enamel
}

function clawFoot(buf: PixelBuffer, x: number, flip: boolean): void {
  const s = flip ? -1 : 1
  paintBox(
    buf,
    x - 3,
    86,
    x + 3,
    94,
    (px, py) => {
      const dx = (px - x) * s
      if (py <= 88)
        return Math.abs(dx) <= 1 ? (dx < 0 ? TUB.goldLight : TUB.gold) : null
      if (py <= 91)
        return Math.abs(dx + (py - 88) * 0.5) <= 1.5
          ? dx < -0.5
            ? TUB.goldLight
            : TUB.gold
          : null
      if (py === 92) return dx >= -3 && dx <= 0 ? TUB.gold : null
      if (py === 93)
        return dx === -3 || dx === -1 || dx === 1 ? TUB.goldDark : null
      return null
    },
    (px, py) => (py >= 89 ? TUB.goldDark : null)
  )
}

const FROTH_BACK: readonly (readonly [number, number, number])[] = [
  [44, 75, 2.2],
  [48, 73, 3],
  [53, 71.5, 3.2],
  [58, 72, 2.6],
  [79, 72, 2.6],
  [84, 71, 3.2],
  [89, 73, 3],
  [93, 75.5, 2.2],
  [51, 75, 2.5],
  [87, 75.5, 2.5],
]
const FROTH_FRONT: readonly (readonly [number, number, number])[] = [
  [45, 77.5, 2],
  [49, 77, 2.5],
  [54, 78, 2.2],
  [58.5, 79, 1.8],
  [77.5, 79, 1.8],
  [82, 78, 2.2],
  [86.5, 77, 2.5],
  [91, 77.5, 2],
  [62.5, 80, 1.4],
  [73, 80, 1.4],
  [52, 81.5, 1.2],
  [86, 81, 1.2],
]

function froth(buf: PixelBuffer, cx: number, cy: number, r: number): void {
  bubble(buf, cx, cy, r, TUB.foam, TUB.foamRim, TUB.foam)
}

const IRIDESCENT: readonly (readonly [number, number])[] = [
  [48, 76],
  [86, 76],
  [53, 77],
]

const BUBBLE_RING = ['.oo.', 'og.o', 'o..o', '.oo.']
const BUBBLE_RING_SMALL = ['.o.', 'o.o', '.o.']

function ring(
  buf: PixelBuffer,
  x: number,
  y: number,
  rows: readonly string[]
): void {
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      if (row[i] === 'o') plot(buf, x + i, y + j, TUB.foamRim)
      else if (row[i] === 'g') plot(buf, x + i, y + j, TUB.light)
    }
  })
}

function drawSoapBubbles(buf: PixelBuffer): void {
  ring(buf, 47, 62, BUBBLE_RING)
  ring(buf, 92, 60, BUBBLE_RING_SMALL)
  ring(buf, 41, 57, BUBBLE_RING_SMALL)
}

function rubberDuck(buf: PixelBuffer, x: number, y: number): void {
  fillEllipse(buf, x, y + 2, 3, 1.8, TUB.duck)
  fillRect(buf, x - 3, y + 3, x + 3, y + 4, TUB.duckShade)
  fillEllipse(buf, x - 1.5, y - 0.5, 1.7, 1.7, TUB.duck)
  plot(buf, x - 4, y - 1, TUB.beak)
  plot(buf, x - 4, y, TUB.beak)
  plot(buf, x - 2, y - 1, TUB.eye)
  plot(buf, x + 2, y + 1, TUB.duckShade)
}

const WHITE = rgb('#ffffff')

const LEAF = rgbPalette({
  red: '#b3412b',
  rust: '#c9602a',
  orange: '#e08a2e',
  amber: '#eeb03c',
  gold: '#f4d060',
  brown: '#8d5226',
  deep: '#5c3118',
  dusk: '#7a3d1c',
  olive: '#a39a3c',
  outline: '#42220f',
})

const LEAF_TONES: readonly Rgb[] = [
  LEAF.red,
  LEAF.rust,
  LEAF.orange,
  LEAF.amber,
  LEAF.gold,
  LEAF.brown,
  LEAF.orange,
  LEAF.amber,
  LEAF.gold,
  LEAF.rust,
  LEAF.olive,
  LEAF.red,
]

interface PileLeaf {
  x: number
  y: number
  rx: number
  ry: number
  deg: number
  tone: Rgb
}

const pileLump = (x: number) =>
  Math.sin(x * 0.55) * 0.7 + Math.sin(x * 0.21 + 1.3) * 1.1

export function leafPileTop(x: number): number {
  const u = (x + 0.5 - 68) / 33
  if (Math.abs(u) >= 1) return 91
  return 91 - 18 * (1 - u * u) ** 0.6 + pileLump(x)
}

const leafFrontTop = (x: number) => {
  const u = (x + 0.5 - 68) / 30
  if (Math.abs(u) >= 1) return 95
  return 93.5 - 12.5 * (1 - u * u) ** 0.6 - pileLump(x + 9) * 0.5
}

const leafFrontBottom = (x: number) => {
  const u = (x + 0.5 - 68) / 30
  return 92 + 2.4 * Math.sqrt(Math.max(0, 1 - u * u))
}

function scatterLeaves(
  seed: number,
  count: number,
  x0: number,
  x1: number,
  top: (x: number) => number,
  bottom: (x: number) => number
): PileLeaf[] {
  const r = createRng(seed)
  const out: PileLeaf[] = []
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const x = x0 + r() * (x1 - x0)
    const v = r()
    const rx = 2.5 + r() * 1.4
    const ry = 1.3 + r() * 0.7
    const deg = r() * 140 - 70
    const tone = LEAF_TONES[Math.floor(r() * LEAF_TONES.length)]
    const lo = top(x) + 0.8
    const hi = bottom(x) + 0.4
    if (hi <= lo) continue
    out.push({ x, y: lo + v * (hi - lo), rx, ry, deg, tone })
  }
  return out.sort((a, b) => a.y - b.y)
}

function paintLeaf(buf: PixelBuffer, l: PileLeaf): void {
  const t = (l.deg * Math.PI) / 180
  const ax = Math.cos(t)
  const ay = Math.sin(t)
  for (let y = Math.floor(l.y - 4); y <= l.y + 4; y++) {
    for (let x = Math.floor(l.x - 5); x <= l.x + 5; x++) {
      if (!inTilted(x, y, l.x, l.y, l.rx, l.ry, l.deg)) continue
      const across = -(x + 0.5 - l.x) * ay + (y + 0.5 - l.y) * ax
      plot(buf, x, y, across > 0.35 ? dim(l.tone, 0.74) : l.tone)
    }
  }
  const rib = mix(l.tone, WHITE, 0.3)
  for (let k = -l.rx * 0.6; k <= l.rx * 0.6; k += 0.8)
    plot(buf, l.x + ax * k - 0.5, l.y + ay * k - 0.5, rib)
}

function leafHeap(
  seed: number,
  count: number,
  x0: number,
  x1: number,
  top: (x: number) => number,
  bottom: (x: number) => number,
  shade = 1
): PixelBuffer {
  const heap = createBuffer(SCENE_W, SCENE_H)
  for (let x = x0; x <= x1; x++) {
    for (let y = Math.ceil(top(x)); y < bottom(x); y++)
      plot(heap, x, y, (x >> 2) % 2 ? LEAF.deep : LEAF.dusk)
  }
  for (const l of scatterLeaves(seed, count, x0, x1, top, bottom))
    paintLeaf(heap, shade < 1 ? { ...l, tone: dim(l.tone, shade) } : l)
  return heap
}

function stampHeap(buf: PixelBuffer, heap: PixelBuffer): void {
  paintBox(
    buf,
    30,
    64,
    106,
    98,
    (x, y) => pixelAt(heap, x, y),
    () => LEAF.outline
  )
}

function looseLeaf(
  buf: PixelBuffer,
  x: number,
  y: number,
  deg: number,
  tone: Rgb
): void {
  paintBox(
    buf,
    x - 4,
    y - 3,
    x + 4,
    y + 3,
    (px, py) =>
      inTilted(px, py, x + 0.5, y + 0.5, 2.6, 1.3, deg)
        ? py > y
          ? dim(tone, 0.76)
          : tone
        : null,
    (_px, py) => (py >= y ? LEAF.outline : null)
  )
}

const LOOSE_BACK: readonly (readonly [number, number, number, Rgb])[] = [
  [30, 86, 20, LEAF.amber],
  [106, 85, -30, LEAF.rust],
  [36, 81, -50, LEAF.red],
]

const LOOSE_FRONT: readonly (readonly [number, number, number, Rgb])[] = [
  [33, 94, -15, LEAF.orange],
  [104, 94, 25, LEAF.gold],
  [45, 95, 20, LEAF.red],
  [92, 95, -25, LEAF.amber],
]

const POOL = rgbPalette({
  coral: '#ee6a52',
  coralLight: '#ff9d84',
  coralShade: '#c2452f',
  sun: '#ffd23f',
  sunLight: '#ffeb96',
  sunShade: '#dba318',
  sky: '#3aa7d8',
  skyLight: '#8bd6f1',
  skyShade: '#2179ae',
  liner: '#c4e7f3',
  linerShade: '#98c9de',
  water: '#58c0e4',
  waterSky: '#74cdea',
  waterLight: '#a9e5f6',
  waterDeep: '#3a9fcc',
  outline: '#274a66',
})

const POOL_Y = 80
const POOL_RX = 31
const POOL_RY = 5.6
const POOL_IN_RX = 27
const POOL_IN_RY = 3.9
const POOL_DEPTH = 10
const POOL_WATER_Y = 81

const poolInside = (x: number, y: number) =>
  ell(x, y, 68, POOL_Y, POOL_IN_RX, POOL_IN_RY) <= 1

const poolWater = (x: number, y: number) =>
  poolInside(x, y) && ell(x, y, 68, POOL_WATER_Y, POOL_IN_RX, POOL_IN_RY) <= 1

const poolAt: Paint = (x, y) => {
  const yc = y + 0.5
  const a = (x + 0.5 - 68) / POOL_RX
  if (Math.abs(a) >= 1) return null
  const s = Math.sqrt(1 - a * a)
  if (yc < POOL_Y - POOL_RY * s) return null
  const lip = POOL_Y + POOL_RY * s
  const tone = (c: Rgb, light: Rgb, shade: Rgb) =>
    a > 0.7 ? shade : a < -0.6 && a > -0.8 ? light : c
  if (yc <= lip) {
    if (!poolInside(x, y)) {
      if (yc < POOL_Y - 0.5) return a > 0.6 ? POOL.coral : POOL.coralLight
      return tone(POOL.coral, POOL.coralLight, POOL.coralShade)
    }
    if (!poolWater(x, y)) return a > 0.45 ? POOL.linerShade : POOL.liner
    const depth = ell(x, y, 68, POOL_WATER_Y, POOL_IN_RX, POOL_IN_RY)
    if (depth > 0.78 && yc > POOL_WATER_Y) return POOL.waterDeep
    if (yc < POOL_WATER_Y - 2 && depth < 0.9) return POOL.waterSky
    return POOL.water
  }
  const d = yc - lip
  if (d > POOL_DEPTH) return null
  const side = Math.abs(a)
  if (d > POOL_DEPTH - 1 && side > 0.94) return null
  if (d < 3) {
    if (d >= 2) return side > 0.965 ? null : POOL.coralShade
    return tone(POOL.coral, POOL.coralLight, POOL.coralShade)
  }
  if (d < 6.5) {
    if (d < 4) return tone(POOL.sunLight, WHITE, POOL.sun)
    if (d >= 5.5) return side > 0.965 ? null : POOL.sunShade
    return tone(POOL.sun, POOL.sunLight, POOL.sunShade)
  }
  if (d < 7.5) return tone(POOL.skyLight, WHITE, POOL.sky)
  if (d >= 9) return POOL.skyShade
  if (d < 8.5 && ((x % 6) + 6) % 6 === 2 && side < 0.9) return WHITE
  return tone(POOL.sky, POOL.skyLight, POOL.skyShade)
}

const poolFrontAt: Paint = (x, y) => {
  const yc = y + 0.5
  if (poolInside(x, y))
    return poolWater(x, y) && yc > POOL_WATER_Y ? poolAt(x, y) : null
  return yc > POOL_Y ? poolAt(x, y) : null
}

const POOL_GLINTS: readonly (readonly [number, number, number])[] = [
  [50, 79, 3],
  [82, 78, 3],
  [88, 80, 2],
  [59, 77, 2],
]

const SPRING = rgbPalette({
  water: '#86d2c8',
  waterLight: '#c6f0e6',
  waterDeep: '#5bb0aa',
  waterEdge: '#479693',
  outline: '#3f3b37',
  moss: '#6f9444',
  mossLight: '#93b85c',
})

const SPRING_Y = 80.5
const SPRING_RX = 27
const SPRING_RY = 5.4

const ROCK_TONES = ['#9a948b', '#8b8479', '#aaa397', '#878c90', '#b3a694'].map(
  rgb
)

interface Rock {
  x: number
  y: number
  rx: number
  ry: number
  tone: number
  front: boolean
  moss?: boolean
}

const ROCKS: readonly Rock[] = [
  { x: 44, y: 76.8, rx: 4.6, ry: 3, tone: 1, front: false },
  { x: 51.5, y: 74.6, rx: 5, ry: 3.3, tone: 0, front: false, moss: true },
  { x: 60, y: 73.5, rx: 4.6, ry: 2.9, tone: 2, front: false },
  { x: 68.5, y: 73, rx: 5, ry: 3, tone: 3, front: false },
  { x: 77, y: 73.5, rx: 4.6, ry: 2.9, tone: 0, front: false },
  { x: 85, y: 74.6, rx: 5, ry: 3.3, tone: 4, front: false },
  { x: 92.5, y: 76.8, rx: 4.6, ry: 3, tone: 1, front: false, moss: true },
  { x: 39.5, y: 82, rx: 4.6, ry: 3.6, tone: 2, front: true },
  { x: 97, y: 82, rx: 4.6, ry: 3.6, tone: 3, front: true },
  { x: 44.5, y: 86.5, rx: 5.6, ry: 3.9, tone: 0, front: true },
  { x: 92, y: 86.5, rx: 5.6, ry: 3.9, tone: 2, front: true },
  { x: 53.5, y: 89, rx: 6, ry: 4.1, tone: 4, front: true, moss: true },
  { x: 83, y: 89, rx: 6, ry: 4.1, tone: 1, front: true },
  { x: 63, y: 90.5, rx: 5.6, ry: 3.9, tone: 3, front: true },
  { x: 73.5, y: 90.5, rx: 5.6, ry: 3.9, tone: 0, front: true },
]

function drawRock(buf: PixelBuffer, r: Rock): void {
  const tone = ROCK_TONES[r.tone]
  paintBox(
    buf,
    Math.floor(r.x - r.rx),
    Math.floor(r.y - r.ry),
    Math.ceil(r.x + r.rx),
    Math.ceil(r.y + r.ry),
    (x, y) => {
      const dx = (x + 0.5 - r.x) / r.rx
      const dy = (y + 0.5 - r.y) / r.ry
      const e = Math.abs(dx) ** 2.5 + Math.abs(dy) ** 2.5
      if (e > 1) return null
      if (r.moss && dy < -0.4) return dx < 0 ? SPRING.mossLight : SPRING.moss
      if (dx < -0.1 && dy < -0.2 && e < 0.7) return mix(tone, WHITE, 0.3)
      if (dy > 0.4 || dx > 0.62) return dim(tone, 0.78)
      return tone
    },
    () => SPRING.outline
  )
}

const springWaterAt: Paint = (x, y) => {
  const e = ell(x, y, 68, SPRING_Y, SPRING_RX, SPRING_RY)
  if (e > 1) return null
  if (e > 0.84) return SPRING.waterEdge
  if (y + 0.5 > SPRING_Y + 1.5 && e > 0.5) return SPRING.waterDeep
  return SPRING.water
}

const SPRING_GLINTS: readonly (readonly [number, number, number])[] = [
  [50, 80, 3],
  [84, 79, 3],
  [58, 78, 2],
  [78, 81, 2],
]

export type WaterBed = 'pool' | 'hotspring'

const waterMasks = new Map<WaterBed, Uint8Array>()

function waterMask(bed: WaterBed): Uint8Array {
  let mask = waterMasks.get(bed)
  if (!mask) {
    mask = new Uint8Array(SCENE_W * SCENE_H)
    const rocks = createBuffer(SCENE_W, SCENE_H)
    if (bed === 'hotspring') for (const r of ROCKS) drawRock(rocks, r)
    for (let y = 70; y < 90; y++) {
      for (let x = 36; x < 100; x++) {
        const wet =
          bed === 'pool'
            ? poolWater(x, y)
            : springWaterAt(x, y) !== null && !isOpaque(rocks, x, y)
        if (wet) mask[y * SCENE_W + x] = 1
      }
    }
    waterMasks.set(bed, mask)
  }
  return mask
}

export function isBedWater(bed: WaterBed, x: number, y: number): boolean {
  return (
    x >= 0 &&
    y >= 0 &&
    x < SCENE_W &&
    y < SCENE_H &&
    waterMask(bed)[y * SCENE_W + x] === 1
  )
}

const flatDetails = new Map<BedId, Uint8Array>()

export function isBedSolid(bed: BedId, col: number, row: number): boolean {
  if (bed === 'rug') return false
  if (bed === 'pool' || bed === 'hotspring') return !isBedWater(bed, col, row)
  if (bed !== 'bathtub' && bed !== 'leafpile') return true
  let flat = flatDetails.get(bed)
  if (!flat) {
    const layer = createBuffer(SCENE_W, SCENE_H)
    if (bed === 'bathtub') drawSoapBubbles(layer)
    else {
      for (const leaf of [...LOOSE_BACK, ...LOOSE_FRONT])
        looseLeaf(layer, ...leaf)
    }
    flat = new Uint8Array(SCENE_W * SCENE_H)
    for (let index = 0; index < flat.length; index++)
      flat[index] = layer.data[index * 4 + 3]
    flatDetails.set(bed, flat)
  }
  return flat[row * SCENE_W + col] === 0
}

const GARDEN = rgbPalette({
  wood: '#b78352',
  woodLight: '#d3a16b',
  woodShade: '#8c5c37',
  woodDark: '#6b4428',
  outline: '#4a2e1c',
  soil: '#5b3b27',
  soilLight: '#70492f',
  soilDark: '#452c1c',
  stem: '#4c8a3a',
  leaf: '#6aa84a',
  leafLight: '#93c765',
  leafDark: '#356b2b',
  white: '#fbf8ee',
  whiteShade: '#d9d6c8',
  yolk: '#f4c430',
  pink: '#f08db0',
  pinkLight: '#ffc2d6',
  pinkDark: '#cf5f8a',
  red: '#d8453c',
  redLight: '#f07a68',
  redDark: '#a12f2a',
  eye: '#2f2420',
  purple: '#8c6bd0',
  purpleLight: '#b9a2ec',
  purpleDark: '#6248a3',
  blue: '#5b9be0',
  blueLight: '#a9cdf5',
  sun: '#f6c531',
  sunDark: '#c98f12',
  sunEye: '#6b3f1c',
})

export const GARDEN_BUDS: readonly (readonly [number, number, boolean])[] = [
  [48, 71, false],
  [93, 73, false],
  [62, 82, true],
  [79, 82, true],
]

function stem(buf: PixelBuffer, x: number, y0: number, y1: number): void {
  for (let y = y0; y <= y1; y++) plot(buf, x, y, GARDEN.stem)
}

function blade(buf: PixelBuffer, x: number, y: number, side: -1 | 1): void {
  plot(buf, x + side, y, GARDEN.leaf)
  plot(buf, x + side * 2, y - 1, GARDEN.leafLight)
}

function daisy(buf: PixelBuffer, x: number, y: number): void {
  plot(buf, x, y - 1, GARDEN.white)
  plot(buf, x - 1, y, GARDEN.white)
  plot(buf, x + 1, y, GARDEN.whiteShade)
  plot(buf, x, y + 1, GARDEN.whiteShade)
  plot(buf, x, y, GARDEN.yolk)
}

function tulip(
  buf: PixelBuffer,
  x: number,
  y: number,
  c: Rgb,
  light: Rgb,
  dark: Rgb
): void {
  plot(buf, x - 1, y - 2, light)
  plot(buf, x + 1, y - 2, c)
  fillRect(buf, x - 1, y - 1, x + 2, y + 1, c)
  plot(buf, x - 1, y - 1, light)
  plot(buf, x, y - 2, dark)
  plot(buf, x + 1, y, dark)
  plot(buf, x, y + 1, dark)
}

function poppy(buf: PixelBuffer, x: number, y: number): void {
  fillRect(buf, x - 1, y - 1, x + 2, y + 2, GARDEN.red)
  plot(buf, x - 1, y - 1, GARDEN.redLight)
  plot(buf, x, y - 1, GARDEN.redLight)
  plot(buf, x + 1, y + 1, GARDEN.redDark)
  plot(buf, x, y, GARDEN.eye)
}

function spike(buf: PixelBuffer, x: number, y: number, h: number): void {
  for (let i = 0; i < h; i++) {
    plot(buf, x, y + i, i % 2 ? GARDEN.purple : GARDEN.purpleLight)
    plot(buf, x + 1, y + i, i % 2 ? GARDEN.purpleDark : GARDEN.purple)
  }
  plot(buf, x, y - 1, GARDEN.purpleLight)
}

function sunflower(buf: PixelBuffer, x: number, y: number): void {
  fillRect(buf, x - 1, y - 2, x + 2, y + 3, GARDEN.sun)
  fillRect(buf, x - 2, y - 1, x + 3, y + 2, GARDEN.sun)
  plot(buf, x + 2, y + 1, GARDEN.sunDark)
  plot(buf, x + 1, y + 2, GARDEN.sunDark)
  plot(buf, x, y + 2, GARDEN.sunDark)
  plot(buf, x + 2, y, GARDEN.sunDark)
  fillRect(buf, x - 1, y - 1, x + 2, y + 2, GARDEN.sunEye)
  plot(buf, x - 1, y - 1, GARDEN.sunDark)
  plot(buf, x, y, GARDEN.eye)
}

function bud(buf: PixelBuffer, x: number, y: number): void {
  plot(buf, x, y - 1, GARDEN.pinkLight)
  plot(buf, x, y, GARDEN.pink)
  plot(buf, x - 1, y, GARDEN.leaf)
  plot(buf, x + 1, y, GARDEN.leafDark)
}

function blossom(
  buf: PixelBuffer,
  x: number,
  y: number,
  c: Rgb,
  light: Rgb,
  heart: Rgb
): void {
  plot(buf, x, y - 1, light)
  plot(buf, x - 1, y, light)
  plot(buf, x + 1, y, c)
  plot(buf, x, y + 1, c)
  plot(buf, x, y, heart)
}

const gardenFoliage = (x: number) =>
  83 -
  Math.max(0, Math.sin(x * 0.8) * 1.6) -
  Math.max(0, Math.sin(x * 0.33 + 2) * 1.5)

const gardenBoxAt: Paint = (x, y) => {
  if (x < 39 || x > 98 || y < 76 || y > 94) return null
  const post = x <= 41 || x >= 96
  if (y >= 85) {
    if (post) return x === 39 || x === 96 ? GARDEN.woodLight : GARDEN.woodShade
    if (y === 85) return GARDEN.woodLight
    if (y === 90 || y === 94) return GARDEN.woodDark
    if ((x === 45 || x === 92) && (y === 87 || y === 92)) return GARDEN.woodDark
    if (y === 86 || y === 91) return GARDEN.wood
    const grain = (x * 5 + y * 11) % 17 === 0 || (x + y * 7) % 23 === 0
    if (grain) return GARDEN.woodShade
    return y > 90 ? mix(GARDEN.wood, GARDEN.woodShade, 0.35) : GARDEN.wood
  }
  if (post) return y === 76 ? GARDEN.woodLight : GARDEN.wood
  if (y <= 78) return y === 76 ? GARDEN.woodLight : GARDEN.woodShade
  const fleck = (x * 7 + y * 13) % 11
  return fleck === 0
    ? GARDEN.soilLight
    : fleck === 5
      ? GARDEN.soilDark
      : GARDEN.soil
}

const gardenFrontAt: Paint = (x, y) => (y >= 85 ? gardenBoxAt(x, y) : null)

type Seat = (col: number, row: number) => boolean

export const BED_SEATS: Readonly<Partial<Record<BedId, Seat>>> = {
  cushion: (col, row) => col >= 43 && col < 94 && row < 92,
  basket: (col, row) => ell(col, row, 68, 84, 25, 6) <= 1,
  hay: () => true,
  leafpile: (col, row) => row < leafFrontTop(col),
  flowerbed: (col, row) => col > 41 && col < 96 && row >= 79 && row < 85,
  teacup: (col, row) =>
    ell(col, row, 68, CUP_Y, CUP_IN_RX, CUP_IN_RY) <= 1 ||
    ell(col, row, 68, 90, 31.5, 3.9) <= 1,
  clam: (col, row) => ell(col, row, 68, 81, 25, 3.3) <= 1,
  rowboat: (col, row) => {
    const position = boatU(col)
    const edge = boatGun(position)
    return row + 0.5 >= edge - boatOpen(position) + 3 && row + 0.5 < edge
  },
  donut: (col, row) => ell(col, row, HOLE_X, HOLE_Y, HOLE_RX, HOLE_RY) <= 1,
  pouf: (col, row) => ell(col, row, 68, POUF_TOP, POUF_RX, 5) <= 1,
  nest: (col, row) => ell(col, row, 68, 84, 25, 5.5) <= 1,
  cheese: (col, row) =>
    ell(col, row, 68, WHEEL_TOP, WHEEL_RX, WHEEL_RY) <= 1 &&
    !inWedge(wheelAngle(col + 0.5, row + 0.5)),
  hammock: (col, row) => hammockInside(col, row) !== null,
  bread: (_, row) => row < LOAF_MID,
  bathtub: (col, row) => tubPlan(col, row, TUB_IN_RX, TUB_IN_RY) <= 1,
}

const BACK: Readonly<
  Record<BedId, (buf: PixelBuffer, shadows: PixelBuffer | null) => void>
> = {
  rug(buf) {
    fillEllipse(buf, 68, 85, 37, 8.5, C.rugEdge)
    fillEllipse(buf, 68, 85, 35, 7.5, C.rugRed)
    fillEllipse(buf, 68, 85, 29, 5.6, C.rugOrange)
    fillEllipse(buf, 68, 85, 22, 4, C.rugRed)
  },
  cushion(buf) {
    fillRect(buf, 42, 79, 95, 93, C.cushionShadow)
    fillRect(buf, 43, 78, 94, 92, C.cushion)
    fillRect(buf, 43, 78, 94, 80, C.cushionLight)
    for (const x of [50, 68, 86]) {
      plot(buf, x, 85, C.cushionShadow)
      plot(buf, x + 1, 85, C.cushionShadow)
    }
    fillRect(buf, 42, 92, 95, 94, C.cushionBase)
  },
  basket(buf) {
    fillEllipse(buf, 68, 84, 27, 7, C.basketRim)
    fillEllipse(buf, 68, 84, 25, 6, C.basketInside)
    fillEllipse(buf, 68, 85, 20, 4.5, C.basketCloth)
  },
  hay(buf) {
    fillEllipse(buf, 68, 86, 32, 6.5, C.hayDark)
    fillEllipse(buf, 68, 85, 28, 5, C.hay)
    const r = createRng(5)
    for (let i = 0; i < 70; i++) {
      const a = r() * Math.PI * 2
      const rr = r()
      const x = 68 + Math.cos(a) * rr * 30
      const y = 86 + Math.sin(a) * rr * 6
      plot(buf, x, y, C.strawDark)
      plot(buf, x + 1, y, C.strawLight)
    }
  },
  leafpile(buf, shadows) {
    floorShadow(shadows, 68, 92, 35, 3.4)
    for (const [x, y, deg, tone] of LOOSE_BACK) looseLeaf(buf, x, y, deg, tone)
    stampHeap(
      buf,
      leafHeap(17, 170, 36, 100, leafPileTop, () => 91.5, 0.9)
    )
  },
  pool(buf, shadows) {
    floorShadow(shadows, 68, 94.5, 31, 2.6)
    paintBox(buf, 36, 73, 100, 97, poolAt, () => POOL.outline)
    for (const [x, y, n] of POOL_GLINTS)
      fillRect(buf, x, y, x + n, y + 1, POOL.waterLight)
  },
  hotspring(buf, shadows) {
    floorShadow(shadows, 68, 91.5, 33, 4.6)
    paintBox(buf, 40, 73, 96, 87, springWaterAt)
    for (const [x, y, n] of SPRING_GLINTS)
      fillRect(buf, x, y, x + n, y + 1, SPRING.waterLight)
    for (const r of ROCKS) if (!r.front) drawRock(buf, r)
  },
  flowerbed(buf, shadows) {
    floorShadow(shadows, 68, 95, 32, 2)
    paintBox(buf, 38, 75, 99, 95, gardenBoxAt, () => GARDEN.outline)
    stem(buf, 43, 66, 80)
    blade(buf, 43, 71, 1)
    blade(buf, 43, 75, -1)
    blade(buf, 43, 78, 1)
    sunflower(buf, 43, 63)
    stem(buf, 48, 72, 80)
    blade(buf, 48, 77, 1)
    bud(buf, 48, 71)
    stem(buf, 53, 71, 80)
    blade(buf, 53, 75, -1)
    blade(buf, 53, 78, 1)
    tulip(buf, 53, 69, GARDEN.red, GARDEN.redLight, GARDEN.redDark)
    stem(buf, 60, 76, 80)
    poppy(buf, 60, 74)
    stem(buf, 77, 77, 80)
    daisy(buf, 77, 75)
    stem(buf, 86, 73, 80)
    blade(buf, 86, 77, -1)
    daisy(buf, 86, 71)
    stem(buf, 90, 69, 80)
    blade(buf, 90, 74, 1)
    blade(buf, 90, 78, -1)
    tulip(buf, 90, 67, GARDEN.pink, GARDEN.pinkLight, GARDEN.pinkDark)
    stem(buf, 93, 74, 80)
    bud(buf, 93, 73)
    stem(buf, 96, 69, 80)
    blade(buf, 96, 76, -1)
    spike(buf, 96, 64, 5)
  },
  teacup(buf, shadows) {
    floorShadow(shadows, 68, 94.5, 31, 2.6)

    fillEllipse(buf, 68, 91, 33, 5.2, TEA.deep)
    paintBox(
      buf,
      34,
      84,
      102,
      96,
      (x, y) => {
        if (ell(x, y, 68, 90, 33, 5) > 1) return null
        if (ell(x, y, 68, 90, 31.5, 3.9) > 1)
          return x < 60 ? TEA.goldLight : TEA.gold
        if (ell(x, y, 68, 90, 19, 2.4) <= 1) return TEA.shade
        return TEA.china
      },
      (x, y) => (y >= 90 ? TEA.line : null)
    )

    paintBox(
      buf,
      38,
      76,
      50,
      88,
      (x, y) => {
        if (ell(x, y, 45.5, 81.5, 5.2, 5) > 1) return null
        if (ell(x, y, 45.5, 81.5, 2.8, 2.6) <= 1) return null
        if (x > 47) return null
        return y > 83 ? TEA.shade : x < 42 ? TEA.china : TEA.light
      },
      () => TEA.line
    )

    paintBox(buf, 44, 70, 92, 80, (x, y) => {
      if (ell(x, y, 68, CUP_Y, CUP_RX, CUP_RY) > 1) return null
      const yc = y + 0.5
      if (ell(x, y, 68, CUP_Y, CUP_IN_RX, CUP_IN_RY) <= 1)
        return yc < CUP_Y - 1 ? TEA.inside : TEA.insideDeep
      if (yc > CUP_Y) return null
      return yc < CUP_Y - 3 ? TEA.goldLight : TEA.gold
    })
  },
  clam(buf, shadows) {
    floorShadow(shadows, 68, 92, 29, 3)
    paintBox(buf, 36, 50, 100, 80, clamUpper, () => CLAM.outline)
    paintBox(buf, 40, 76, 96, 86, clamInside)
    paintBox(buf, 39, 81, 97, 94, clamLower, (x, y) =>
      y >= 82 ? CLAM.outline : null
    )
    bubble(buf, 89, 80.5, 2.4, CLAM.pearl, CLAM.pearlRim, CLAM.pearlGlint)
  },
  rowboat(buf, shadows) {
    floorShadow(shadows, 67, 92.5, 30, 2.8, 0.75)
    paintBox(buf, 36, 68, 100, 82, boatInside, (x, y) =>
      y < 78 ? BOAT.outline : null
    )

    const deg = (Math.atan2(12, 42) * 180) / Math.PI
    paintBox(
      buf,
      30,
      56,
      90,
      78,
      (x, y) => {
        if (inTilted(x, y, 39.5, 61, 6.5, 2.4, deg))
          return x < 37 ? BOAT.oarTip : y < 61 ? BOAT.oar : BOAT.oarShade
        if (nearSegment(x, y, 46, 63, 88, 75, 0.85))
          return nearSegment(x, y, 46, 62.5, 88, 74.5, 0.5)
            ? BOAT.oar
            : BOAT.oarShade
        return null
      },
      () => BOAT.outline
    )
    fillRect(buf, 39, 73, 43, 75, BOAT.gunwale)
    fillRect(buf, 40, 70, 42, 73, BOAT.lantern)
    fillRect(buf, 39, 69, 43, 70, BOAT.outline)
    fillRect(buf, 40, 68, 42, 69, BOAT.gunwale)
  },
  donut(buf, shadows) {
    floorShadow(shadows, 68, 92.5, 27, 2.6)
    paintBox(buf, 40, 69, 96, 94, donutAt, () => DONUT.outline)
  },
  pouf(buf, shadows) {
    floorShadow(shadows, 68, 94, 27, 2.6)
    paintBox(buf, 40, 73, 96, 96, poufAt, () => POUF.piping)
  },
  nest(buf, shadows) {
    floorShadow(shadows, 68, 89, 31, 4.5)

    fillEllipse(buf, 68, 84, 25, 5.5, NEST.moss)
    const r = createRng(23)
    for (let i = 0; i < 60; i++) {
      const a = r() * Math.PI * 2
      const rr = Math.sqrt(r())
      const x = 68 + Math.cos(a) * rr * 23
      const y = 84 + Math.sin(a) * rr * 4.6
      plot(buf, x, y, r() < 0.5 ? NEST.mossLight : NEST.mossDark)
    }
    feather(buf, 47, 81, 39, 70, NEST.white, NEST.whiteShade, NEST.quill)
    feather(
      buf,
      88,
      80,
      95,
      71,
      NEST.brown,
      mix(NEST.brown, NEST.brownDark, 0.4),
      NEST.brownDark,
      NEST.brownDark
    )
    for (const p of PEBBLES) if (!p.front) drawPebble(buf, p)
  },
  cheese(buf, shadows) {
    floorShadow(shadows, 68, 93, 28, 2.8)
    paintBox(buf, 40, 72, 96, 98, cheeseAt, () => CHEESE.outline)
  },
  hammock(buf, shadows) {
    floorShadow(shadows, 68, 92, 22, 2.4, 0.84)
    hammockStand(buf, 33, -1)
    hammockStand(buf, 101, 1)

    for (const [px, ex] of [
      [34, HM_X0],
      [102, HM_X1],
    ] as const) {
      for (const ey of [72, 74.5, 77]) line(buf, px, 65, ex, ey, HAMMOCK.rope)
    }
    paintBox(buf, HM_X0, 70, HM_X1, 82, hammockInside)
  },
  bread(buf, shadows) {
    floorShadow(shadows, 68, 91.5, 29, 2.8)
    paintBox(buf, 38, 72, 98, 94, loafAt, (x, y) =>
      y > 76 ? BREAD.crustDark : mix(BREAD.crustDark, BREAD.crust, 0.3)
    )
    const r = createRng(31)
    for (let i = 0; i < 14; i++) {
      const x = 42 + r() * 52
      const y = 76 + r() * 4 + Math.abs(x - 68) * 0.12
      if (loafAt(Math.floor(x), Math.floor(y)) !== null)
        plot(buf, x, y, BREAD.flour)
    }
  },
  bathtub(buf, shadows) {
    floorShadow(shadows, 68, 93.5, 27, 2.4)

    clawFoot(buf, 55, false)
    clawFoot(buf, 81, true)

    paintBox(
      buf,
      38,
      64,
      50,
      77,
      (x, y) => {
        if (nearSegment(x, y, 43, 76, 43, 68, 0.9))
          return x < 43 ? TUB.goldLight : TUB.gold
        if (nearSegment(x, y, 43.5, 66.5, 47, 66.5, 0.9))
          return y < 66 ? TUB.goldLight : TUB.gold
        if (nearSegment(x, y, 47.5, 67, 47.5, 69, 0.6)) return TUB.goldDark
        if (y === 73 && x >= 39 && x <= 47 && x !== 43)
          return (x & 1) === 0 ? TUB.gold : TUB.goldLight
        return null
      },
      (x, y) => (y < 77 ? TUB.goldDark : null)
    )

    paintBox(
      buf,
      38,
      72,
      98,
      80,
      (x, y) => {
        if (tubPlan(x, y, TUB_RX, TUB_RY) > 1) return null
        const yc = y + 0.5
        if (tubPlan(x, y, TUB_IN_RX, TUB_IN_RY) <= 1) return TUB.inside
        if (yc > TUB_Y) return null
        return x < 60 ? TUB.light : TUB.enamel
      },
      (x, y) => (y < TUB_Y ? TUB.outline : null)
    )

    for (const [x, y, r] of FROTH_BACK) froth(buf, x, y, r)
    rubberDuck(buf, 90, 68.5)
    drawSoapBubbles(buf)
  },
}

const STRAWS: readonly (readonly [number, number])[] = [
  [46, 88],
  [52, 90],
  [60, 91],
  [76, 91],
  [84, 90],
  [90, 88],
]

const FRONT: Readonly<Partial<Record<BedId, (buf: PixelBuffer) => void>>> = {
  basket(buf) {
    for (let y = 84; y <= 92; y++) {
      for (let x = 40; x <= 96; x++) {
        const a = (x + 0.5 - 68) / 27
        const b = (y + 0.5 - 84) / 8
        if (a * a + b * b <= 1 && y >= 86) {
          const weave = (x + (y >> 1)) % 4 < 2 ? C.weaveA : C.weaveB
          plot(buf, x, y, y === 86 ? C.weaveTop : weave)
        }
      }
    }
  },
  hay(buf) {
    for (const [x, y] of STRAWS) {
      plot(buf, x, y, C.strawLight)
      plot(buf, x + 1, y - 1, C.hay)
      plot(buf, x + 2, y - 2, C.hayDark)
    }
  },
  leafpile(buf) {
    stampHeap(buf, leafHeap(29, 130, 39, 97, leafFrontTop, leafFrontBottom))
    for (const [x, y, deg, tone] of LOOSE_FRONT) looseLeaf(buf, x, y, deg, tone)
  },
  pool(buf) {
    paintBox(buf, 36, 79, 100, 97, poolFrontAt, (x, y) =>
      y + 0.5 > POOL_Y && poolAt(x, y) === null ? POOL.outline : null
    )
  },
  hotspring(buf) {
    paintBox(buf, 40, 81, 96, 87, (x, y) =>
      y + 0.5 > SPRING_Y + 1.2 ? springWaterAt(x, y) : null
    )
    for (const r of [...ROCKS].sort((a, b) => a.y - b.y))
      if (r.front) drawRock(buf, r)
  },
  flowerbed(buf) {
    paintBox(buf, 38, 84, 99, 95, gardenFrontAt, (_x, y) =>
      y >= 85 ? GARDEN.outline : null
    )
    for (let x = 42; x <= 95; x++) {
      const top = Math.round(gardenFoliage(x))
      const hang = x % 4 < 2 ? 86 : 85
      for (let y = top; y <= hang; y++)
        plot(
          buf,
          x,
          y,
          y === top
            ? GARDEN.leafLight
            : (x * 7 + y * 13) % 5 === 0
              ? GARDEN.leafDark
              : GARDEN.leaf
        )
    }
    blossom(buf, 45, 82, GARDEN.pink, GARDEN.pinkLight, GARDEN.yolk)
    daisy(buf, 51, 81)
    blossom(buf, 56, 83, GARDEN.blue, GARDEN.blueLight, GARDEN.white)
    bud(buf, 62, 82)
    blossom(buf, 67, 83, GARDEN.sun, GARDEN.white, GARDEN.sunDark)
    blossom(buf, 73, 82, GARDEN.purple, GARDEN.purpleLight, GARDEN.yolk)
    bud(buf, 79, 82)
    blossom(buf, 85, 83, GARDEN.pink, GARDEN.pinkLight, GARDEN.yolk)
    daisy(buf, 91, 81)
  },
  teacup(buf) {
    paintBox(buf, 44, 76, 92, 92, cupFront, (x, y) =>
      y > CUP_Y + 1 && ell(x, y, 68, CUP_Y, CUP_IN_RX, CUP_IN_RY) > 1
        ? TEA.line
        : null
    )
  },
  rowboat(buf) {
    paintBox(buf, 36, 72, 100, 93, boatHull, boatEdge)
  },
  donut(buf) {
    paintBox(
      buf,
      40,
      69,
      96,
      94,
      (x, y) => (y + 0.5 > donutCut(x) ? donutAt(x, y) : null),
      (x, y) => (y + 0.5 > donutCut(x) + 0.5 ? DONUT.outline : null)
    )
  },
  nest(buf) {
    for (const p of PEBBLES) if (p.front) drawPebble(buf, p)
  },
  hammock(buf) {
    paintBox(buf, HM_X0, 72, HM_X1, 88, hammockFront, hammockEdge)

    for (let x = HM_X0 + 3; x <= HM_X1 - 3; x += 2) {
      const yb = hmBelly(hmU(x)) + 1
      plot(buf, x, yb, HAMMOCK.cream)
      if (x % 4 === 1) plot(buf, x, yb + 1, HAMMOCK.ropeShade)
    }
  },
  bathtub(buf) {
    paintBox(buf, 39, 76, 97, 92, tubFront, (x, y) =>
      y + 0.5 > TUB_Y + 1 && tubPlan(x, y, TUB_IN_RX, TUB_IN_RY) > 1
        ? TUB.outline
        : null
    )
    clawFoot(buf, 47, false)
    clawFoot(buf, 89, true)
    for (const [x, y, r] of FROTH_FRONT) froth(buf, x, y, r)
    for (const [x, y] of IRIDESCENT) plot(buf, x, y, TUB.foamGlint)
  },
}

const hardGarden = new Set([
  GARDEN.wood,
  GARDEN.woodLight,
  GARDEN.woodShade,
  GARDEN.woodDark,
  GARDEN.outline,
  GARDEN.soil,
  GARDEN.soilLight,
  GARDEN.soilDark,
])

export const BED_EMISSION: Partial<Record<BedId, Emission>> = {
  pool: emissionFor(0.55, POOL.waterLight),
  hotspring: (color) =>
    color === SPRING.waterLight ? 0.75 : color === SPRING.water ? 0.1 : 0,
  flowerbed: (color) =>
    color === GARDEN.yolk
      ? 0.92
      : color === GARDEN.pinkLight ||
          color === GARDEN.blueLight ||
          color === GARDEN.sun
        ? 0.36
        : 0,
  clam: emissionFor(0.8, CLAM.pearlGlint, CLAM.pearl),
  rowboat: emissionFor(1, BOAT.lantern),
  hammock: emissionFor(0.94, HAMMOCK.lantern),
  bathtub: emissionFor(0.83, TUB.foamGlint),
}

export function bedCategory(
  bed: BedId,
  color: Rgb,
  col: number,
  row: number
): Category {
  switch (bed) {
    case 'teacup':
    case 'clam':
    case 'rowboat':
      return OPTIC.hard
    case 'basket':
      return color === C.basketCloth ? OPTIC.soft : OPTIC.hard
    case 'hammock':
      return color === HAMMOCK.lantern ||
        color === HAMMOCK.post ||
        color === HAMMOCK.postLight ||
        color === HAMMOCK.postDark
        ? OPTIC.hard
        : OPTIC.soft
    case 'flowerbed':
      return hardGarden.has(color) ? OPTIC.hard : OPTIC.soft
    case 'pool':
    case 'hotspring':
      if (isBedWater(bed, col, row)) return OPTIC.background
      return bed === 'pool' ? OPTIC.soft : OPTIC.hard
    case 'bathtub':
      if (!isBedSolid(bed, col, row)) return OPTIC.background
      return tubPlan(col, row, TUB_IN_RX, TUB_IN_RY) <= 1
        ? OPTIC.soft
        : OPTIC.hard
    default:
      return OPTIC.soft
  }
}

export function drawBedBack(
  buf: PixelBuffer,
  bed: BedId,
  shadows: PixelBuffer | null = buf
): void {
  BACK[bed](buf, shadows)
}

const frontLayers = new Map<BedId, PixelBuffer | null>()

export function bedFrontLayer(bed: BedId): PixelBuffer | null {
  let layer = frontLayers.get(bed)
  if (layer === undefined) {
    const draw = FRONT[bed]
    layer = draw ? createBuffer(SCENE_W, SCENE_H) : null
    if (draw && layer) draw(layer)
    frontLayers.set(bed, layer)
  }
  return layer
}
