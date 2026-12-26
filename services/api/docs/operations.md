# Operations & Runbooks — ww-api

Operational reference for deploying, configuring, moderating, and cutting over `services/api`. Bindings, env vars, and KV switch definitions live in [`../wrangler.toml`](../wrangler.toml).

## Environments

| | prod (`ww-proxy`) | beta (`ww-proxy-beta`, `--env beta`) | dev (local `--env dev`, never deployed) |
| --- | --- | --- | --- |
| API URLs | `https://api.witnesswork.app`, `https://ww-proxy.leviwilkerson.com` (never redirect) | `https://api-beta.witnesswork.app` | `http://localhost:8787` (`pnpm dev`), `8790-8799` (verify loop) |
| Clients | App Store / Play app, production web | TestFlight "WitnessWork Beta" (`com.leviwilkerson.jwtimebeta`), web beta | Dev builds (`com.leviwilkerson.jwtimedev`), simulators, local web |
| Web app origin (`WEB_APP_ORIGINS`) | `https://app.witnesswork.app` | `https://beta.app.witnesswork.app` | `http://localhost:8081`, `:8082`, `:19006`, `:4173`, `:5173` |
| Link-page apex | `witnesswork.app` | `beta.witnesswork.app` | none |
| App Attest | `production` | `production` | `development` + dev bypass |
| Data (D1, R2, KV, DO, rate limits) | `ww-accounts`, prod buckets, namespaces `1001-1008` | `ww-accounts-beta`, `*-beta` buckets, own KV, namespaces `3001-3008` | Simulated on disk under `.wrangler/state`, namespaces `2001-2008` |
| Feature fallbacks (Buddies, Cloud Sync, Shared Spaces) | mostly off, `AUTH_LEGACY` on | on, `AUTH_LEGACY` off | on, `AUTH_LEGACY` off |
| Passkey RP ID | `app.witnesswork.app` | `beta.app.witnesswork.app` | `beta.app.witnesswork.app` (native dev borrows it) + `localhost` |

- Android has no Beta app: a beta-profile Android build uses the production package and calls production.
- For real-device dev App Attest tests against a local worker, expose `localhost:8787` via `cloudflared` tunnel or LAN IP (Beta only accepts production App Attest).

### CORS (`src/cors.ts`)

`Origin` must match an entry in `WEB_APP_ORIGINS` byte-for-byte (no wildcards). Unset means no browser is admitted; native apps send no `Origin`.

- Every response to an allowed origin (including 4xx/5xx) sets `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, and `Access-Control-Expose-Headers: ETag, Retry-After, Date, WWW-Authenticate, x-ww-updated-at`. Never `Access-Control-Allow-Credentials`.
- Preflights (`OPTIONS` + `Access-Control-Request-Method`) are answered before rate limiters, auth, KV, or DOs: `204` (`Access-Control-Max-Age: 7200`, `GET, POST, PUT, DELETE, OPTIONS`) when requested headers are limited to `authorization`, `content-type`, `if-match`, `if-none-match`, `sentry-trace`, `baggage`, `x-ww-*`, `x-buddies-*` — never `x-ww-admin-token`, and `x-ww-dev-bypass` only when `NOTES_IMPORT_DEV_BYPASS_TOKEN` is set (local dev); otherwise `403` with no CORS headers.

## Deploying

Deploys run via `.github/workflows/api-deploy.yml`:
- **Beta**: automatic on every push to `main` touching `services/api`. Re-run manually: `gh workflow run api-deploy.yml -f environment=beta`.
- **Production**: manual or via release script (`../../scripts/release-api.sh` or `gh workflow run api-deploy.yml -f environment=production`).
- The workflow runs typecheck + unit tests, ensures R2 buckets/lifecycle rules, applies D1 migrations, deploys Hot Updater workers (`ww-updates-prod` with prod; `ww-updates-beta` and `ww-updates-dev` with Beta), deploys ww-proxy with `--tag <commit sha>`, uploads Sentry source maps, and checks `/health`'s `versionTag`.
- **Manual deploy fallback**: apply D1 migrations first (`wrangler d1 migrations apply ww-accounts[--beta] [--env beta] --remote`), then run `pnpm run deploy` or `pnpm run deploy:beta` (note: manual deploys don't set `--tag`, so `/health` omits `versionTag` until the next workflow deploy).

## Moderation & Admin Operations

Admin routes require `x-ww-admin-token: $ADMIN_API_TOKEN` (returns `404` without valid token). Tokens are stored in 1Password `Agents` vault as `"ww-api admin token (prod)"` and `"ww-api admin token (beta)"` (locally: `.verify/state.json`).

```bash
# Find an account from a reported buddy inboxId
curl -sX POST "$BASE/admin/accounts/lookup" \
  -H "x-ww-admin-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"inboxId":"<22 chars>"}'

# Suspend (reason: report | automated | appeal | admin) or reinstate ("active")
curl -sX POST "$BASE/admin/accounts/status" \
  -H "x-ww-admin-token: $TOKEN" -H 'content-type: application/json' \
  -d '{"accountId":"<22 chars>","status":"suspended","reason":"report"}'
```

- `/admin/accounts/status` records `account_status_events` and propagates suspension to each of the account's inboxes. If `inboxesFailed > 0`, resend the same request.
- Routes checking `requireAccount({ requireActive: true })` and Buddies bearer writer ops see the change immediately in the handling isolate and within 30 s elsewhere.
- **Usage resets**: `pnpm run admin:reset-usage [--beta] <accountId>` resets Scribe AI windows and daily paper pages; pass `--notes-import <meterId>` while `scribe:legacy-notes-import` is on to reset the legacy Notes Import meter.

## Turning Off Backward Compatibility (`auth:legacy`)

Web launch cutover (ADR 0038 §11). Production's `AUTH_LEGACY` var stays `"on"`; KV `auth:legacy = "off"` refuses pre-session signed envelopes and `account/register` with `426 upgrade_required` (Beta and dev already default `"off"`). One exception outlives the switch: the iOS Notification Service Extension's owner-signed `inbox/sync` with `x-buddies-client: notification-service` for inboxes with a confirmed `owner_account` link.

Pick `X.Y.Z` as the first version that opens sessions **and** sends `x-buddies-client: notification-service` from its NSE. Run in order (each step takes up to 60 s to propagate):

```bash
# 1. Raise the app-wide floor so apps show Update Required before hitting 426
wrangler kv key put --binding NOTES_KV app:min-version '{"minVersion":"X.Y.Z"}'
# 2. Raise Notes Import's floor (pre-session builds read this, not app:min-version)
wrangler kv key put --binding NOTES_KV notes-import:min-version '{"minVersion":"X.Y.Z"}'
# 3. Refuse pre-session auth (426 upgrade_required)
wrangler kv key put --binding NOTES_KV auth:legacy off
```

Add `--env beta` for Beta (step 3 is already off via var). **Rollback** in reverse order: delete `auth:legacy` (restores `AUTH_LEGACY` var; use `put auth:legacy on --env beta` on Beta), then restore or delete `app:min-version` and `notes-import:min-version`.

## Secrets & Rotation

Secrets are per Worker and set by hand (`wrangler secret put <NAME> [--env beta]`). Copies live in 1Password `Agents` vault (`"… (prod)"` / `"… (beta)"`). Never reuse a secret across environments or purposes, and never reuse `NOTES_IMPORT_DEV_BYPASS_TOKEN` (local `.dev.vars` only).

### `ACCOUNT_TOKEN_SECRET` rotation
```bash
# 1. Copy current value into verify-only slot (keeps 15m JWTs and existing refresh token MACs valid)
wrangler secret put ACCOUNT_TOKEN_SECRET_PREVIOUS [--env beta]
# 2. Set new signing secret
openssl rand -base64 32 | wrangler secret put ACCOUNT_TOKEN_SECRET [--env beta]
# 3. Delete previous slot after 90 days (routine) or IMMEDIATELY (leak — forces re-attestation)
wrangler secret delete ACCOUNT_TOKEN_SECRET_PREVIOUS [--env beta]
```

### Other signing secrets (no previous slot)
- `LIVE_TICKET_SECRET` (`openssl rand -base64 32`): browser WebSocket tickets. Rotating fails tickets minted in the last 30 s once; clients mint a new one. Must differ from `ACCOUNT_TOKEN_SECRET*` and be ≥ 32 chars.
- `PASSKEY_CHALLENGE_SECRET` and `ACCOUNT_TICKET_SECRET` (`openssl rand -base64 32` each): passkey challenges (≤ 10 min) and session tickets (≤ 2 min). Rotating `ACCOUNT_TICKET_SECRET` also resets IP/ASN rate counters.

### Push credentials (Buddies)
- **APNs**: `APNS_KEY_ID` (10-char key id) and `APNS_PRIVATE_KEY` (`< AuthKey_XXXXXXXXXX.p8`). `APPLE_TEAM_ID` is issuer, `IOS_BUNDLE_ID` default topic.
- **FCM**: `FCM_SERVICE_ACCOUNT_JSON` (`jq -c . buddies-fcm-sender.json | wrangler secret put FCM_SERVICE_ACCOUNT_JSON [--env beta]`) for `buddies-fcm-sender@turing-striker-403102` (custom role `fcmSender` with only `cloudmessaging.messages.create`). 1Password Agents vault: `"Buddies FCM sender service account key (ww-api)"`.
- Missing APNs or FCM secrets skip that service's pushes (logged once per isolate) without breaking the relay.

## Third-Party Integrations

### RevenueCat webhooks & Supporter status
- Webhook secret per worker: `openssl rand -hex 32` → save in 1Password Agents vault (`"ww-api RevenueCat webhook secret (prod)"` / `"(beta)"`) → `wrangler secret put REVENUECAT_WEBHOOK_AUTHORIZATION [--env beta]`.
- In RevenueCat Dashboard → Integrations → Webhooks, set Authorization header to `Bearer <secret>` (leave HMAC signing off; "Send test event" returns `200`, `customers: 0`):

| Worker | RevenueCat project | Webhook URL | Environment |
| --- | --- | --- | --- |
| prod | **WitnessWork** (`4c282809`, key `"ww-proxy"`) | `https://ww-proxy.leviwilkerson.com/revenuecat/v1/webhook` | Both |
| beta | **WitnessWork** (`4c282809`, second integration) | `https://api-beta.witnesswork.app/revenuecat/v1/webhook` | Both (**not yet created** — until created, Beta learns changes only on next read) |

- Old dev integration in **WitnessWork Dev** (`67824560`) pointed at removed `ww-proxy-dev` and can be deleted if still present.
- `REVENUECAT_COUNT_WEB_SANDBOX = "true"` is set only in Beta and dev (Beta web sells via Stripe sandbox); `src/environments.test.ts` fails if prod sets it.
- Local e2e testing uses `REVENUECAT_API_URL=http://127.0.0.1:18790 node scripts/verify/dev.mjs up` (local dev only; Beta/prod ignore it).

### Cloudflare Turnstile (Web sign-up & recovery)
- Managed widget runs only inside the Turnstile frame (`../../docs/web-turnstile.md`): hostname `verify.witnesswork.app` (prod) or `verify-beta.witnesswork.app` (Beta).
- Put site key in `TURNSTILE_SITE_KEY`, bare hostname in `TURNSTILE_HOSTNAMES`, and secret in `TURNSTILE_SECRET_KEY`. **Beta has no Turnstile widget yet**, so web sign-up/recovery return `disabled` until configured.
- **Local dev** defaults to Cloudflare's always-pass test keys (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`). Override with `TURNSTILE_SECRET_KEY=2x0000000000000000000000000000000AA` (always fail) or `3x…` (already spent) when testing failures.
- **Beta QA bypass**: `[env.beta.vars]` sets `TURNSTILE_QA_BYPASS = "on"` and secret `TURNSTILE_QA_BYPASS_TOKEN` (1Password Agents vault: `"ww-api Turnstile QA bypass token (beta)"`). Passed in the JSON body as `turnstileToken`, never a header. Prod has no switch (`src/environments.test.ts` pins it).

### Sentry source maps, sampling & redaction
- **Source maps**: `release: SENTRY_RELEASE` (git commit SHA). `pnpm run deploy` / `deploy:beta` and CI build with `--outdir dist` and run `pnpm run sentry:sourcemaps` (`.sentryclirc`: org `levi-wilkerson`, project `ww-proxy`). Requires `SENTRY_AUTH_TOKEN` with `project:releases` scope (CI repo secret; locally export or put in `~/.sentryclirc`). `wrangler.toml` also sets `upload_source_maps = true` for Cloudflare stack traces.
- **Trace sampling**: 100% on local dev, Notes Import, and `/attestation/v1/*` (except status); 10% on prod/Beta routine routes (`/geocode`, `/autocomplete`, `/health`, status); 0% on contact link pages (`/c`, `/c/:payload`, `/contacts`).
- **Redaction (`src/sentry.ts`)**: `ALLOWED_HEADERS` keeps only `content-type` and `content-length`. `SECRET_QUERY_PARAMETERS` redacts `token`, `apiKey`, `q`, `qq`, `at`, `in` (case-insensitive, percent-decoded). `beforeSend` strips Drizzle/D1 `Failed query:`/`params:`/`D1_…:` strings as a backstop behind `captureFailure`.

## R2 Buckets & Lifecycle Rules

Every deploy runs `scripts/r2-lifecycle.mjs` to create missing buckets and enforce lifecycle rules (CI `CLOUDFLARE_API_TOKEN` needs **Workers R2 Storage: Edit**):

| Bucket (add `-beta` for Beta) | Expiry rule | Notes |
| --- | --- | --- |
| `ww-buddy-blobs` | `v1/` 91 days | Backstop; DO alarm deletes at ≤ 90 days |
| `ww-account-backups` | `v1/` 400 days | Each `put` rewrites object, restarting age |
| `ww-account-sync` | `v1/` 400 days | Backstop; DO retention deletes sooner |
| `ww-account-photos` | **None** (multipart abort only) | Live photos are written once; `--check` fails if an expiry rule exists |

```bash
node scripts/r2-lifecycle.mjs <bucket>          # create + set rules
node scripts/r2-lifecycle.mjs <bucket> --check  # read-only verification
```

For local verification of Cloud Sync photo storage limits: `node scripts/verify/dev.mjs up --photo-limit-bytes 2000`.

## Rollout Switches & Pre-Prod Status

All KV switches live in `NOTES_KV` (edge-cached 60 s) and are documented with CLI commands in [`../wrangler.toml`](../wrangler.toml):
- `buddies:enabled`, `buddies:photos`
- `sync:enabled`, `sync:entitlement`, `sync:changes`, `sync:photos`, `sync:platform-sealing`
- `spaces:enabled`, `spaces:maxMembers`, `spaces:guests`
- `accounts:web-signup`, `route-planning:enabled`, `app:min-version`, `auth:legacy`
- Scribe AI switches: see [`scribe-ai-operations.md`](./scribe-ai-operations.md)

**Known pre-production gaps:**
- **Buddies**: turning `auth:legacy` off is required before prod rollout (legacy requests are unattested); the protocol's durable push outbox (6 h retries, outcome history, deferred alerts inside 60 s spacing, `apns-expiration`) is not built yet (currently 1 attempt + 1 retry).
- **Beta integrations**: Beta RevenueCat webhook and Beta Turnstile widget are not yet created.

## App Store Ratings Cron

`GET /app-store/ratings` sums JSON-LD totals from public App Store pages across 175 storefronts (`src/appStoreRatings/storefronts.ts`).
- Hourly cron (`17 * * * *`) sweeps 40 storefronts sequentially into `NOTES_KV` (`app-store-ratings:state:v2`), publishes `app-store-ratings:summary:v2` only after all 175 succeed, then rests 7 days.
- An all-failing batch logs a warning and pauses 24 hours; previous complete summary remains served until replaced.
- Route serves from colo Cache API (`s-maxage` 6 h) with 1 h edge-cached KV read, returning `503 no-store` until the first complete sweep (≥ 5 hourly runs).
