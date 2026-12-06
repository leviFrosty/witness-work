import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from './types'

/**
 * Baseline transport and content-type hardening for every response ww-api
 * serves, matching `web/host`, `web/maps-frame`, and `web/verify-frame`:
 *
 * - `X-Content-Type-Options: nosniff` on every non-101 response.
 * - `Strict-Transport-Security: max-age=31536000; includeSubDomains` on every
 *   HTTPS response (omitted on plain HTTP so local `wrangler dev` stays clean).
 * - `101` WebSocket upgrades are returned untouched.
 * - Responses whose headers are immutable (from upstream `fetch` or Durable
 *   Objects) are copied before headers are attached.
 */

export const HSTS_HEADER = 'max-age=31536000; includeSubDomains'
export const NOSNIFF_HEADER = 'nosniff'

const applyHeaders = (headers: Headers, https: boolean): void => {
  headers.set('x-content-type-options', NOSNIFF_HEADER)
  if (https) headers.set('strict-transport-security', HSTS_HEADER)
}

/** `response` with the API's baseline security headers attached. */
export const withSecurityHeaders = (
  response: Response,
  https: boolean
): Response => {
  if (response.status === 101) return response
  try {
    applyHeaders(response.headers, https)
    return response
  } catch {
    const copy = new Response(response.body, response)
    applyHeaders(copy.headers, https)
    return copy
  }
}

/** Security headers middleware; register right after `apexPassthrough()`. */
export const securityHeaders = (): MiddlewareHandler<AppEnv> => async (c, next) => {
  await next()
  const https = new URL(c.req.url).protocol === 'https:'
  const response = withSecurityHeaders(c.res, https)
  if (response !== c.res) {
    // Hono's setter copies the old response's headers onto the new one;
    // clear it first so the copy stands alone.
    c.res = undefined
    c.res = response
  }
}
