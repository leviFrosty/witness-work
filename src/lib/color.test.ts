import { describe, expect, it } from 'vitest'
import { unitRgb, withAlpha } from '@/lib/color'

describe('withAlpha', () => {
  it('expands 3-digit shorthand hex colors instead of padding with zeroes', () => {
    expect(withAlpha('#FFF', 0x80)).toBe('#FFFFFF80')
    expect(withAlpha('#abc', 0xff)).toBe('#AABBCCFF')
    expect(withAlpha('#0f8', 0x00)).toBe('#00FF8800')
    expect(withAlpha('fff', 0x33)).toBe('#FFFFFF33')
  })

  it('expands 4-digit shorthand hex colors and replaces their alpha', () => {
    expect(withAlpha('#f0a8', 0x80)).toBe('#FF00AA80')
  })

  it('handles 6-digit and 8-digit hex colors and clamps alpha bounds', () => {
    expect(withAlpha('#123456', 0x80)).toBe('#12345680')
    expect(withAlpha('#123456ff', 0x33)).toBe('#12345633')
    expect(withAlpha('#FFF', 300)).toBe('#FFFFFFFF')
    expect(withAlpha('#FFF', -10)).toBe('#FFFFFF00')
  })

  it('stays consistent with parseHex on 3-digit shorthand inputs', () => {
    expect(unitRgb('#FFF')).toEqual([1, 1, 1])
    expect(withAlpha('#FFF', 0xff)).toBe('#FFFFFFFF')
  })
})
