import { describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({ os: 'web' }))

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return runtime.os
    },
  },
}))

import { inputFontSize, WEB_MIN_INPUT_FONT_SIZE } from '@/lib/inputFontSize'

describe('inputFontSize', () => {
  it('clamps small font sizes to 16px on the web', () => {
    runtime.os = 'web'
    expect(inputFontSize(12)).toBe(WEB_MIN_INPUT_FONT_SIZE)
    expect(inputFontSize(14)).toBe(WEB_MIN_INPUT_FONT_SIZE)
    expect(inputFontSize(15)).toBe(WEB_MIN_INPUT_FONT_SIZE)
    expect(inputFontSize(16)).toBe(16)
  })

  it('preserves font sizes larger than 16px on the web', () => {
    runtime.os = 'web'
    expect(inputFontSize(18)).toBe(18)
    expect(inputFontSize(36)).toBe(36)
  })

  it('leaves native font sizes unchanged', () => {
    runtime.os = 'ios'
    expect(inputFontSize(14)).toBe(14)
    expect(inputFontSize(15)).toBe(15)

    runtime.os = 'android'
    expect(inputFontSize(14)).toBe(14)
  })
})
