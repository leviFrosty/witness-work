import {
  blit,
  createBuffer,
  createLru,
  flipH,
  rasterize,
  rgbPalette,
  type PixelBuffer,
  type Rgb,
  type Shape,
  type ShapeSpec,
} from '@/lib/pixelArt'
import { BIG_HAT_IDS, type BigHatId, type HatId } from '@/types/pet'

import {
  dome,
  HAT_BRIM_ROW,
  HAT_CX,
  HAT_H,
  HAT_LIFT,
  HAT_SHORT_H,
  HAT_W,
  rect,
} from './hatShapes'
import { LIT } from './hatLights'
import { BIG_HAT_BRIM_ROW, BIG_HAT_CX } from './hatCanvas'
import {
  bigHatFrame,
  bigHatRest,
  FULL_GROWTH,
  type HatMoment,
} from './hatsLive'
import { WHIMSY_HAT_SPECS } from './hatsWhimsy'
import { WORLD_HAT_SPECS } from './hatsWorld'
import { SPRITE_SIZE } from './layout'
import { greyed } from './sprite'
import type { GreyMode, PetSpeciesId } from './types'

export {
  HAT_BRIM_ROW,
  HAT_CX,
  HAT_H,
  HAT_LIFT,
  HAT_SHORT_H,
  HAT_W,
} from './hatShapes'

export const HAT_ANCHOR_Y: Readonly<Record<PetSpeciesId, number>> = {
  lion: 5,
  dog: 4,
  cat: 7,
  donkey: 7,
  lamb: 9,
}

export const HAT_EARS_THROUGH: Readonly<
  Partial<Record<PetSpeciesId, readonly [left: number, right: number]>>
> = {
  donkey: [12, 19],
}

const C = HAT_CX

const P = rgbPalette({
  bow: '#ef7b9b',
  bowShade: '#cf5a7c',
  bowLight: '#ffa6bf',
  bowKnot: '#d9577a',
  cap: '#3f7fd0',
  capShade: '#2c5fa3',
  capLight: '#6aa3e8',
  capBill: '#2f67b0',
  beanie: '#d9534f',
  beanieShade: '#b23a37',
  beanieLight: '#ef7a72',
  beanieCuff: '#b8403c',
  beanieRib: '#cc4a45',
  pom: '#f5efe6',
  pomShade: '#ddd3c4',
  vine: '#5f9e4f',
  vineShade: '#4a7f3d',
  petalPink: '#f39ab4',
  petalYellow: '#f6d55c',
  petalWhite: '#fbf7ef',
  lampMount: '#514539',
  bucket: '#a8a06a',
  bucketShade: '#878050',
  bucketLight: '#c4bc86',
  bucketBrim: '#978f5c',
  bucketBrimShade: '#7a7349',
  beret: '#b03a3a',
  beretShade: '#8a2a2e',
  beretLight: '#d05a55',
  straw: '#e8c872',
  strawShade: '#c9a64e',
  strawLight: '#f6df9a',
  strawBrim: '#e2bf63',
  strawBrimShade: '#c29f45',
  ribbon: '#6fa8dc',
  hardhat: '#f5c542',
  hardhatShade: '#d9a520',
  hardhatLight: '#ffe082',
  hardhatBrim: '#e6b532',
  hardhatBrimShade: '#c99a1e',
  fedora: '#6b5a4a',
  fedoraShade: '#54463a',
  fedoraLight: '#857262',
  fedoraBand: '#2f2a26',
  fedoraBrim: '#5e4f41',
  fedoraBrimShade: '#4a3e33',
  cowboy: '#c48b52',
  cowboyShade: '#a5703f',
  cowboyLight: '#dca56e',
  cowboyBrim: '#b9824a',
  cowboyBrimShade: '#9a6a3a',
  cowboyBand: '#5b3a24',
  safari: '#e3d3a8',
  safariShade: '#c4b282',
  safariLight: '#f2e8cc',
  safariBand: '#8a7550',
  safariBrim: '#d8c695',
  safariBrimShade: '#b8a675',
  tophat: '#2d2a32',
  tophatShade: '#1e1c22',
  tophatLight: '#4a4652',
  tophatBand: '#a8323a',
})

function flower(x: number, y: number, petal: Rgb): Shape {
  return { t: 'e', x, y, rx: 1.7, ry: 1.6, c: petal, g: 'crown' }
}

const SHORT_SPECS = {
  bow: {
    shapes: [
      {
        t: 'p',
        pts: [
          [C - 0.5, 9.2],
          [C - 6.5, 5.6],
          [C - 6.5, 12],
        ],
        c: P.bow,
        s: P.bowShade,
        h: P.bowLight,
        g: 'bow',
      },
      {
        t: 'p',
        pts: [
          [C + 0.5, 9.2],
          [C + 6.5, 5.6],
          [C + 6.5, 12],
        ],
        c: P.bow,
        s: P.bowShade,
        h: P.bowLight,
        g: 'bow',
      },
      { t: 'e', x: C, y: 9, rx: 1.9, ry: 1.9, c: P.bowKnot, g: 'bow' },
    ],
  },
  cap: {
    shapes: [
      {
        t: 'p',
        pts: dome(C, 12, 6.5, 7),
        c: P.cap,
        s: P.capShade,
        h: P.capLight,
      },
      { t: 'e', x: C, y: 11.7, rx: 7.8, ry: 1.3, c: P.capBill, edge: true },
    ],
    feats: [
      [C - 1, 5, P.capShade],
      [C, 5, P.capShade],
    ],
  },
  beanie: {
    shapes: [
      {
        t: 'p',
        pts: dome(C, 12, 6.6, 7.4),
        c: P.beanie,
        s: P.beanieShade,
        h: P.beanieLight,
      },
      { t: 'p', pts: rect(C - 6.8, 9, C + 6.8, 12), c: P.beanieCuff },
      { t: 'e', x: C, y: 3.6, rx: 2.2, ry: 2, c: P.pom, s: P.pomShade },
    ],
    feats: [-5, -3, -1, 1, 3, 5].flatMap((dx) =>
      [9, 10, 11].map((y) => [C + dx, y, P.beanieRib] as const)
    ),
  },
  flowers: {
    shapes: [
      {
        t: 'e',
        x: C,
        y: 11.4,
        rx: 7.6,
        ry: 1.2,
        c: P.vine,
        s: P.vineShade,
        g: 'crown',
      },
      flower(C - 5.6, 10, P.petalPink),
      flower(C + 5.6, 10, P.petalYellow),
      flower(C - 2.8, 9.2, P.petalWhite),
      flower(C + 2.8, 9.2, P.petalWhite),
      flower(C, 8.8, P.petalPink),
    ],
    feats: [
      [C - 6, 10, LIT.heart],
      [C + 5, 10, LIT.pollen],
      [C - 3, 9, LIT.pollen],
      [C + 2, 9, LIT.pollen],
      [C - 1, 9, LIT.heart],
    ],
  },
  bucket: {
    shapes: [
      {
        t: 'p',
        pts: [
          [C - 4, 5],
          [C + 4, 5],
          [C + 5.4, 10.4],
          [C - 5.4, 10.4],
        ],
        c: P.bucket,
        s: P.bucketShade,
        h: P.bucketLight,
      },
      {
        t: 'p',
        pts: [
          [C - 7.6, 10],
          [C + 7.6, 10],
          [C + 9, 12],
          [C - 9, 12],
        ],
        c: P.bucketBrim,
        s: P.bucketBrimShade,
        edge: true,
      },
    ],
  },
  beret: {
    shapes: [
      { t: 'e', x: C + 0.5, y: 5.6, rx: 0.9, ry: 1.1, c: P.beretShade },
      {
        t: 'e',
        x: C + 0.5,
        y: 9.2,
        rx: 8,
        ry: 3,
        a: -6,
        c: P.beret,
        s: P.beretShade,
        h: P.beretLight,
      },
    ],
  },
  sunhat: {
    shapes: [
      {
        t: 'p',
        pts: dome(C, 10.4, 5, 5.6),
        c: P.straw,
        s: P.strawShade,
        h: P.strawLight,
      },
      { t: 'p', pts: rect(C - 5, 8.4, C + 5, 10.4), c: P.ribbon },
      {
        t: 'e',
        x: C,
        y: 10.9,
        rx: 10.6,
        ry: 1.6,
        c: P.strawBrim,
        s: P.strawBrimShade,
        h: P.strawLight,
        edge: true,
      },
    ],
    feats: [
      [C + 3, 8, P.petalPink],
      [C + 4, 8, P.petalWhite],
      [C + 3, 9, P.petalWhite],
    ],
  },
  hardhat: {
    shapes: [
      {
        t: 'p',
        pts: dome(C, 11, 6.4, 6.4),
        c: P.hardhat,
        s: P.hardhatShade,
        h: P.hardhatLight,
      },
      { t: 'p', pts: rect(C - 1, 4.8, C + 1, 10.4), c: P.hardhatLight },
      {
        t: 'p',
        pts: rect(C - 8.6, 10, C + 8.6, 12),
        c: P.hardhatBrim,
        s: P.hardhatBrimShade,
        edge: true,
      },
      { t: 'p', pts: rect(C - 2, 6, C + 2, 10), c: P.lampMount },
    ],
    feats: [
      [C - 1, 7, LIT.headlamp],
      [C, 7, LIT.headlamp],
      [C - 1, 8, LIT.headlamp],
      [C, 8, LIT.headlamp],
    ],
  },
  fedora: {
    shapes: [
      {
        t: 'p',
        pts: [
          [C - 5, 10.4],
          [C - 4.6, 5],
          [C - 2, 3.8],
          [C, 4.9],
          [C + 2, 3.8],
          [C + 4.6, 5],
          [C + 5, 10.4],
        ],
        c: P.fedora,
        s: P.fedoraShade,
        h: P.fedoraLight,
      },
      { t: 'p', pts: rect(C - 5, 8, C + 5, 10.2), c: P.fedoraBand },
      {
        t: 'e',
        x: C,
        y: 10.9,
        rx: 9.2,
        ry: 1.5,
        c: P.fedoraBrim,
        s: P.fedoraBrimShade,
        edge: true,
      },
    ],
  },
  cowboy: {
    shapes: [
      {
        t: 'p',
        pts: [
          [C - 5, 10.4],
          [C - 4.6, 4.6],
          [C - 2, 3.4],
          [C, 4.6],
          [C + 2, 3.4],
          [C + 4.6, 4.6],
          [C + 5, 10.4],
        ],
        c: P.cowboy,
        s: P.cowboyShade,
        h: P.cowboyLight,
      },
      { t: 'p', pts: rect(C - 5, 8.4, C + 5, 10), c: P.cowboyBand },
      {
        t: 'p',
        pts: [
          [C - 11, 7.4],
          [C - 8, 10],
          [C + 8, 10],
          [C + 11, 7.4],
          [C + 10.4, 11],
          [C + 7.4, 12],
          [C - 7.4, 12],
          [C - 10.4, 11],
        ],
        c: P.cowboyBrim,
        s: P.cowboyBrimShade,
        h: P.cowboyLight,
        edge: true,
      },
    ],
  },
  safari: {
    shapes: [
      {
        t: 'p',
        pts: dome(C, 10.6, 6.4, 6.6),
        c: P.safari,
        s: P.safariShade,
        h: P.safariLight,
      },
      { t: 'p', pts: rect(C - 6.3, 8.6, C + 6.3, 10.4), c: P.safariBand },
      {
        t: 'e',
        x: C,
        y: 10.9,
        rx: 9.2,
        ry: 1.6,
        c: P.safariBrim,
        s: P.safariBrimShade,
        edge: true,
      },
    ],
    feats: [
      [C - 1, 3, P.safariShade],
      [C, 3, P.safariShade],
    ],
  },
  tophat: {
    shapes: [
      {
        t: 'p',
        pts: rect(C - 4.5, 1, C + 4.5, 10.4),
        c: P.tophat,
        s: P.tophatShade,
        h: P.tophatLight,
      },
      { t: 'p', pts: rect(C - 4.5, 7.6, C + 4.5, 9.6), c: P.tophatBand },
      {
        t: 'e',
        x: C,
        y: 10.9,
        rx: 8,
        ry: 1.5,
        c: P.tophat,
        s: P.tophatShade,
        edge: true,
      },
    ],
  },
} satisfies Readonly<Record<string, ShapeSpec>>

type ShortHatId = keyof typeof SHORT_SPECS

const TALL_SPECS: Readonly<
  Record<Exclude<HatId, 'none' | ShortHatId | BigHatId>, ShapeSpec>
> = { ...WORLD_HAT_SPECS, ...WHIMSY_HAT_SPECS }

const BIG_HATS: ReadonlySet<string> = new Set(BIG_HAT_IDS)

const EARS_THROUGH_HATS: ReadonlySet<string> = new Set<HatId>([
  'cap',
  'beanie',
  'bucket',
  'sunhat',
  'fedora',
  'cowboy',
  'safari',
  'straw',
  'bush',
])

export const isBigHat = (hat: string): hat is BigHatId => BIG_HATS.has(hat)

const isShortHat = (hat: string): hat is ShortHatId =>
  Object.hasOwn(SHORT_SPECS, hat)

export const hatEarsThrough = (hat: string): boolean =>
  EARS_THROUGH_HATS.has(hat)

function drawHat(hat: Exclude<HatId, 'none' | BigHatId>): PixelBuffer {
  if (!isShortHat(hat))
    return rasterize(TALL_SPECS[hat as keyof typeof TALL_SPECS], HAT_W, HAT_H)
  const out = createBuffer(HAT_W, HAT_H)
  blit(out, rasterize(SHORT_SPECS[hat], HAT_W, HAT_SHORT_H), 0, HAT_LIFT)
  return out
}

const cache = createLru<PixelBuffer>(128)

export function hatSprite(
  hat: string,
  opts: {
    readonly flip?: boolean
    readonly grey?: GreyMode
    readonly growth?: number
  } = {}
): PixelBuffer | null {
  const big = isBigHat(hat)
  if (!big && !isShortHat(hat) && !Object.hasOwn(TALL_SPECS, hat)) return null
  const grey = opts.grey ?? 'none'
  const growth = opts.growth ?? FULL_GROWTH
  return cache.getOrCreate(
    `${hat}|${opts.flip ? 1 : 0}|${grey}|${big ? growth : ''}`,
    () => {
      let px = big
        ? bigHatRest(hat, growth)
        : drawHat(hat as Exclude<HatId, 'none' | BigHatId>)
      if (opts.flip) px = flipH(px)
      return greyed(px, grey)
    }
  )
}

export function hatFrame(
  hat: BigHatId,
  moment: HatMoment,
  opts: { readonly flip?: boolean; readonly grey?: GreyMode } = {}
): PixelBuffer {
  let px = bigHatFrame(hat, moment)
  if (opts.flip) px = flipH(px)
  return opts.grey && opts.grey !== 'none' ? greyed(px, opts.grey) : px
}

export function hatOrigin(
  species: PetSpeciesId,
  origin: readonly [number, number],
  bob: number,
  hat = 'none'
): [number, number] {
  const big = isBigHat(hat)
  return [
    origin[0] + SPRITE_SIZE / 2 - (big ? BIG_HAT_CX : HAT_CX),
    origin[1] +
      HAT_ANCHOR_Y[species] +
      bob -
      (big ? BIG_HAT_BRIM_ROW : HAT_BRIM_ROW),
  ]
}
