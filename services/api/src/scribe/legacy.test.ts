import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

import { app } from '../app'
import type { Environment } from '../types'

/**
 * Retired Notes Import compatibility layer:
 * - Every `/notes-import` and `/notes-import/*` route except
 *   `GET /notes-import/status` and `GET /notes-import/usage` answers 426
 *   `upgrade_required` (no `Retry-After`) before rate limits or auth.
 * - `GET /notes-import/usage` answers 404 so older composers don't cover the
 *   whole app with Update Required.
 * - `GET /notes-import/status` answers 200 `{ available: false, reason:
 *   'upgrade_required', capabilities }` with `Cache-Control: no-store` so
 *   v1.42–1.44.1 clients can still read attestation providers.
 */

const ORIGIN = 'https://ww-proxy.leviwilkerson.com'
const IMPORT_ID = `imp_${'0'.repeat(40)}`

const ROUTES: [string, string][] = [
  ['POST', '/notes-import/challenge'],
  ['POST', '/notes-import/attest'],
  ['POST', '/notes-import/verify'],
  ['POST', '/notes-import/kickoff'],
  ['POST', '/notes-import/transcribe'],
  ['GET', `/notes-import/${IMPORT_ID}/events`],
  ['GET', `/notes-import/${IMPORT_ID}/result`],
  ['POST', `/notes-import/${IMPORT_ID}/cancel`],
  ['POST', `/notes-import/${IMPORT_ID}/destroy`],
  ['POST', '/notes-import'],
  ['POST', '/notes-import/status'],
]

let env: Environment
let rateLimit: ReturnType<typeof vi.fn>

beforeEach(() => {
  rateLimit = vi.fn(async () => ({ success: true }))
  env = {
    APP_ATTEST_ENVIRONMENT: 'production',
    RATE_LIMITER: { limit: rateLimit },
  } as unknown as Environment
})

const call = (method: string, path: string, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.18.0.7', ...headers },
      body: method === 'POST' ? '{}' : undefined,
    }),
    env,
    { waitUntil: () => undefined, passThroughOnException: () => undefined } as never
  )

describe('retired Notes Import compatibility', () => {
  it.each(ROUTES)('%s %s → 426 upgrade_required', async (method, path) => {
    const response = await call(method, path, { authorization: 'Bearer not-a-token' })
    expect(response.status).toBe(426)
    expect(response.headers.get('retry-after')).toBeNull()
    expect(await response.json()).toEqual({
      ok: false,
      error: 'Update required',
      code: 'upgrade_required',
    })
    // Refused before the family's rate limit counts it.
    expect(rateLimit).not.toHaveBeenCalled()
  })

  it('answers GET /notes-import/usage 404, as before the route, so older composers stay open', async () => {
    const response = await call('GET', '/notes-import/usage', {
      authorization: 'Bearer not-a-token',
    })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ ok: false, code: 'not_found' })
    expect(rateLimit).not.toHaveBeenCalled()
  })

  it('keeps GET /notes-import/status reporting upgrade_required and attestation capabilities', async () => {
    const response = await call('GET', '/notes-import/status')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      available: false,
      reason: 'upgrade_required',
      capabilities: {
        appAttest: { protocolVersions: [1, 2] },
      },
    })
    expect(rateLimit).toHaveBeenCalledWith({ key: 'notes-import:198.18.0.7' })
  })

  it('includes Play Integrity in GET /notes-import/status capabilities when configured', async () => {
    env = {
      ...env,
      ANDROID_PACKAGE_NAME: 'com.leviwilkerson.jwtime',
      PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER: '53605912655',
      PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: 'sa@example.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n',
      }),
    } as unknown as Environment
    const response = await call('GET', '/notes-import/status')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      available: false,
      reason: 'upgrade_required',
      capabilities: {
        appAttest: { protocolVersions: [1, 2] },
        playIntegrity: {
          protocolVersions: [1],
          cloudProjectNumber: '53605912655',
        },
      },
    })
  })

  it('answers 404 for removed /admin/notes-import/reset', async () => {
    const response = await call('POST', '/admin/notes-import/reset', { 'x-ww-admin-token': 'x' })
    expect(response.status).toBe(404)
  })

  it('leaves other routes alone', async () => {
    const response = await call('GET', '/attestation/v1/status')
    expect(response.status).toBe(200)
  })
})
