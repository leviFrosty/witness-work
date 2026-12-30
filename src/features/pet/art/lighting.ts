import type { PixelBuffer, PixelMask } from '@/lib/pixelArt'

import { SCENE_H, SCENE_W } from './layout'
import { OPTIC } from './optics'
import { lampLightOrigin, lampTick, type LampId } from './room/lamp'
import { isWindowPane, type TimeOfDay } from './room/window'

const NIGHT: readonly number[] = [0.74, 0.62, 0.52, 0.4, 0.28, 0.17]

const RADIUS: readonly number[] = [0, 26, 40, 56, 78, 112]

const TIME_DARKNESS: Readonly<Record<TimeOfDay, number>> = {
  night: 1,
  dusk: 0.82,
  dawn: 0.78,
  day: 0.42,
}

const SUBJECT_DARKNESS = 0.5

function windowLight() {
  const panes = new Uint8Array(SCENE_W * SCENE_H)
  const sunlight = new Float32Array(SCENE_W * SCENE_H)
  for (let y = 0; y < SCENE_H; y++) {
    const u = (y - 46) / 54
    const left = 18 + u * 44
    const right = 56 + u * 50
    for (let x = 0; x < SCENE_W; x++) {
      const p = y * SCENE_W + x
      if (isWindowPane(x, y)) panes[p] = 1
      if (u <= 0) continue
      const inset = Math.min(x - left, right - x, y - 46)
      const t = Math.max(0, Math.min(1, inset / 8))
      sunlight[p] = 0.1 * t * t * (3 - 2 * t)
    }
  }
  return { panes, sunlight }
}

const windowMap = windowLight()

export function applyLighting(
  buf: PixelBuffer,
  lamp: LampId,
  level: number,
  time: TimeOfDay,
  tMs: number,
  subject?: PixelMask,
  glass?: PixelMask,
  optics?: PixelBuffer
): void {
  if (buf.width !== SCENE_W || buf.height !== SCENE_H) {
    throw new Error('pet art: lighting expects a 180 × 100 scene')
  }
  const [fx, fy] = lampLightOrigin(lamp, level)
  const radius = RADIUS[level] * (1 + 0.04 * Math.sin(lampTick(tMs) * 1.3))
  const inverseRadiusSquared = radius ? 1 / (radius * radius) : 0
  const night = NIGHT[level] * TIME_DARKNESS[time]
  const warmth = 0.16 * (level / 5)
  const d = buf.data
  const pets = subject?.data
  const panes = glass?.data ?? windowMap.panes
  const sunlight = time === 'day' ? windowMap.sunlight : undefined
  const sources = optics?.data
  for (let y = 0; y < SCENE_H; y++) {
    const dy = (y - fy) * 1.15
    const row = y * SCENE_W
    for (let x = 0; x < SCENE_W; x++) {
      const p = row + x
      const k = p * 4
      const dx = x - fx
      const falloff = radius
        ? Math.max(0, 1 - (dx * dx + dy * dy) * inverseRadiusSquared)
        : 0
      const lit = falloff * falloff
      const warm = lit * warmth
      const sun = sunlight?.[p] ?? 0
      const shade = pets?.[p] ? SUBJECT_DARKNESS : panes[p] ? 0 : 1
      const dark = night * (1 - lit) * shade
      const m = 1 - dark
      d[k] = d[k] * m + 16 * dark + 255 * (warm + sun)
      d[k + 1] = d[k + 1] * m + 14 * dark + 150 * warm + 230 * sun
      d[k + 2] = d[k + 2] * m + 40 * dark + 40 * warm + 170 * sun
      if (
        sources &&
        (sources[k] || sources[k + 1] || sources[k + 2]) &&
        (sources[k + 3] & 7) !== OPTIC.lamp
      ) {
        d[k] += sources[k] * dark
        d[k + 1] += sources[k + 1] * dark
        d[k + 2] += sources[k + 2] * dark
      }
    }
  }
}
