import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { unpackLocale } from '@/lib/unpackLocale'

describe('unpackLocale', () => {
  it('returns plain locale objects unchanged', () => {
    const plain = { hello: 'world', nested: { count: 'one' } }
    expect(unpackLocale(plain)).toBe(plain)
  })

  it('inflates base64url-encoded deflated locale payloads', () => {
    const original = {
      greeting: 'Привет, мир!',
      arabic: 'مرحبا بالعالم',
      nested: { items: ['a', 'b'] },
    }
    const deflated = deflateRawSync(
      Buffer.from(JSON.stringify(original), 'utf8'),
      { level: 9 }
    ).toString('base64url')

    expect(unpackLocale({ __wwDeflate: deflated })).toEqual(original)
  })
})
