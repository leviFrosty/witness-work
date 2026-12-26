import { describe, expect, it } from 'vitest'
import {
  base64ToBytes,
  bytesToBase64Url,
  timingSafeEqual,
} from './crypto'

describe('base64 round-trips', () => {
  it('round-trips arbitrary bytes through url-safe base64', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255])
    expect(base64ToBytes(bytesToBase64Url(bytes))).toEqual(bytes)
  })

  it('decodes standard base64 with padding too', () => {
    // "Man" → "TWFu"
    expect(new TextDecoder().decode(base64ToBytes('TWFu'))).toBe('Man')
  })
})

describe('timingSafeEqual', () => {
  it('is true for equal strings and false otherwise', () => {
    expect(timingSafeEqual('secret-token', 'secret-token')).toBe(true)
    expect(timingSafeEqual('secret-token', 'secret-tokem')).toBe(false)
    expect(timingSafeEqual('short', 'longer-string')).toBe(false)
  })
})
