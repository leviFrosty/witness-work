import { afterAll, describe, expect, it } from 'vitest'
import { ADMIN_TOKEN, http, writeTranscript } from '../test/e2e'

/** Maintainer usage reset: every auth failure is an indistinguishable 404. */

afterAll(() => {
  writeTranscript('admin')
})

const reset = (headers: Record<string, string>, body: unknown = { accountId: 'verifyMeter01' }) =>
  http('POST', '/admin/scribe/reset', { headers, body })

describe('POST /admin/scribe/reset', () => {
  it('404s without a token', async () => {
    const res = await reset({})
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ ok: false, error: 'not_found', code: 'not_found' })
  })

  it('404s with a wrong token, identical to no token', async () => {
    const res = await reset({ 'x-ww-admin-token': 'wrong-token' })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ ok: false, error: 'not_found', code: 'not_found' })
  })

  it('404s for GET (route is POST only)', async () => {
    const res = await http('GET', '/admin/scribe/reset')
    expect(res.status).toBe(404)
  })

  it('404s for retired POST /admin/notes-import/reset', async () => {
    const res = await http('POST', '/admin/notes-import/reset', {
      headers: ADMIN_TOKEN ? { 'x-ww-admin-token': ADMIN_TOKEN } : {},
      body: { meterId: 'verifyMeter01' },
    })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ ok: false, error: 'not_found', code: 'not_found' })
  })

  describe.skipIf(!ADMIN_TOKEN)('with the launcher admin token', () => {
    const auth = () => ({ 'x-ww-admin-token': ADMIN_TOKEN ?? '' })

    it('400s on an invalid accountId', async () => {
      const res = await reset(auth(), { accountId: 'bad id!' })
      expect(res.status).toBe(400)
      expect(res.body).toEqual({
        ok: false,
        error: 'Invalid accountId',
        code: 'bad_request',
      })
    })

    it('resets an account’s windows', async () => {
      const res = await reset(auth(), { accountId: `verify_${Date.now()}` })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({
        ok: true,
        previous: { session: 0, weekly: 0, monthly: 0 },
      })
    })
  })
})
