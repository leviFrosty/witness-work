import { describe, expect, it, vi } from 'vitest'
import {
  askAndroidCheck,
  useAndroidCheck,
  verifyAndroidAccount,
} from './androidVerification'

const params = { challenge: 'fresh-challenge', siteKey: 'widget-key' }
describe('Android verification', () => {
  it('returns only a fresh prompt answer to the signed session open', async () => {
    const opening = verifyAndroidAccount(async () => ({
      ...params,
      ok: true,
      accountPub: 'secret',
    }))
    await Promise.resolve()
    const prompt = useAndroidCheck.getState().current!
    expect(prompt.params).toEqual(params)
    prompt.finish('token')
    await expect(opening).resolves.toEqual({
      provider: 'android-turnstile',
      challenge: params.challenge,
      token: 'token',
    })
    expect(useAndroidCheck.getState().current).toBeNull()
  })
  it('drops overlapping, stale and aborted answers', async () => {
    const controller = new AbortController()
    const opening = askAndroidCheck(params, controller.signal)
    const prompt = useAndroidCheck.getState().current!
    await expect(askAndroidCheck(params)).rejects.toMatchObject({
      code: 'cancelled',
    })
    controller.abort()
    await expect(opening).rejects.toMatchObject({ code: 'cancelled' })
    const next = askAndroidCheck(params)
    prompt.finish('stale')
    useAndroidCheck.getState().current!.finish('new')
    await expect(next).resolves.toBe('new')
  })
  it('releases the prompt if the WebView never answers', async () => {
    vi.useFakeTimers()
    try {
      const request = askAndroidCheck(params)
      vi.advanceTimersByTime(120_001)
      await expect(request).rejects.toMatchObject({ code: 'cancelled' })
      expect(useAndroidCheck.getState().current).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
  it('rejects a malformed challenge before opening a prompt', async () => {
    await expect(
      verifyAndroidAccount(async () => ({
        ...params,
        ok: true,
        challenge: 'not a challenge',
      }))
    ).rejects.toMatchObject({ code: 'protocolUnavailable' })
    expect(useAndroidCheck.getState().current).toBeNull()
  })
})
