import { describe, expect, test, vi } from 'vitest'
import { storeLinks } from '../../src/components/landing/store.ts'
import { HELP_LOCALES } from '../../src/lib/help-center/locales.ts'
import { helpPageUrl } from '../../src/lib/help-center/paths.ts'
import worker from '../../src/worker.ts'

const origin = 'https://witnesswork.app'

function serve(path: string, country?: string | null) {
  const request = new Request(new URL(path, origin))
  if (country !== undefined) Object.assign(request, { cf: { country } })
  const ASSETS = { fetch: async () => new Response(null, { status: 404 }) }
  return worker.fetch(request, { ASSETS })
}

describe('Android downloads', () => {
  test.each(['US', 'XX', 'T1', '', null, undefined])(
    'shows the web app guide for country %s',
    async (country) => {
      const response = await serve('/get/android?lang=de-DE', country)
      expect(response.status).toBe(302)
      expect(response.headers.get('Location')).toBe(
        '/help/de-DE/general/android-web-app'
      )
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  )

  test('uses the page language separately from the visitor’s country', async () => {
    for (const locale of HELP_LOCALES) {
      const { android } = storeLinks(locale)
      const web = await serve(android, 'US')
      expect(web.headers.get('Location')).toBe(
        helpPageUrl(locale, 'general', 'android-web-app')
      )
      const play = await serve(android, 'CA')
      expect(play.status).toBe(302)
      expect(play.headers.get('Location')).toBe(
        `https://play.google.com/store/apps/details?id=com.leviwilkerson.jwtime&hl=${locale.replace('-', '_')}`
      )
      expect(play.headers.get('Cache-Control')).toBe('no-store')
    }
  })

  test.each(['/get/android', '/get/android/?lang=//example.org&country=CA'])(
    'falls back to English and ignores country overrides on %s',
    async (path) => {
      const web = await serve(path, 'US')
      expect(web.headers.get('Location')).toBe('/help/general/android-web-app')
      const play = await serve(path, 'BR')
      expect(play.headers.get('Location')).toContain('&hl=en_US')
    }
  )

  test.each(['/get', '/help', '/get/android/extra'])(
    'leaves %s to static assets, including custom 404s',
    async (path) => {
      const request = new Request(new URL(path, origin))
      const page = new Response('Site page', {
        status: path.endsWith('extra') ? 404 : 200,
      })
      const ASSETS = { fetch: vi.fn(async () => page) }
      expect(await worker.fetch(request, { ASSETS })).toBe(page)
      expect(ASSETS.fetch).toHaveBeenCalledWith(request)
    }
  )
})
