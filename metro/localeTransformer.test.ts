import { createRequire } from 'node:module'
import { inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { isCompressibleLocale, packLocaleJson } = require('./localeTransformer')

describe('localeTransformer', () => {
  it('compresses non-English locale JSON files on native platforms only', () => {
    expect(isCompressibleLocale('src/locales/es-ES.json', 'ios')).toBe(true)
    expect(isCompressibleLocale('src/locales/ru-RU.json', 'android')).toBe(true)
    expect(isCompressibleLocale('src/locales/en-US.json', 'ios')).toBe(false)
    expect(isCompressibleLocale('src/locales/es-ES.json', 'web')).toBe(false)
    expect(isCompressibleLocale('src/constants/links.json', 'ios')).toBe(false)
  })

  it('packs locale JSON losslessly into a __wwDeflate base64url payload', () => {
    const input = { hello: 'Hola', nested: { count: 'uno' } }
    const packed = JSON.parse(
      packLocaleJson(
        Buffer.from(JSON.stringify(input, null, 2), 'utf8')
      ).toString('utf8')
    )
    expect(typeof packed.__wwDeflate).toBe('string')
    const inflated = JSON.parse(
      inflateRawSync(Buffer.from(packed.__wwDeflate, 'base64url')).toString(
        'utf8'
      )
    )
    expect(inflated).toEqual(input)
  })
})
