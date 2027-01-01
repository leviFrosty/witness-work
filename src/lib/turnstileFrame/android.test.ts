import { describe, expect, it } from 'vitest'
import {
  androidFrameEvent,
  androidFrameUrl,
  parseAndroidFragment,
} from './android'
import { parseFrameParams } from './protocol'
const params = { challenge: 'C'.repeat(80), siteKey: 'public-site-key' }
describe('Android security check bridge', () => {
  it('keeps the challenge out of HTTP requests and the web protocol', () => {
    const url = new URL(androidFrameUrl('https://verify.example', params))
    expect(url.search).toBe('')
    expect(parseAndroidFragment(url.hash)).toEqual(params)
    expect(parseFrameParams(url.hash.slice(1))).toBeNull()
    expect(
      parseAndroidFragment('#action=web-signup&siteKey=abc&challenge=test')
    ).toBeNull()
  })
  it('requires the active challenge and action, and a bounded printable token', () => {
    const message = {
      challenge: params.challenge,
      action: 'android-session',
      type: 'token',
      token: 'ok',
    }
    const parse = (changes: object) =>
      androidFrameEvent(
        JSON.stringify({ ...message, ...changes }),
        params.challenge
      )
    expect(parse({})).toEqual({ type: 'token', token: 'ok' })
    expect(parse({ challenge: 'old' })).toBeNull()
    expect(parse({ action: 'web-signup' })).toBeNull()
    expect(parse({ token: 'token string' })).toBeNull()
    expect(parse({ token: 'z'.repeat(2049) })).toBeNull()
    expect(androidFrameEvent('garbage', params.challenge)).toBeNull()
  })
})
