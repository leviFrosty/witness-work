export interface PlaceSearchAddress {
  /** One line, as HERE formats it for the place's country. */
  label: string
  houseNumber?: string
  street?: string
  district?: string
  city?: string
  state?: string
  stateCode?: string
  postalCode?: string
  countryCode?: string
  countryName?: string
}

export const HERE_ADDRESS_FIELDS = [
  'houseNumber',
  'street',
  'district',
  'city',
  'state',
  'stateCode',
  'postalCode',
  'countryCode',
  'countryName',
] as const satisfies readonly (keyof PlaceSearchAddress)[]

const AT = /^(-?\d{1,3}(?:\.\d{1,15})?),(-?\d{1,3}(?:\.\d{1,15})?)$/
const LANG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,3}$/

export const parseAtParam = (
  raw: string | null
): { lat: number; lng: number } | null => {
  const match = AT.exec(raw?.trim() ?? '')
  const lat = Number(match?.[1])
  const lng = Number(match?.[2])
  if (!match || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) return null
  return { lat, lng }
}

export const parseLangParam = (
  raw: string | null
): { ok: true; lang?: string } | { ok: false } => {
  const lang = raw ?? undefined
  if (lang != null && !LANG.test(lang)) return { ok: false }
  return { ok: true, lang }
}

export const roundCoordinate = (value: number, decimals: number): number =>
  Number(value.toFixed(decimals))

export const record = (value: unknown): Record<string, unknown> | null =>
  value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

/** Upstream `Retry-After` in whole seconds, when it sent a number. */
export const retryAfter = (response: Response): number | undefined => {
  const seconds = Number(response.headers.get('Retry-After') ?? NaN)
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.max(1, Math.ceil(seconds))
    : undefined
}

export type HereItemsResult =
  | { kind: 'ok'; items: unknown[] }
  | { kind: 'bad_request' }
  | { kind: 'rate_limited'; retryAfterSeconds?: number }
  | { kind: 'upstream_error'; status: number | null }

export const fetchHereItems = async (
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<HereItemsResult> => {
  let response: Response
  let body: unknown
  try {
    response = await fetchImpl(url, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    const raw = await response.text()
    try {
      body = JSON.parse(raw)
    } catch {
      // HERE sits behind Cloudflare; outages arrive as plain-text pages.
      return { kind: 'upstream_error', status: response.status }
    }
  } catch {
    return { kind: 'upstream_error', status: null }
  }

  if (response.status === 429)
    return { kind: 'rate_limited', retryAfterSeconds: retryAfter(response) }
  if (response.status === 400) return { kind: 'bad_request' }
  const items = record(body)?.items
  if (!response.ok || !Array.isArray(items))
    return { kind: 'upstream_error', status: response.status }
  return { kind: 'ok', items }
}
