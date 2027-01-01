import { describe, expect, test, vi } from 'vitest'
import {
  androidDownloads,
  storeLinks,
} from '../../src/components/landing/store.ts'
import { HELP_LOCALES } from '../../src/lib/help-center/locales.ts'
import {
  ANDROID_RELEASE,
  androidRelease,
} from '../../src/lib/android-release.ts'
import { androidPath } from '../../src/lib/paths.ts'
import worker, { androidResponse } from '../../src/worker.ts'

const origin = 'https://witnesswork.app'

function serve(path: string, country?: string | null) {
  const request = new Request(new URL(path, origin))
  if (country !== undefined) Object.assign(request, { cf: { country } })
  const ASSETS = { fetch: async () => new Response(null, { status: 404 }) }
  return worker.fetch(request, { ASSETS })
}

describe('Android downloads', () => {
  const pending = { version: null, versionCode: null }
  const published = { version: '1.2.3', versionCode: 42 }

  test.each(['US', 'XX', 'T1', '', null, undefined])(
    'keeps country %s on the guide until a native channel is available',
    (country) => {
      const url = new URL('/get/android?lang=de-DE', origin)
      const response = androidResponse(url, country, pending)!
      expect(response.status).toBe(302)
      expect(response.headers.get('Location')).toBe(
        '/help/de-DE/general/android-web-app'
      )
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(
        androidResponse(url, country, published)?.headers.get('Location')
      ).toBe('/de-DE/android')
    }
  )

  test('keeps update links independent of location and preserves the language', async () => {
    for (const locale of HELP_LOCALES) {
      const { android } = storeLinks(locale)
      for (const country of ['US', 'CA']) {
        const direct = await serve(android + '&source=direct', country)
        expect(direct.headers.get('Location')).toBe(androidPath(locale))
      }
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
      expect(
        androidResponse(new URL(path, origin), 'US', published)?.headers.get(
          'Location'
        )
      ).toBe('/android')
      const play = await serve(path, 'BR')
      expect(play.headers.get('Location')).toContain('&hl=en_US')
    }
  )

  test('serves the update manifest even outside the US', async () => {
    const response = await serve('/get/android/version.json', 'CA')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual(ANDROID_RELEASE)
  })

  test('only accepts complete stable APK releases', () => {
    expect(androidRelease(pending)).toEqual(pending)
    expect(androidRelease(published)).toEqual(published)
    for (const version of [
      null,
      '01.2.3',
      '1.2',
      'v1.2.3',
      '1.2.3-beta',
      '../1.2.3',
    ]) {
      expect(() => androidRelease({ ...published, version })).toThrow()
    }
    for (const versionCode of [null, -1, 0, 1.5, 2_100_000_001, NaN]) {
      expect(() => androidRelease({ ...published, versionCode })).toThrow()
    }
  })

  test('only advertises published distribution channels', () => {
    expect(androidDownloads(pending)).toEqual({
      apk: null,
      obtainium: null,
    })
    const links = androidDownloads(published)
    expect(links.apk).toBe(
      'https://github.com/leviFrosty/witness-work/releases/download/v1.2.3/WitnessWork.apk'
    )
    const redirect = new URL(links.obtainium!)
    expect(redirect.origin).toBe('https://apps.obtainium.imranr.dev')
    const deepLink = redirect.searchParams.get('r')!
    expect(deepLink).toMatch(/^obtainium:\/\/app\//)
    expect(JSON.parse(deepLink.slice('obtainium://app/'.length))).toMatchObject(
      {
        url: 'https://github.com/leviFrosty/witness-work',
        id: 'com.leviwilkerson.jwtime',
        name: 'WitnessWork',
      }
    )
  })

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
