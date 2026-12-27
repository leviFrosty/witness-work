import { HERE_API } from '../config'
import { REVERSE_GEOCODE_LIMITS as LIMITS } from './config'
import {
  HERE_ADDRESS_FIELDS,
  fetchHereItems,
  parseAtParam,
  parseLangParam,
  record,
  roundCoordinate,
  type PlaceSearchAddress,
} from './shared'

/**
 * Reverse geocoding for dropped map pins (web app, and fallback where a device
 * has no native geocoder): HERE Reverse Geocode, one transaction per request,
 * returning only the nearest postal address parts.
 */

export interface ReverseGeocodeQuery {
  lat: number
  lng: number
  lang?: string
}

export type ReverseGeocodeQueryResult =
  | { ok: true; query: ReverseGeocodeQuery }
  | { ok: false; field: 'at' | 'lang' }

export type ReverseGeocodeResult =
  | { kind: 'ok'; address: PlaceSearchAddress | null }
  | { kind: 'bad_request' }
  | { kind: 'rate_limited'; retryAfterSeconds?: number }
  | { kind: 'upstream_error'; status: number | null }

/** Reads `at` and optional `lang`; every other parameter is ignored. */
export const parseReverseGeocodeQuery = (
  params: URLSearchParams
): ReverseGeocodeQueryResult => {
  const at = parseAtParam(params.get('at'))
  if (!at) return { ok: false, field: 'at' }

  const langResult = parseLangParam(params.get('lang'))
  if (!langResult.ok) return { ok: false, field: 'lang' }

  return { ok: true, query: { lat: at.lat, lng: at.lng, lang: langResult.lang } }
}

export const buildReverseGeocodeUrl = (
  query: ReverseGeocodeQuery,
  apiKey: string
): string => {
  const params = new URLSearchParams({
    at: `${roundCoordinate(query.lat, LIMITS.atDecimals)},${roundCoordinate(query.lng, LIMITS.atDecimals)}`,
    limit: '1',
  })
  if (query.lang) params.set('lang', query.lang)
  params.set(HERE_API.API_KEY_PARAM, apiKey)
  return `${HERE_API.REVGEOCODE_URL}?${params.toString()}`
}

const text = (value: unknown, max = 500): string | undefined =>
  typeof value === 'string' && value.trim() && value.length <= max
    ? value.trim()
    : undefined

/** Extracts the postal address parts from one HERE revgeocode item. */
export const toReverseGeocodeAddress = (
  value: unknown
): PlaceSearchAddress | null => {
  const item = record(value)
  const address = record(item?.address)
  const label = text(address?.label)
  if (!label) return null

  const result: PlaceSearchAddress = { label }
  for (const field of HERE_ADDRESS_FIELDS) {
    const fieldValue = text(address?.[field])
    if (fieldValue) result[field] = fieldValue
  }
  return result
}

export const reverseGeocode = async (
  query: ReverseGeocodeQuery,
  apiKey: string,
  fetchImpl: typeof fetch
): Promise<ReverseGeocodeResult> => {
  const result = await fetchHereItems(
    buildReverseGeocodeUrl(query, apiKey),
    LIMITS.hereTimeoutMs,
    fetchImpl
  )
  if (result.kind !== 'ok') return result

  const address =
    result.items
      .map(toReverseGeocodeAddress)
      .find((entry): entry is PlaceSearchAddress => entry != null) ?? null
  return { kind: 'ok', address }
}
