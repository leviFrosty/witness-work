import { afterEach, describe, expect, it, vi } from 'vitest'
import { RoomUniforms } from './climate'
import type { Props } from './types'

const settings: Props['settings'] = {
  active: true,
  still: false,
  profile: 'auto',
  limit: 0,
  diagnostics: false,
  weather: 'rain',
  season: 'winter',
  time: 'night',
  lampX: 126,
  lampY: 51,
  lampHeight: 25,
  sourceRadius: 2,
  beam: -0.5,
  pulse: 1,
  flame: 1,
  openFlame: true,
  tracing: false,
  effects: 8191,
  debug: 2,
}
const mask = new Uint8Array([0, 1, 3, 61, 55])
const optics = new Uint8Array([200, 100, 0, 4])

describe('projected room uniforms', () => {
  afterEach(() => vi.useRealTimers())

  it('packs the crop, wall, lamp and feature bits at native offsets', () => {
    const room = new RoomUniforms()
    const light = room.sample(settings, 2, 0, mask, optics)
    expect(light.byteLength).toBe(144)
    expect([...light.slice(13, 16)]).toEqual([25, 22, 8])
    expect(light[20]).toBe(1)
    expect(light[21]).toBeCloseTo(0.325)
    expect(light[23]).toBe(1)
    expect(light[24]).toBe(49)
    expect([...light.slice(25, 28)]).toEqual([2, -0.5, 1])
    expect(light[31]).toBe(3)
    const flags = new Uint32Array(light.buffer, 64, 4)
    expect([...flags]).toEqual([2, 8191 & ~256, 0, 2])
    const decor = new Uint8Array([200, 0, 0, 1])
    room.sample(settings, 1, 1, mask, decor)
    expect(flags[1]).toBe(8191)
    room.sample(settings, 0, 2, mask, decor)
    expect(flags[1]).toBe(1 | 2 | 16 | 32 | 512)
  })

  it('fades rain out before switching to snow and freezes motion immediately', () => {
    const room = new RoomUniforms()
    const sample = (now: number, weather: string, still = false) =>
      room.sample({ ...settings, weather, still }, 2, now, mask, optics)
    expect(sample(0, 'rain')[8]).toBeGreaterThan(0)
    expect(sample(1, 'blizzard')[10]).toBe(0)
    expect(sample(3, 'blizzard')[8]).toBe(0)
    const snow = sample(5, 'blizzard')
    expect(snow[9]).toBeGreaterThan(0)
    expect(snow[10]).toBe(1)
    const frozen = sample(6, 'thunder', true)
    expect([frozen[3], frozen[11], frozen[12], frozen[28]]).toEqual([
      0, 0, 0, 0,
    ])
    expect(sample(7, 'off')[8]).toBe(0)
  })

  it('brightens moonlight from new moon to full moon', () => {
    vi.useFakeTimers().setSystemTime(947182440000)
    const room = new RoomUniforms()
    expect(room.sample(settings, 1, 0, mask, optics)[4]).toBeCloseTo(0.055)
    vi.setSystemTime(947182440000 + 29.53059 * 43200000)
    expect(room.sample(settings, 1, 1, mask, optics)[4]).toBeCloseTo(0.185)
  })

  it('keeps the animation clock continuous across room instances', () => {
    const home = new RoomUniforms()
    const locker = new RoomUniforms()
    const t0 = home.sample(settings, 2, 12.5, mask, optics)[3]
    const t1 = locker.sample(settings, 2, 12.5, mask, optics)[3]
    const t2 = home.sample(settings, 2, 17.5, mask, optics)[3]
    expect(t0).toBeGreaterThan(0)
    expect(t1).toBe(t0)
    expect(t2 - t0).toBeCloseTo(5)
  })
})
