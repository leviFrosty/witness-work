import { describe, expect, it } from 'vitest'
import { createBuffer } from '@/lib/pixelArt'
import { SCENE_H, SCENE_W } from '@/features/pet/art/layout'
import { BED_LIVE } from '@/features/pet/art/room/bedLive'
import type { RoomMoment } from '@/features/pet/art/room/live'

const emptyMask = { width: SCENE_W, height: SCENE_H, data: new Uint8Array() }

const momentAt = (sinceCoinsMs: number): RoomMoment => ({
  tMs: sinceCoinsMs,
  time: 'day',
  season: 'summer',
  wallColor: 'sand',
  lampLevel: 5,
  patMs: -10_000,
  coinsMs: 0,
})

const hasRgbPixels = (data: Uint8ClampedArray): boolean => {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0) return true
  }
  return false
}

describe('bedLive flowerbed pollen', () => {
  const drawFx = BED_LIVE.flowerbed!.fx!

  it('keeps rendering glow and trailing pollen past 3000ms for staggered buds', () => {
    const glowBuf = createBuffer(SCENE_W, SCENE_H)
    drawFx(glowBuf, momentAt(3050), emptyMask, emptyMask)
    expect(hasRgbPixels(glowBuf.data)).toBe(true)

    const tailBuf = createBuffer(SCENE_W, SCENE_H)
    drawFx(tailBuf, momentAt(3140), emptyMask, emptyMask)
    expect(hasRgbPixels(tailBuf.data)).toBe(true)
  })

  it('stops rendering once all staggered blooms finish', () => {
    const afterBuf = createBuffer(SCENE_W, SCENE_H)
    drawFx(afterBuf, momentAt(3520), emptyMask, emptyMask)
    expect(hasRgbPixels(afterBuf.data)).toBe(false)
  })
})
