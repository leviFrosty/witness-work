import { describe, expect, it, vi } from 'vitest'
import environments from '../../../config/web-environments.json'
import { MAX_REPORT_BYTES, parseViolations, receiveReport } from './cspReport'
import {
  HTML_CACHE,
  IMMUTABLE,
  REVALIDATE,
  contentSecurityPolicy,
  headersFile,
  securityHeaders,
  type WebProfile,
} from './headers'
import holdingWorker from './holdingWorker'
import worker, { type Env } from './worker'

const CHUNK = '/_expo/static/js/web/index-8ee1e5e4af138582a02721ff781b6161.js'

const FONT =
  '/assets/node_modules/@expo-google-fonts/inter/Inter_400Regular.079af0e2936ccb99b391ddc0bbb73dcb.ttf'
const SOUND =
  '/assets/src/assets/audio/success-chime.c3ce1f3e1dee5917a4a66240d0478aa4.mp3'
const FILES: Record<string, [string | null, string]> = {
  '/index.html': ['text/html; charset=utf-8', '<!doctype html>'],
  [CHUNK]: ['text/javascript; charset=utf-8', 'console.log(1)'],

  [`${CHUNK}.br`]: ['application/octet-stream', 'brotli bytes'],
  '/canvaskit.wasm': ['application/wasm', '\0asm'],
  '/sw.js': ['text/javascript; charset=utf-8', 'self.skipWaiting'],

  '/manifest.webmanifest': [
    'application/octet-stream',
    '{"name":"WitnessWork"}',
  ],
  '/assets/src/assets/icon.19556d01c4098119ac9127ac2681a68d.png': [
    'image/png',
    'png',
  ],
  [FONT.replace('@', '%40')]: ['font/ttf', 'ttf'],
  [SOUND]: ['audio/mpeg', 'ID3 chime bytes'],

  '/.well-known/apple-app-site-association': [null, '{"applinks":{}}'],
  '/.well-known/assetlinks.json': ['application/json', '[]'],
}

const assets = {
  fetch: async (input: Request | string) => {
    const request = typeof input === 'string' ? new Request(input) : input
    const { pathname } = new URL(request.url)
    const encoded = pathname
      .split('/')
      .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
      .join('/')
    if (encoded !== pathname)
      return new Response(null, { status: 307, headers: { Location: encoded } })
    if (pathname === '/index.html')
      return new Response(null, { status: 307, headers: { Location: '/' } })
    const entry = pathname === '/' ? FILES['/index.html'] : FILES[pathname]
    if (!entry) return new Response(null, { status: 404 })
    const [type, body] = entry
    const headers = new Headers({
      'Cache-Control': REVALIDATE,
      ETag: '"etag"',
    })
    if (type) headers.set('Content-Type', type)
    if (request.headers.get('If-None-Match') === '"etag"')
      return new Response(null, { status: 304, headers })
    return new Response(request.method === 'HEAD' ? null : body, { headers })
  },
} as unknown as Fetcher

const env = (profile = 'beta'): Env => ({
  ASSETS: assets,
  WW_WEB_PROFILE: profile,
})

const call = (path: string, init?: RequestInit, profile?: string) =>
  worker.fetch(
    new Request(`https://beta.app.witnesswork.app${path}`, init) as never,
    env(profile)
  )

const beta = environments.beta as WebProfile

function expectSecurityHeaders(response: Response) {
  for (const [name, value] of Object.entries(securityHeaders(beta)))
    expect(response.headers.get(name)).toBe(value)
}

describe('files the app loads by URL', () => {
  it('serves a chunk with an immutable cache and the security headers', async () => {
    const response = await call(CHUNK)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toMatch(/javascript/)
    expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE)
    expect(response.headers.get('ETag')).toBe('"etag"')
    expect(await response.text()).toBe('console.log(1)')
    expectSecurityHeaders(response)
  })

  it('gives a missing chunk a real 404 instead of index.html', async () => {
    const response = await call('/_expo/static/js/web/index-deadbeef.js')
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Type')).toBe(
      'text/plain; charset=utf-8'
    )
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.text()).not.toContain('<!doctype')
    expectSecurityHeaders(response)
  })

  it('answers HEAD for a missing file with an empty 404', async () => {
    const response = await call('/assets/missing.png', { method: 'HEAD' })
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  })

  it('keeps unhashed files revalidating', async () => {
    const response = await call('/canvaskit.wasm')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/wasm')
    expect(response.headers.get('Cache-Control')).toBe(REVALIDATE)
  })

  it('serves assets whose URL has an `@`, as Expo’s package assets do', async () => {
    for (const path of [FONT, FONT.replace('@', '%40')]) {
      const response = await call(path)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toBe('font/ttf')
      expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE)
      expect(await response.text()).toBe('ttf')
    }
  })

  it('caches hashed assets for good', async () => {
    const response = await call(
      '/assets/src/assets/icon.19556d01c4098119ac9127ac2681a68d.png'
    )
    expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE)
  })

  it('only reads files', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const response = await call(CHUNK, { method })
      expect(response.status).toBe(405)
      expect(response.headers.get('Allow')).toBe('GET, HEAD')
      expectSecurityHeaders(response)
    }
  })

  it('serves index.html for SPA app routes when present', async () => {
    for (const route of ['/contacts', '/home/Dashboard']) {
      const response = await call(route)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toMatch(/text\/html/)
      expect(response.headers.get('Cache-Control')).toBe(HTML_CACHE)
      expect(await response.text()).toBe('<!doctype html>')
      expectSecurityHeaders(response)
    }

    const head = await call('/home/Dashboard', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Type')).toMatch(/text\/html/)
    expect(await head.text()).toBe('')

    const notModified = await call('/home/Dashboard', {
      headers: { 'If-None-Match': '"etag"' },
    })
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get('Cache-Control')).toBe(HTML_CACHE)
    expect(await notModified.text()).toBe('')
  })

  it('fails closed when the Worker has no known profile', async () => {
    const response = await call(CHUNK, undefined, 'staging')
    expect(response.status).toBe(500)
    expect(await response.text()).toBe('')
  })

  it('applies header overrides to normalized paths when requests are percent-encoded', async () => {
    const sw = await call('/%73%77.js')
    expect(sw.status).toBe(200)
    expect(sw.headers.get('Cache-Control')).toBe('no-cache')
    expect(sw.headers.get('Vary')).toBe('Accept-Encoding')

    const aasa = await call('/.well-known/%61pple-app-site-association')
    expect(aasa.status).toBe(200)
    expect(aasa.headers.get('Content-Type')).toBe('application/json')

    const manifest = await call('/%6danifest.webmanifest')
    expect(manifest.status).toBe(200)
    expect(manifest.headers.get('Content-Type')).toBe(
      'application/manifest+json'
    )
    expect(manifest.headers.get('Vary')).toBe('Accept-Encoding')

    const chunk = await call(CHUNK.replace(/\.js$/, '.%6a%73'), {
      headers: { 'Accept-Encoding': 'br' },
    })
    expect(chunk.status).toBe(200)
    expect(chunk.headers.get('Content-Encoding')).toBe('br')
    expect(chunk.headers.get('Cache-Control')).toBe(IMMUTABLE)
    expect(chunk.headers.get('Vary')).toBe('Accept-Encoding')
  })
})

describe('installing and updating', () => {
  it('serves the service worker with no-cache, so every update check is fresh', async () => {
    const response = await call('/sw.js')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toMatch(/javascript/)
    expect(response.headers.get('Cache-Control')).toBe('no-cache')
    expectSecurityHeaders(response)
  })

  it('serves the web app manifest as a manifest', async () => {
    const response = await call('/manifest.webmanifest')
    expect(response.headers.get('Content-Type')).toBe(
      'application/manifest+json'
    )
    expect(response.headers.get('Cache-Control')).toBe(REVALIDATE)
  })
})

describe('/.well-known', () => {
  for (const method of ['GET', 'HEAD']) {
    it(`serves Apple's app site association as JSON (${method})`, async () => {
      const response = await call('/.well-known/apple-app-site-association', {
        method,
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toBe('application/json')
      expect(response.headers.get('Location')).toBeNull()
      expect(await response.text()).toBe(
        method === 'GET' ? '{"applinks":{}}' : ''
      )
      expectSecurityHeaders(response)
    })

    it(`serves Android's asset links as JSON (${method})`, async () => {
      const response = await call('/.well-known/assetlinks.json', { method })
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toBe('application/json')
    })

    it(`gives a missing file a real 404, never the app (${method})`, async () => {
      for (const path of [
        '/.well-known/webauthn',
        '/.well-known/missing',
        '/.well-known/',
      ]) {
        const response = await call(path, { method })
        expect(response.status).toBe(404)
        expect(response.headers.get('Content-Type')).toBe(
          'text/plain; charset=utf-8'
        )
        expect(response.headers.get('Cache-Control')).toBe('no-store')
        expect(await response.text()).toBe(
          method === 'GET' ? 'Not found\n' : ''
        )
      }
    })
  }

  it('serves the holding bundle’s files and 404s the rest (--well-known-only)', async () => {
    const holding = {
      fetch: async (input: Request | string) => {
        const request = typeof input === 'string' ? new Request(input) : input
        const { pathname } = new URL(request.url)
        return pathname === '/' ||
          pathname === '/index.html' ||
          (pathname.startsWith('/.well-known/') && FILES[pathname])
          ? assets.fetch(request)
          : new Response(null, { status: 404 })
      },
    } as unknown as Fetcher
    const fetchHolding = (path: string) =>
      holdingWorker.fetch(
        new Request(`https://app.witnesswork.app${path}`) as never,
        {
          ASSETS: holding,
          WW_WEB_PROFILE: 'production',
        }
      )
    for (const path of [
      '/.well-known/apple-app-site-association',
      '/.well-known/assetlinks.json',
    ]) {
      const response = await fetchHolding(path)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toBe('application/json')
      expect(response.headers.get('Location')).toBeNull()
    }
    for (const path of [
      '/contacts',
      '/home/Dashboard',
      CHUNK,
      '/canvaskit.wasm',
      '/_expo/x',
    ]) {
      const response = await fetchHolding(path)
      expect(response.status).toBe(404)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  })

  it('serves the WebAuthn related origins as JSON once the export has them', async () => {
    FILES['/.well-known/webauthn'] = [null, '{"origins":[]}']
    try {
      const response = await call('/.well-known/webauthn')
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toBe('application/json')
    } finally {
      delete FILES['/.well-known/webauthn']
    }
  })
})

describe('headers', () => {
  const policy = (name: keyof typeof environments) =>
    contentSecurityPolicy(environments[name] as WebProfile)
  const directive = (csp: string, name: string) =>
    csp
      .split('; ')
      .find((entry) => entry.startsWith(`${name} `))
      ?.split(' ')
      .slice(1)

  it('allows each profile only its own ww-api, PostHog, Help Center and maps', () => {
    expect(directive(policy('beta'), 'connect-src')).toEqual([
      "'self'",
      'https://api-beta.witnesswork.app',
      'wss://api-beta.witnesswork.app',
      'https://ww-api-r.leviwilkerson.com',
      'https://beta.witnesswork.app',
      'https://help-search-beta.witnesswork.app',
      'https://api.revenuecat.com',
      'https://e.revenue.cat',
    ])
    for (const name of ['beta', 'local'] as const)
      expect(directive(policy(name), 'frame-src')).toEqual([
        'https://maps-beta.witnesswork.app',
        'https://verify-beta.witnesswork.app',
      ])
    expect(directive(policy('production'), 'connect-src')).toEqual([
      "'self'",
      'https://api.witnesswork.app',
      'wss://api.witnesswork.app',
      'https://ww-api-r.leviwilkerson.com',
      'https://witnesswork.app',
      'https://help-search.witnesswork.app',
      'https://api.revenuecat.com',
      'https://e.revenue.cat',
    ])
    expect(directive(policy('production'), 'frame-src')).toEqual([
      'https://maps.witnesswork.app',
      'https://verify.witnesswork.app',
    ])
    expect(directive(policy('local'), 'connect-src')).toContain(
      'ws://localhost:8787'
    )
  })

  it('keeps every profile’s hosts out of the other environment’s CSP', () => {
    const shared = new Set([
      "'self'",
      'https://ww-api-r.leviwilkerson.com',
      'https://api.revenuecat.com',
      'https://e.revenue.cat',
    ])
    const hosts = (name: keyof typeof environments) =>
      ['connect-src', 'frame-src']
        .flatMap((name2) => directive(policy(name), name2) ?? [])
        .filter((host) => !shared.has(host))
    const production = hosts('production')
    for (const host of hosts('beta')) {
      expect(production).not.toContain(host)
      expect(host).toMatch(/-beta\.witnesswork\.app$|^https:\/\/beta\./)
    }
    for (const host of production) expect(hosts('beta')).not.toContain(host)
  })

  it('runs only the app’s own code', () => {
    for (const name of Object.keys(
      environments
    ) as (keyof typeof environments)[]) {
      const csp = policy(name)
      expect(directive(csp, 'default-src')).toEqual(["'self'"])

      expect(directive(csp, 'script-src')).toEqual([
        "'self'",
        "'wasm-unsafe-eval'",
      ])
      expect(csp).not.toContain('challenges.cloudflare.com')
      expect(directive(csp, 'worker-src')).toEqual(["'self'"])
      expect(directive(csp, 'media-src')).toEqual(["'self'", 'blob:'])
      expect(directive(csp, 'require-trusted-types-for')).toEqual(["'script'"])

      expect(directive(csp, 'trusted-types')).toEqual([
        'ww-chunks',
        'ProseMirrorClipboard',
      ])
      expect(directive(csp, 'frame-ancestors')).toEqual(["'none'"])
      expect(directive(csp, 'object-src')).toEqual(["'none'"])
      expect(directive(csp, 'base-uri')).toEqual(["'none'"])
      expect(csp).toMatch(/; report-uri \/_csp-report$/)
      expect(csp).not.toContain('report-to')
      expect(csp).not.toMatch(
        /'unsafe-eval'|\*|revenuecat[^;]*script|stripe|posthog\.com/
      )
    }
  })

  it('enforces in every deployed environment', () => {
    for (const name of ['beta', 'production'] as const) {
      const headers = securityHeaders(environments[name] as WebProfile)
      expect(headers['Content-Security-Policy']).toBe(policy(name))
      expect(headers).not.toHaveProperty('Content-Security-Policy-Report-Only')
    }
    const reporting = securityHeaders({ ...beta, csp: 'report-only' })
    expect(reporting['Content-Security-Policy-Report-Only']).toBe(
      policy('beta')
    )
    expect(reporting).not.toHaveProperty('Content-Security-Policy')
  })

  it('hardens the origin without cross-origin isolation', () => {
    const headers = securityHeaders(beta)
    expect(headers).toMatchObject({
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
    })
    expect(headers['Permissions-Policy']).toContain('camera=(self)')
    expect(headers['Permissions-Policy']).toContain('microphone=(self)')
    expect(headers['Permissions-Policy']).toContain('geolocation=(self)')
    expect(headers).not.toHaveProperty('Cross-Origin-Embedder-Policy')
  })

  it('writes the security headers and static cache rules into _headers', () => {
    const sections = headersFile(beta).trim().split('\n\n')
    const base = sections[0].split('\n')
    expect(base[0]).toBe('/*')
    expect(base.slice(1).filter(Boolean)).toEqual([
      ...Object.entries(securityHeaders(beta)).map(([n, v]) => `  ${n}: ${v}`),
      `  Cache-Control: ${HTML_CACHE}`,
    ])
    expect(sections).toContain(
      `/_expo/static/*\n  ! Cache-Control\n  Cache-Control: ${IMMUTABLE}`
    )
    expect(sections).toContain(
      `/assets/*\n  ! Cache-Control\n  Cache-Control: ${IMMUTABLE}`
    )
    expect(sections).toContain(
      `/sw.js\n  ! Cache-Control\n  Cache-Control: no-cache`
    )
    expect(sections).toContain(
      `/manifest.webmanifest\n  Content-Type: application/manifest+json\n  ! Cache-Control\n  Cache-Control: ${REVALIDATE}`
    )
    expect(sections).toContain(
      `/canvaskit.wasm\n  ! Cache-Control\n  Cache-Control: ${REVALIDATE}`
    )
  })
})

describe('byte ranges, which Safari needs before it plays a sound', () => {
  const range = (value: string, headers: Record<string, string> = {}) =>
    call(SOUND, { headers: { Range: value, ...headers } })

  it('answers the two-byte probe Safari sends first with those two bytes', async () => {
    const response = await range('bytes=0-1')
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 0-1/15')
    expect(response.headers.get('Content-Length')).toBe('2')
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect(response.headers.get('Content-Type')).toBe('audio/mpeg')
    expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE)
    expect(await response.text()).toBe('ID')
    expectSecurityHeaders(response)
  })

  it('answers open-ended and suffix ranges, and stops at the end of the file', async () => {
    for (const [value, contentRange, body] of [
      ['bytes=4-', 'bytes 4-14/15', 'chime bytes'],
      ['bytes=-5', 'bytes 10-14/15', 'bytes'],
      ['bytes=10-999', 'bytes 10-14/15', 'bytes'],
      ['bytes=0-14', 'bytes 0-14/15', 'ID3 chime bytes'],
    ]) {
      const response = await range(value)
      expect(response.status).toBe(206)
      expect(response.headers.get('Content-Range')).toBe(contentRange)
      expect(await response.text()).toBe(body)
    }
  })

  it('refuses a range past the end of the file', async () => {
    const response = await range('bytes=15-20')
    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */15')
    expect(await response.text()).toBe('')
  })

  it('sends the whole file for a range it does not answer', async () => {
    for (const value of [
      'bytes=0-1,4-5',
      'items=0-1',
      'bytes=5-2',
      'bytes=-',
    ]) {
      const response = await range(value)
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Range')).toBeNull()
      expect(await response.text()).toBe('ID3 chime bytes')
    }
  })

  it('sends the whole file when the copy the browser has is out of date', async () => {
    const stale = await range('bytes=0-1', { 'If-Range': '"older"' })
    expect(stale.status).toBe(200)
    expect(await stale.text()).toBe('ID3 chime bytes')
    const current = await range('bytes=0-1', { 'If-Range': '"etag"' })
    expect(current.status).toBe(206)
  })

  it('says a whole file can be asked for in ranges', async () => {
    for (const method of ['GET', 'HEAD']) {
      const response = await call(SOUND, { method })
      expect(response.status).toBe(200)
      expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    }
  })

  it('keeps a missing file a 404 when a range is asked for', async () => {
    const response = await call('/assets/missing.mp3', {
      headers: { Range: 'bytes=0-1' },
    })
    expect(response.status).toBe(404)
  })
})

describe('precompressed files', () => {
  const brotli = { 'Accept-Encoding': 'gzip, deflate, br, zstd' }

  it("serves a chunk's brotli file to a browser that takes brotli", async () => {
    const response = await call(CHUNK, { headers: brotli })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Encoding')).toBe('br')
    expect(response.headers.get('Content-Type')).toBe(
      'text/javascript; charset=utf-8'
    )
    expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE)
    expect(response.headers.get('Vary')).toBe('Accept-Encoding')
    expect(await response.text()).toBe('brotli bytes')
    expectSecurityHeaders(response)
  })

  it('serves the file itself without brotli', async () => {
    const response = await call(CHUNK, {
      headers: { 'Accept-Encoding': 'gzip' },
    })
    expect(response.headers.get('Content-Encoding')).toBeNull()
    expect(response.headers.get('Vary')).toBe('Accept-Encoding')
    expect(await response.text()).toBe('console.log(1)')
  })

  it('answers a range from the file itself, never from its brotli file', async () => {
    const response = await call(CHUNK, {
      headers: { ...brotli, Range: 'bytes=0-3' },
    })
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Encoding')).toBeNull()
    expect(response.headers.get('Vary')).toBe('Accept-Encoding')
    expect(await response.text()).toBe('cons')
  })

  it('serves the file itself when the export has no brotli file for it', async () => {
    const response = await call('/canvaskit.wasm', { headers: brotli })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Encoding')).toBeNull()
    expect(response.headers.get('Content-Type')).toBe('application/wasm')
    expect(await response.text()).toBe('\0asm')
  })

  it('never answers a missing chunk with a brotli file', async () => {
    const response = await call('/_expo/static/js/web/index-deadbeef.js', {
      headers: brotli,
    })
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Encoding')).toBeNull()
  })
})

describe('CSP reports', () => {
  const report = (body: unknown, type = 'application/csp-report') =>
    new Request('https://beta.app.witnesswork.app/_csp-report', {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })

  it('logs one compact, stripped line per violation and answers 204', async () => {
    const log = vi.fn()
    const response = await receiveReport(
      report({
        'csp-report': {
          'document-uri':
            'https://beta.app.witnesswork.app/accounts/handoff?code=1#secret',
          'violated-directive': 'connect-src',
          'effective-directive': 'connect-src',
          'blocked-uri': 'https://evil.example/collect?data=private',
          'source-file': `https://beta.app.witnesswork.app${CHUNK}?v=1`,
          'line-number': 12,
          'column-number': 3,
          'script-sample': 'private note text',
          disposition: 'report',
        },
      }),
      log
    )
    expect(response.status).toBe(204)
    expect(log).toHaveBeenCalledOnce()
    const line = JSON.parse(log.mock.calls[0][0])
    expect(line).toEqual({
      event: 'csp-violation',
      directive: 'connect-src',
      disposition: 'report',
      blocked: 'https://evil.example/collect',
      document: 'https://beta.app.witnesswork.app/accounts/handoff',
      source: `https://beta.app.witnesswork.app${CHUNK}`,
      line: 12,
      column: 3,
    })
    expect(log.mock.calls[0][0]).not.toMatch(/private|secret|code=/)
  })

  it('reads Reporting API batches and keeps only the Trusted Types sink', () => {
    const violations = parseViolations([
      {
        type: 'csp-violation',
        body: {
          documentURL: 'https://beta.app.witnesswork.app/',
          effectiveDirective: 'require-trusted-types-for',
          blockedURL: 'trusted-types-sink',
          sample: 'Element innerHTML|<p>Visit with Ana at 5</p>',
          disposition: 'report',
        },
      },
      { type: 'deprecation', body: { id: 'x' } },
      {
        type: 'csp-violation',
        body: {
          documentURL: 'https://beta.app.witnesswork.app/',
          effectiveDirective: 'img-src',
          blockedURL: 'data:image/png;base64,AAAA',
          disposition: 'report',
        },
      },
    ])
    expect(violations).toEqual([
      expect.objectContaining({
        directive: 'require-trusted-types-for',
        blocked: 'trusted-types-sink',
        sink: 'Element innerHTML',
      }),
      expect.objectContaining({ directive: 'img-src', blocked: 'data' }),
    ])
    expect(JSON.stringify(violations)).not.toContain('Ana')
  })

  it('keeps only the scheme of URLs that have no origin', () => {
    const blocked = (blockedURL: string) =>
      parseViolations([
        {
          type: 'csp-violation',
          body: {
            documentURL: 'https://beta.app.witnesswork.app/',
            effectiveDirective: 'script-src-elem',
            blockedURL,
          },
        },
      ])[0].blocked
    expect(blocked('mailto:someone@example.com')).toBe('mailto')
    expect(blocked('javascript:fetch("//x/"+document.cookie)')).toBe(
      'javascript'
    )
    expect(blocked('file:///Users/someone/notes.txt')).toBe('file')
    expect(blocked('chrome-extension://abcdef/content.js')).toBe(
      'chrome-extension'
    )
  })

  it('reads the single Reporting API report WebKit posts to report-uri', () => {
    expect(
      parseViolations({
        type: 'csp-violation',
        url: 'https://beta.app.witnesswork.app/',
        body: {
          documentURL: 'https://beta.app.witnesswork.app/',
          effectiveDirective: 'require-trusted-types-for',
          blockedURL: 'trusted-types-sink',
          sample: 'Function|return this',
          disposition: 'report',
        },
      })
    ).toEqual([
      expect.objectContaining({
        directive: 'require-trusted-types-for',
        sink: 'Function',
      }),
    ])
  })

  it('drops reports about other sites and caps each batch', async () => {
    const log = vi.fn()
    const one = (documentURL: string) => ({
      type: 'csp-violation',
      body: {
        documentURL,
        effectiveDirective: 'img-src',
        blockedURL: 'inline',
      },
    })
    await receiveReport(
      report(
        [
          one('https://evil.example/'),
          one('https://beta.app.witnesswork.app.evil.example/'),
          ...Array.from({ length: 50 }, () =>
            one('https://beta.app.witnesswork.app/')
          ),
        ],
        'application/reports+json'
      ),
      log
    )
    expect(log).toHaveBeenCalledTimes(8)
  })

  it('refuses oversized, mistyped, malformed and non-POST reports', async () => {
    const log = vi.fn()
    const big = 'x'.repeat(MAX_REPORT_BYTES + 1)
    expect((await receiveReport(report(big), log)).status).toBe(413)
    const streamed = new Request(
      'https://beta.app.witnesswork.app/_csp-report',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/csp-report' },
        body: new ReadableStream({
          start(controller) {
            for (let i = 0; i < 40; i++)
              controller.enqueue(new TextEncoder().encode('x'.repeat(1024)))
            controller.close()
          },
        }),
        duplex: 'half',
      } as RequestInit
    )
    expect((await receiveReport(streamed, log)).status).toBe(413)
    expect((await receiveReport(report('{}', 'text/plain'), log)).status).toBe(
      415
    )
    expect((await receiveReport(report('{nope'), log)).status).toBe(400)
    const get = await call('/_csp-report')
    expect(get.status).toBe(405)
    expect(get.headers.get('Allow')).toBe('POST')
    expectSecurityHeaders(get)
    expect(log).not.toHaveBeenCalled()
  })

  it('answers through the Worker with the security headers', async () => {
    const response = await call('/_csp-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/reports+json' },
      body: '[]',
    })
    expect(response.status).toBe(204)
    expectSecurityHeaders(response)
  })
})
