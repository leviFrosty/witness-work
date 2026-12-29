import { whereAlpha3 } from 'iso-3166-1'
import { APP_STORE_STOREFRONTS } from '../appStoreRatings/storefronts'
import { apiError } from '../errors'
import type { AppContext } from '../types'
import { lookupRelease } from './apple'

function storefront(values: string[] | undefined) {
  if (values?.length !== 1 || !/^[a-zA-Z]{2,3}$/.test(values[0])) return
  const code = values[0].toUpperCase()
  const alpha2 =
    code.length === 2 ? code : code === 'XKX' ? 'XK' : whereAlpha3(code)?.alpha2
  const country = alpha2?.toLowerCase()
  return country && APP_STORE_STOREFRONTS.includes(country)
    ? country
    : undefined
}

export async function handleIosReleaseRequest(ctx: AppContext) {
  const country = storefront(ctx.req.queries('country'))
  const headers = { 'Cache-Control': 'no-store' }
  if (!country) return apiError(400, 'invalid_country', { headers })

  const key = new Request(
    new URL(`/app/v1/ios-release?country=${country}&v=1`, ctx.req.url)
  )
  const cache = typeof caches === 'undefined' ? undefined : caches.default
  const hit = await cache?.match(key).catch(() => undefined)
  if (hit) return hit

  const release = await lookupRelease(country).catch(() => undefined)
  if (!release) return apiError(502, 'ios_release_unavailable', { headers })
  const ttl = release.version ? 1800 : 300
  const response = Response.json(release, {
    headers: { 'Cache-Control': `public, max-age=0, s-maxage=${ttl}` },
  })
  if (cache)
    ctx.executionCtx.waitUntil(
      cache.put(key, response.clone()).catch(() => undefined)
    )
  return response
}
