import { describe, expect, it, vi } from 'vitest'
import type { Environment } from './types'
import {
  HSTS_HEADER,
  NOSNIFF_HEADER,
  withSecurityHeaders,
} from './securityHeaders'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

import worker from './index'

const makeEnv = () =>
  ({
    WEB_APP_ORIGINS: 'https://app.witnesswork.app',
    CF_VERSION_METADATA: {
      id: 'version-id',
      tag: '',
      timestamp: '2026-10-01T00:00:00.000Z',
    },
  }) as unknown as Environment

const call = (url: string, init: RequestInit = {}) =>
  worker.fetch!(
    new Request(url, {
      ...init,
      headers: { 'cf-connecting-ip': '198.51.100.9', ...init.headers },
    }) as never,
    makeEnv(),
    { waitUntil: () => {}, passThroughOnException: () => {} } as never
  )

describe('securityHeaders middleware', () => {
  it('sets HSTS and nosniff on HTTPS responses', async () => {
    const response = await call('https://api.witnesswork.app/health')
    expect(response.status).toBe(200)
    expect(response.headers.get('strict-transport-security')).toBe(HSTS_HEADER)
    expect(response.headers.get('x-content-type-options')).toBe(NOSNIFF_HEADER)
  })

  it('sets nosniff without HSTS on plain HTTP local responses', async () => {
    const response = await call('http://127.0.0.1:8790/health')
    expect(response.status).toBe(200)
    expect(response.headers.get('strict-transport-security')).toBeNull()
    expect(response.headers.get('x-content-type-options')).toBe(NOSNIFF_HEADER)
  })

  it('attaches security headers to 404 errors and CORS preflights', async () => {
    const notFound = await call('https://api.witnesswork.app/does-not-exist')
    expect(notFound.status).toBe(404)
    expect(notFound.headers.get('strict-transport-security')).toBe(HSTS_HEADER)
    expect(notFound.headers.get('x-content-type-options')).toBe(NOSNIFF_HEADER)

    const preflight = await call('https://api.witnesswork.app/health', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://app.witnesswork.app',
        'access-control-request-method': 'GET',
      },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('strict-transport-security')).toBe(HSTS_HEADER)
    expect(preflight.headers.get('x-content-type-options')).toBe(NOSNIFF_HEADER)
  })

  it('clones responses with immutable headers and leaves 101 upgrades alone', () => {
    const immutable = new Response('ok', { status: 200 })
    vi.spyOn(immutable.headers, 'set').mockImplementation(() => {
      throw new TypeError("Can't modify immutable headers.")
    })
    const hardened = withSecurityHeaders(immutable, true)
    expect(hardened).not.toBe(immutable)
    expect(hardened.headers.get('strict-transport-security')).toBe(HSTS_HEADER)
    expect(hardened.headers.get('x-content-type-options')).toBe(NOSNIFF_HEADER)

    const upgrade = { status: 101, headers: new Headers() } as Response
    expect(withSecurityHeaders(upgrade, true)).toBe(upgrade)
    expect(upgrade.headers.get('strict-transport-security')).toBeNull()
  })
})
