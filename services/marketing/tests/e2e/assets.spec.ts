import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { HELP_LOCALES } from '../../src/lib/help-center/locales.ts'
import { SITE } from '../../src/lib/site.ts'

const CATEGORY_ORDER: string[] = JSON.parse(
  readFileSync('content/help/order.json', 'utf8')
).categories

const BUNDLE = '/help/bundle'
const ORIGIN = SITE.origin

const LOCALES: string[] = [...HELP_LOCALES]
const BLOCKS = new Set(['paragraph', 'heading', 'bulletList', 'orderedList'])
const MARKS = new Set(['bold', 'italic', 'strike', 'link'])

type Node = {
  type: string
  attrs?: { src: string; alt: string }
  content?: Node[]
  marks?: { type: string; attrs?: { href: string } }[]
  text?: string
}

function checkBlocks(blocks: Node[]) {
  for (const block of blocks) {
    if (block.type === 'image') {
      assert(block.attrs?.src.startsWith(`${ORIGIN}/help/images/`))
      assert(block.attrs?.alt)
      continue
    }
    assert(BLOCKS.has(block.type) || block.type === 'listItem', block.type)
    if (block.type === 'paragraph' || block.type === 'heading') {
      for (const inline of block.content ?? []) {
        assert(['text', 'hardBreak'].includes(inline.type), inline.type)
        for (const mark of inline.marks ?? []) {
          assert(MARKS.has(mark.type), mark.type)
          if (mark.type === 'link')
            assert.match(mark.attrs!.href, /^(https:|mailto:)/)
        }
      }
    } else {
      checkBlocks(block.content ?? [])
    }
  }
}

test('bundles follow the contract and every locale has every entry @api', async ({
  request,
}) => {
  test.setTimeout(120_000)
  const response = await request.get(`${BUNDLE}/manifest.json`)
  expect(response.headers()['access-control-allow-origin']).toBe('*')
  expect(response.headers()['cache-control']).toBe(
    'public, max-age=0, must-revalidate'
  )
  expect(response.headers()['etag']).toBeTruthy()
  expect(response.headers()['content-type']).toMatch(/^application\/json/)
  expect(response.headers()['set-cookie']).toBeUndefined()
  const manifest = await response.json()
  expect(manifest.schemaVersion).toBe(1)
  expect(Object.keys(manifest.locales).sort()).toEqual([...LOCALES].sort())

  let englishIds: string[] = []
  for (const locale of LOCALES) {
    const info = manifest.locales[locale]

    expect(info.path).toBe(`${ORIGIN}${BUNDLE}/${locale}.json`)
    const response = await request.get(new URL(info.path).pathname)
    expect(response.ok()).toBe(true)
    expect(response.headers()['access-control-allow-origin']).toBe('*')
    const bundle = await response.json()
    expect(bundle).toMatchObject({ schemaVersion: 1, locale, hash: info.hash })
    expect(bundle.hash).toMatch(/^[0-9a-f]{16}$/)
    expect(bundle.entries).toHaveLength(info.count)
    expect(bundle.categories.map((c: { id: string }) => c.id)).toEqual(
      CATEGORY_ORDER
    )
    const ids = bundle.entries.map((e: { id: string }) => e.id)
    if (locale === 'en-US') englishIds = ids
    else expect(ids).toEqual(englishIds)

    for (const entry of bundle.entries) {
      assert.match(entry.id, /^[a-z][a-zA-Z0-9]*$/)
      assert.match(entry.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/)
      assert(entry.platforms.length > 0)
      assert.deepEqual(
        ['ios', 'android', 'web'].filter((p) => entry.platforms.includes(p)),
        entry.platforms
      )
      assert.equal(typeof entry.pinned, 'boolean')
      assert(Array.isArray(entry.related))
      assert(entry.question.length > 0)
      assert(entry.plainText.length > 0)
      assert.equal(entry.doc.type, 'doc')
      checkBlocks(entry.doc.content)
      const prefix = locale === 'en-US' ? '' : `/${locale}`
      assert.equal(
        entry.url,
        `${ORIGIN}/help${prefix}/${entry.category}/${entry.slug}`
      )
      if (locale === 'en-US') assert.equal(entry.fallback, undefined)
      if (entry.minAppVersion !== undefined)
        assert.match(entry.minAppVersion, /^\d+\.\d+\.\d+$/)
    }
  }
})

test('llms.txt files and Markdown alternates are published @api', async ({
  request,
}) => {
  const indexResponse = await request.get('/llms.txt')
  expect(indexResponse.headers()['content-type']).toBe(
    'text/plain; charset=utf-8'
  )
  const index = await indexResponse.text()
  expect(index).toMatch(/^# WitnessWork/)
  expect(index).toContain(`${ORIGIN}/help/time/time-rollover.md`)
  expect(index).toContain('support@witnesswork.app')
  expect(index).not.toContain('leviwilkerson.com/')

  const fullResponse = await request.get('/llms-full.txt')
  expect(fullResponse.headers()['content-type']).toBe(
    'text/plain; charset=utf-8'
  )
  expect(await fullResponse.text()).toContain(
    '## Does my time automatically roll over to the next month?'
  )

  const markdown = await request.get('/help/time/time-rollover.md')
  expect(markdown.ok()).toBe(true)
  expect(markdown.headers()['content-type']).toBe(
    'text/markdown; charset=utf-8'
  )
  expect(await markdown.text()).toMatch(
    /^# Does my time automatically roll over/
  )
  const arabic = await request.get('/help/ar/time/time-rollover.md')
  expect(arabic.ok()).toBe(true)
})

test('robots.txt and the security headers match the build @api', async ({
  request,
}) => {
  const robots = await (await request.get('/robots.txt')).text()
  const page = await request.get('/')
  const headers = page.headers()
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(headers['strict-transport-security']).toMatch(/^max-age=\d+/)
  expect(headers['content-security-policy']).toContain(
    `connect-src 'self' ${SITE.helpSearchOrigin};`
  )
  expect(headers['set-cookie']).toBeUndefined()
  if (SITE.indexable) {
    expect(robots).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`)
    expect(robots).not.toContain('Disallow: /')
    expect(headers['x-robots-tag']).toBeUndefined()
  } else {
    expect(robots).toContain('Disallow: /')
    expect(headers['x-robots-tag']).toBe('noindex')
  }
})

test('a Help Center article can load the versioned Cloudflare beacon and report locally', async ({
  page,
}) => {
  const url = 'https://static.cloudflareinsights.com/beacon.min.js/v123'
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      headers: { 'access-control-allow-origin': '*' },
      body: "navigator.sendBeacon('/cdn-cgi/rum', 'test')",
    })
  )
  await page.route('**/cdn-cgi/rum*', (route) => route.fulfill({ status: 204 }))
  await page.goto('/help/general/android-web-app')
  const report = page.waitForRequest('/cdn-cgi/rum')
  await page.addScriptTag({ type: 'module', url })
  expect((await report).method()).toBe('POST')
})

test("sitemap lists the site's pages @api", async ({ request }) => {
  const sitemap = await (await request.get('/sitemap.xml')).text()
  for (const page of [
    '/',
    '/de-DE',
    '/support',
    '/ar/support',
    '/privacy',
    '/terms',
    '/help',
  ])
    expect(sitemap).toContain(`<loc>${ORIGIN}${page}</loc>`)
  expect(sitemap).toContain(`${ORIGIN}/help/pt-BR/time/time-rollover`)
  expect(sitemap).not.toContain(`<loc>${ORIGIN}/get</loc>`)
})

for (const path of [
  '/contacts',
  '/buddies/invite',
  '/accounts/handoff',
  '/.well-known/apple-app-site-association',
  '/.well-known/assetlinks.json',
]) {
  test(`${path} is not a site page @api`, async ({ request }) => {
    const response = await request.get(path, { maxRedirects: 0 })
    expect(response.status()).toBe(404)
  })
}
