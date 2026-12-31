# Health and status

The app and operators probe the worker for liveness, retired Notes Import attestation capabilities, and paywall social proof. A healthy worker answers `/health` with its build, answers `/notes-import/status` with `{available:false, reason:"upgrade_required", capabilities}` for v1.42–1.44.1 builds, and serves cached App Store ratings once the cron has published a summary.

## Sub-features

- `health` returns `{status:"ok", timestamp, serverTime, versionId, deployedAt}` with `Cache-Control: no-store` and a `Date` header (clients calibrate their clock on it).
- `notes-status` returns `{available:false, reason:"upgrade_required", capabilities:{appAttest:{protocolVersions:[1,2]}}}` with `Cache-Control: no-store`.
- `ratings-empty` returns 503 `{"ok":false,"error":"unavailable","code":"unavailable","retryAfter":3600}` with `no-store` and `Retry-After: 3600` before any sweep.
- `ratings-served` returns the published summary with `s-maxage=21600`.
- `not-found` returns a JSON 404 `not_found` for unknown routes.
- `rate-limit` answers 429 `rate_limited` with `Retry-After: 60` past 60/min from one IP, per route family.

## How to get to it (user POV)

- Older app builds (v1.42–1.44.1) call `GET /notes-import/status` to read attestation capabilities.
- The paywall calls `GET /app-store/ratings` for its rating badge.
- Uptime checks and the app's dev tools call `GET /health`.

## Driving it with verify-ww-api

Preconditions:

- `node scripts/verify/dev.mjs doctor` passes and `URL` is exported.

- **Liveness.** Probe health. Run `curl -si $URL/health`. The body has `"status":"ok"`, a `versionId`, and `serverTime`; the headers have `cache-control: no-store` and `date`.
- **Legacy status.** Run `curl -si $URL/notes-import/status -H "cf-connecting-ip: 198.18.1.1"`. You get 200 with `cache-control: no-store` and `{"available":false,"reason":"upgrade_required","capabilities":{"appAttest":{"protocolVersions":[1,2]}}}`.
- **Ratings before sweep.** Run `curl -si $URL/app-store/ratings` on fresh state. You get 503 with `cache-control: no-store`.
- **Ratings served.** Publish a summary the way the cron would. Run `node scripts/verify/dev.mjs kv put app-store-ratings:summary:v2 '{"complete":true,"averageRating":4.87,"ratingCount":1234,"countryCount":42,"updatedAt":"2026-10-01T00:00:00.000Z"}'`, then repeat the curl. You get 200 with the same JSON and `s-maxage=21600`.
- **Unknown route.** Run `curl -s $URL/nope`. The body is `{"ok":false,"error":"not_found","code":"not_found"}` with status 404.
- **Rate limit.** Run `for i in $(seq 61); do curl -s -o /dev/null -w '%{http_code}\n' -X POST $URL/admin/scribe/reset -H "cf-connecting-ip: 198.18.9.9"; done | sort | uniq -c`. You get 60 × 404 and 1 × 429; the 429 has `retry-after: 60`. `curl -s $URL/notes-import/status -H "cf-connecting-ip: 198.18.9.9"` still answers 200 (its own bucket).
- **Proof.** Run `pnpm test:e2e src/e2e/public.e2e.test.ts`. Vitest reports the health, status, rate-limit, ratings, and 404 tests as passed, and `.verify/artifacts/e2e-public-*.json` holds the exchanges.

## Gotchas

- Once ratings are served, the local Cache API keeps the 200 for 6 h. To see the 503 again, run `down --wipe` and then `up`.
- Crons don't run under `wrangler dev`. Seed `app-store-ratings:summary:v2` instead of waiting for the sweep, and never curl `/cdn-cgi/handler/scheduled`, which reads Apple's App Store pages.
