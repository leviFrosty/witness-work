import type { PixelBuffer, Rgb } from '@/lib/pixelArt'

export const OPTIC = {
  background: 0,
  fur: 1,
  soft: 2,
  hard: 3,
  lamp: 4,
  glass: 5,
  accessory: 6,
  eye: 7,
} as const

export type Category = (typeof OPTIC)[keyof typeof OPTIC]
export type Emission = (color: Rgb) => number

export function emissionFor(strength: number, ...inks: Rgb[]): Emission {
  return (color) => (inks.includes(color) ? strength : 0)
}

export function overlayOptics(
  optics: PixelBuffer,
  col: number,
  row: number,
  color: Rgb = 0,
  strength = 1,
  category: Category = OPTIC.background,
  owner = 0
): void {
  const left = Math.round(col)
  const top = Math.round(row)
  if (left < 0 || top < 0 || left >= optics.width || top >= optics.height)
    return
  writeOptics(
    optics,
    top * optics.width + left,
    category,
    color,
    strength,
    owner
  )
}

export function writeOptics(
  optics: PixelBuffer,
  index: number,
  category: Category,
  color: Rgb = 0,
  strength = 1,
  owner = 0
): void {
  const offset = index * 4
  const data = optics.data
  data[offset] = (color >> 16) * strength
  data[offset + 1] = ((color >> 8) & 255) * strength
  data[offset + 2] = (color & 255) * strength
  data[offset + 3] = (owner << 3) | category
}
