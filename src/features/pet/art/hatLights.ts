import { rgb, rgbPalette } from '@/lib/pixelArt'
import type { HatId } from '@/types/pet'

import { emissionFor, type Emission } from './optics'

export const LIT = rgbPalette({
  headlamp: '#fff4c1',
  amber: '#ffac44',
  mint: '#77f9d0',
  ruby: '#ff5266',
  pollen: '#ffde73',
  firefly: '#edff88',
  pearl: '#ffbc8e',
  ice: '#93e9ff',
  heart: '#ff7496',
  burner: '#ff8338',
  flame: '#ffea88',
  bubble: '#9bfaff',
  fishA: '#f47a24',
  fishC: '#fff2d8',
  window: '#ffe9a6',
  lens: '#fff7d6',
  glass: '#ffd45c',
  blossom: '#ffb0d3',
  fig: '#dd8df9',
})

export const BULB_TINTS = ['#fff2b8', '#ffd3e0', '#c6f3ec', '#ffe08a'].map(rgb)

const lights: Partial<Record<HatId, Emission>> = {
  hardhat: emissionFor(1, LIT.headlamp),
  flowers: emissionFor(0.8, LIT.pollen, LIT.heart),
  sailboat: emissionFor(0.92, LIT.headlamp, LIT.mint, LIT.ruby),
  cone: emissionFor(1, LIT.amber, LIT.flame),
  umbrella: emissionFor(0.8, LIT.pearl),
  propeller: emissionFor(0.9, LIT.mint, LIT.ruby),
  snail: emissionFor(0.65, LIT.pearl),
  mailbox: emissionFor(0.95, LIT.ruby),
  nest: emissionFor(0.56, LIT.pollen),
  frog: emissionFor(1, LIT.firefly),
  hive: emissionFor(0.82, LIT.amber, LIT.pollen),
  cottage: emissionFor(0.85, LIT.glass),
  cloud: emissionFor(0.85, LIT.ice),
  cuckoo: emissionFor(0.8, LIT.mint),
  mini: emissionFor(0.61, LIT.heart),
  balloon: emissionFor(1, LIT.burner, LIT.flame),
  bowl: (color) =>
    color === LIT.bubble
      ? 0.85
      : color === LIT.fishA || color === LIT.fishC
        ? 0.34
        : 0,
  carousel: emissionFor(1, ...BULB_TINTS),
  fig: emissionFor(0.74, LIT.blossom, LIT.fig, LIT.amber, LIT.ice),
  train: (color) =>
    color === LIT.headlamp ? 1 : color === LIT.window ? 0.46 : 0,
  dome: emissionFor(0.72, LIT.glass, LIT.lens, LIT.window),
}

export function hatEmission(hat: string): Emission | undefined {
  return lights[hat as HatId]
}
