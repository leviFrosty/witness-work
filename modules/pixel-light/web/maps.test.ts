import { describe, expect, it } from 'vitest'
import { height, RoomMaps, width } from './maps'

const pixels = width * height

describe('room map uploads', () => {
  it('interleaves surfaces and preserves both planes for rear-wall depth', () => {
    const maps = new RoomMaps()
    const mask = new Uint8Array(pixels * 2)
    mask[0] = 1
    mask[pixels] = 64
    mask[pixels - 1] = 2
    mask[2 * pixels - 1] = 199
    const first = maps.update(1, mask)!
    expect(first.data.slice(0, 2)).toEqual(Uint8Array.of(1, 64))
    expect(first.data.slice(-2)).toEqual(Uint8Array.of(2, 199))
    const layers = maps.inputs[1]
    expect(layers).toEqual(mask)
    expect(maps.update(1, mask.slice())).toBeUndefined()
    expect(maps.inputs[1]).toBe(layers)
    mask[pixels + width] = 33
    const changed = maps.update(1, mask)!
    expect(changed).toMatchObject({ start: 1, end: 2 })
    expect(changed.data.length).toBe(2 * width)
    expect(changed.data[1]).toBe(33)
    expect(layers[pixels + width]).toBe(0)
    expect(maps.inputs[1][pixels + width]).toBe(33)
  })

  it('clears hidden surfaces on a legacy submission', () => {
    const maps = new RoomMaps()
    const legacy = new Uint8Array(pixels).fill(5)
    expect(maps.update(1, legacy)!.data.slice(0, 2)).toEqual(
      Uint8Array.of(5, 0)
    )
    const layered = new Uint8Array(2 * pixels)
    layered.set(legacy)
    expect(maps.update(1, layered)).toBeUndefined()
    layered[pixels + width] = 7
    layered[3 * width] = 8
    expect(maps.update(1, layered)).toMatchObject({ start: 1, end: 4 })
    const cleared = maps.update(1, legacy)!
    expect(cleared).toMatchObject({ start: 1, end: 4 })
    expect(cleared.data.slice(0, 2)).toEqual(Uint8Array.of(5, 0))
  })

  it.each([0, 2, 3])('uploads just the modified rows of map %i', (index) => {
    const maps = new RoomMaps()
    const stride = width * (index === 2 ? 1 : 4)
    const bytes = new Uint8Array(stride * height)
    maps.update(index, bytes)
    bytes[stride * 2 - 1] = 13
    bytes[stride * 2] = 24
    const update = maps.update(index, bytes)!
    expect(update).toMatchObject({ start: 1, end: 3 })
    expect(update.data).toEqual(bytes.slice(stride, stride * 3))
    expect(maps.update(index, bytes)).toBeUndefined()
  })

  it('distinguishes changes in emission from changes in material tags', () => {
    const maps = new RoomMaps()
    const optics = new Uint8Array(4 * pixels)
    expect(maps.update(3, optics)?.geometryChanged).toBe(true)
    optics[4 * width + 1] = 90
    expect(maps.update(3, optics)?.geometryChanged).toBe(false)
    optics[4 * width + 3] = 6
    expect(maps.update(3, optics)?.geometryChanged).toBe(true)
  })

  it('rejects malformed layers', () => {
    const maps = new RoomMaps()
    expect(() => maps.update(1, new Uint8Array(pixels + 1))).toThrow()
    expect(() => maps.update(2, new Uint8Array(pixels * 2))).toThrow()
  })
})
