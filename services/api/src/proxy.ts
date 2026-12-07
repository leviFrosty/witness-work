import type { AppContext, Environment } from './types';
import { HERE_API, HTTP_STATUS } from './config';
import { ContentfulStatusCode } from 'hono/utils/http-status';
import { Sentry, captureFailure } from './sentry';
import { apiError, apiErrorBody, retryAfterHeaders } from './errors';
import { cachedKvGet } from './kvCache';
import { authenticateAccount } from './accounts/auth';
import { bytesToHex, sha256Bytes } from './crypto';

/** HERE didn't say how long to wait: a minute for 429, half that for 503. */
const DEFAULT_RETRY_AFTER_SECONDS: Partial<Record<number, number>> = {
  429: 60,
  503: 30,
};

/**
 * Optional KV gate to require a live Bearer account session on `/geocode`,
 * `/autocomplete`, `/places/v1/search`, and `/places/v1/reverse-geocode`.
 * Defaults to off so existing production app builds stay 100% compatible until
 * `minAppVersion` advances past clients that attach Bearer auth.
 */
export const PLACES_REQUIRE_AUTH_KEY = 'places:require-auth';
const AUTH_ON = new Set(['true', 'on']);

const ALLOWED_PROXY_PARAMS = new Set([
  'q',
  'qq',
  'limit',
  'in',
  'at',
  'lang',
  'types',
]);
const MAX_QUERY_LEN = 200;
const MAX_AUX_PARAM_LEN = 128;
const MAX_LIMIT = 10;
const GEOCODE_CACHE_SECONDS = 30 * 24 * 60 * 60;
const SENTRY_OUTAGE_COOLDOWN_MS = 60_000;
let lastHereSentryWarningAt = 0;

/** Returns a 401/403 refusal when `places:require-auth` is on and caller has no active session. */
export async function refuseUnauthenticatedPlaces(
  context: AppContext
): Promise<Response | null> {
  const kv = context.env.NOTES_KV;
  if (!kv) return null;
  let flag: string | null = null;
  try {
    flag = await cachedKvGet(kv, PLACES_REQUIRE_AUTH_KEY, {
      env: context.env as Partial<Pick<Environment, 'APP_ATTEST_ENVIRONMENT'>>,
    });
  } catch {
    return null;
  }
  if (!flag || !AUTH_ON.has(flag.trim().toLowerCase())) return null;
  const auth = await authenticateAccount(context, { requireActive: false });
  return auth.ok ? null : auth.response;
}

/** Our code for a HERE error status; the status itself passes through. */
const hereErrorCode = (status: number): string => {
  if (status === 400) return 'bad_request';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  return 'upstream_error';
};

/** HERE's own `Retry-After` in whole seconds, when it sent one. */
const upstreamRetryAfter = (response: Response): number | undefined => {
  const header = response.headers.get('Retry-After');
  if (header == null) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(header);
  return Number.isNaN(date)
    ? undefined
    : Math.max(1, Math.ceil((date - Date.now()) / 1000));
};

/**
 * HERE's error body with the shared envelope on top, so nothing an older build
 * might read goes missing. 429 and 503 carry `Retry-After`.
 */
const hereErrorResponse = (
  context: AppContext,
  upstream: Response,
  body: unknown
): Response => {
  const status = upstream.status;
  const retryAfter =
    status === 429 || status === 503
      ? (upstreamRetryAfter(upstream) ?? DEFAULT_RETRY_AFTER_SECONDS[status])
      : undefined;
  const extras =
    body != null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  return context.json(
    apiErrorBody(hereErrorCode(status), { retryAfter, extras }),
    status as ContentfulStatusCode,
    retryAfterHeaders(retryAfter)
  );
};

/**
 * Allowlists and bounds HERE query parameters so open proxies cannot be abused
 * with arbitrary HERE SKUs, huge `limit` values, or oversized queries.
 */
function validateAndFilterQueryParameters(
  requestUrl: string
): { ok: true; params: URLSearchParams } | { ok: false; field: string } {
  const raw = new URL(requestUrl).searchParams;
  const filtered = new URLSearchParams();
  for (const [key, value] of raw.entries()) {
    if (key.toLowerCase() === HERE_API.API_KEY_PARAM.toLowerCase()) continue;
    if (!ALLOWED_PROXY_PARAMS.has(key)) return { ok: false, field: key };
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (key === 'q' || key === 'qq') {
      if (trimmed.length > MAX_QUERY_LEN) return { ok: false, field: key };
      filtered.set(key, trimmed);
    } else if (key === 'limit') {
      const n = Number(trimmed);
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT)
        return { ok: false, field: 'limit' };
      filtered.set('limit', String(n));
    } else {
      if (trimmed.length > MAX_AUX_PARAM_LEN) return { ok: false, field: key };
      filtered.set(key, trimmed);
    }
  }
  if (!filtered.has('q') && !filtered.has('qq')) {
    return { ok: false, field: 'q' };
  }
  return { ok: true, params: filtered };
}

function sanitizeAndInjectApiKey(params: URLSearchParams, apiKey: string): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(HERE_API.API_KEY_PARAM);
  next.set(HERE_API.API_KEY_PARAM, apiKey);
  return next;
}

function buildHereApiUrl(baseUrl: string, params: URLSearchParams): string {
  return `${baseUrl}?${params.toString()}`;
}

/**
 * Captured at module evaluation, before Sentry's fetch integration wraps
 * `globalThis.fetch`. The wrapped fetch records each request URL as a span and
 * breadcrumb, and HERE's URL carries both the API key and what the user typed.
 */
const uninstrumentedFetch: typeof fetch = globalThis.fetch.bind(globalThis);

async function fetchFromHereApi(url: string): Promise<Response> {
  return uninstrumentedFetch(url);
}

/** Returns the parsed body, or `undefined` when it is not valid JSON. */
async function parseJsonBody(response: Response): Promise<unknown> {
  const body = await response.text();
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

const edgeCache = (): Cache | null =>
  typeof caches === 'undefined' ? null : caches.default;

const waitUntil = (context: AppContext, promise: Promise<unknown>) => {
  try {
    context.executionCtx.waitUntil(promise);
  } catch {
    void promise;
  }
};

/** Privacy-preserving hashed cache key: user search text never appears in cache URLs. */
async function hashedCacheKey(
  kind: string,
  params: URLSearchParams,
  requestUrl: string
): Promise<string> {
  const entries = [...params.entries()]
    .map(([k, v]) => [k, k === 'q' || k === 'qq' ? v.toLowerCase() : v] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  const canonical = JSON.stringify(entries);
  const hash = bytesToHex(await sha256Bytes(new TextEncoder().encode(canonical)));
  const origin = new URL(requestUrl).origin;
  return `${origin}/__cache/here/${kind}/${hash}`;
}

export async function proxyRequestToHereApi(context: AppContext, hereApiBaseUrl: string) {
  try {
    const authRefusal = await refuseUnauthenticatedPlaces(context);
    if (authRefusal) return authRefusal;

    const validated = validateAndFilterQueryParameters(context.req.url);
    if (!validated.ok) {
      return apiError(HTTP_STATUS.BAD_REQUEST, 'bad_request', {
        extras: { field: validated.field },
      });
    }

    const isGeocode = hereApiBaseUrl === HERE_API.GEOCODE_URL;
    const cache = isGeocode ? edgeCache() : null;
    const cacheKey = cache
      ? await hashedCacheKey('geocode', validated.params, context.req.url)
      : null;

    if (cache && cacheKey) {
      try {
        const hit = await cache.match(cacheKey);
        if (hit) {
          return new Response(await hit.text(), {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            },
          });
        }
      } catch {
        // Cache lookup failure only costs an upstream call.
      }
    }

    const sanitizedParams = sanitizeAndInjectApiKey(validated.params, context.env.HERE_API_KEY);
    const hereApiUrl = buildHereApiUrl(hereApiBaseUrl, sanitizedParams);

    const hereApiResponse = await fetchFromHereApi(hereApiUrl);
    const responseData = await parseJsonBody(hereApiResponse);

    if (responseData === undefined) {
      // HERE sits behind Cloudflare, so its outages surface as plain-text
      // `error code: 52x` pages rather than JSON. Rate-limit warnings per isolate
      // so an upstream outage cannot burn Sentry error quota.
      const now = Date.now();
      if (now - lastHereSentryWarningAt >= SENTRY_OUTAGE_COOLDOWN_MS) {
        lastHereSentryWarningAt = now;
        Sentry.captureMessage('HERE API returned a non-JSON response', {
          level: 'warning',
          fingerprint: ['here-api-non-json-response'],
          tags: { 'here_api.status': hereApiResponse.status },
        });
      }

      return apiError(HTTP_STATUS.BAD_GATEWAY, 'upstream_error');
    }

    if (!hereApiResponse.ok) {
      return hereErrorResponse(context, hereApiResponse, responseData);
    }

    if (cache && cacheKey && hereApiResponse.status === 200) {
      const serialized = JSON.stringify(responseData);
      const stored = new Response(serialized, {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': `public, max-age=${GEOCODE_CACHE_SECONDS}`,
        },
      });
      waitUntil(context, cache.put(cacheKey, stored).catch(() => {}));
      return new Response(serialized, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      });
    }

    return context.json(responseData, hereApiResponse.status as ContentfulStatusCode, {
      'Cache-Control': 'no-store',
    });
  } catch (error) {
    // HERE couldn't be reached at all: the same 502 as an outage page.
    captureFailure(error, 'here proxy');
    return apiError(HTTP_STATUS.BAD_GATEWAY, 'upstream_error');
  }
}
