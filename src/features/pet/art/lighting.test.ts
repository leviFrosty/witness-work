import { describe, expect, it } from 'vitest'
import { createBuffer } from '@/lib/pixelArt'
import { LAMP_IDS, type LampId } from '@/types/pet'
import { SCENE_H, SCENE_W } from './layout'
import { applyLighting } from './lighting'
import { lampLightOrigin } from './room/lamp'

function profile(lamp: LampId, level: number, tMs = 0) {
  const [cx, cy] = lampLightOrigin(lamp, level)
  const buf = createBuffer(SCENE_W, SCENE_H)
  buf.data.fill(128)
  applyLighting(buf, lamp, level, 'night', tMs)
  const center = Math.round(cy) * SCENE_W + Math.round(cx)
  return Array.from(
    { length: 80 },
    (_, offset) => buf.data[4 * (center - offset)]
  )
}

describe('canvas lamp falloff', () => {
  it.each(LAMP_IDS)('fades %s smoothly across an even surface', (lamp) => {
    const samples = profile(lamp, 4)
    expect(new Set(samples).size).toBeGreaterThan(40)
    const steps = samples.slice(1).map((v, i) => samples[i] - v)
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...steps)).toBeLessThanOrEqual(2)
  })

  it('has no lamp contribution at level zero', () => {
    expect(new Set(profile('mushroom', 0)).size).toBe(1)
  })
})
