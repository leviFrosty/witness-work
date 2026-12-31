# Agent guide — ww-api (`services/api`)

This folder is the Cloudflare Workers backend for WitnessWork, with its own pnpm workspace and lockfile — run every `pnpm` and `wrangler` command from `services/api`.

**Keep this file lean.** It holds operational rules, guardrails, and hard-won learnings — never feature specs, route tables, or limit catalogs. Read the source of truth instead:
- **Code & comments**: `src/` (authoritative behavior)
- **Endpoints & setup**: [`README.md`](./README.md) and `/docs` (generated from `src/**/openapi.ts`)
- **Bindings, KV switches, vars, secrets**: [`wrangler.toml`](./wrangler.toml) (and [`wrangler-updates.json`](./wrangler-updates.json) for Hot Updater)
- **API runbooks & reference docs**: [`docs/operations.md`](./docs/operations.md) (deploy, moderation, cutover, secrets, integrations, R2, Sentry, ratings), [`docs/scribe-ai-operations.md`](./docs/scribe-ai-operations.md), [`docs/attestation.md`](./docs/attestation.md), [`docs/link-pages.md`](./docs/link-pages.md), [`docs/maps.md`](./docs/maps.md), [`docs/ota-updates.md`](./docs/ota-updates.md)
- **Wire contracts, ADRs & glossary**: `../../docs/*-protocol.md`, `../../docs/adr/`, and [`CONTEXT.md`](./CONTEXT.md)

## Environments

| Env  | Worker          | URLs                                                             | Wrangler flag | Deploys |
| ---- | --------------- | ---------------------------------------------------------------- | ------------- | ------- |
| prod | `ww-proxy`      | `api.witnesswork.app`, `ww-proxy.leviwilkerson.com` (legacy, never redirect) | none | manual workflow / `../../scripts/release-api.sh` |
| beta | `ww-proxy-beta` | `api-beta.witnesswork.app`                                       | `--env beta`  | auto on push to `main` touching `services/api` |
| dev  | none deployed   | `http://localhost:8787` (`pnpm dev`) or `8790-8799` (verify loop) | `--env dev`   | never |

- **Isolation**: Beta has completely separate KV, D1, R2, Durable Objects, rate limiters, and secrets; `--env beta` is the boundary. Android has no Beta app (beta-profile Android builds talk to prod).
- **Local dev**: Bindings are simulated on disk under `.wrangler/state` — never run `wrangler dev --remote`.
- **Wrangler inheritance gotcha**: `vars`, `kv_namespaces`, `ratelimits`, and `migrations` are **not** inherited by `[env.beta]` / `[env.dev]`. Keep all three in sync (`src/environments.test.ts` enforces parity). `routes` **are** inherited, so `[env.dev]` must keep `routes = []`.
- **DO migrations**: Append new Durable Object classes to the end of every migration list; never renumber `[[env.beta.migrations]]` or `[[env.dev.migrations]]` (`src/durableObjectMigrations.test.ts` pins them; dev intentionally diverges from v10+ to match local state).
- **Deploys**: Prefer `.github/workflows/api-deploy.yml`. If deploying by hand, apply D1 migrations first and use `pnpm run deploy` / `deploy:beta` (not raw `wrangler deploy`) so R2 lifecycle rules and Sentry source maps run. Hot Updater workers live separately in `wrangler-updates.json` (`docs/ota-updates.md`).
- **Environment gates**: Dev bypass (`NOTES_IMPORT_DEV_BYPASS_TOKEN`), dev App Attest, `REVENUECAT_API_URL`, `http://localhost` `MAPKIT_JS_ORIGINS`, and Turnstile test keys are strictly local-dev only. `TURNSTILE_QA_BYPASS` and `REVENUECAT_COUNT_WEB_SANDBOX` are Beta/dev only, never prod.
- **Secrets**: Set per Worker via `wrangler secret put` (`--env beta` for Beta); copies live in 1Password's `Agents` vault. Never share secrets across envs or across purposes (`ACCOUNT_TOKEN_SECRET`, `LIVE_TICKET_SECRET`, `PASSKEY_CHALLENGE_SECRET`, `ACCOUNT_TICKET_SECRET`, `ADMIN_API_TOKEN`, dev bypass). During routine `ACCOUNT_TOKEN_SECRET` rotation, keep the old value in `ACCOUNT_TOKEN_SECRET_PREVIOUS` for up to 90 days (delete immediately after a leak).

## Auth, Identity & Compatibility

- **Accounts are the source of truth** (ADR 0027): Authenticate new user-scoped routes with `requireAccount()` (`Authorization: Bearer`, attested once at session open). Never trust client-sent install, RevenueCat, or inbox IDs, and don't add per-request attestation or custom signed envelopes.
- **Use `requireLiveSession` selectively**: Access tokens last 15 min without DB checks. Add `{ requireLiveSession: true }` on security-sensitive surfaces (sessions, activity, passkeys, handoff open/send, rekey) and writes of re-sealable data so revocation and key changes bite immediately; leave it off hot paths and `DELETE /sessions/current`.
- **Notify Cloud Sync when ending sessions**: Any route that signs out, revokes, or replaces a session must call `noteSessionsEnded` (`src/accounts/sync.ts`) so the Cloud Sync DO rejects ended sessions without a D1 read.
- **Backward compatibility (prod serves older apps)**:
  - Never rename a shipped attestation purpose (`src/attestation/purposes.ts`) or change a passkey RP ID once passkeys exist.
  - Keep short universal-link paths (`/c`, `/b`, `/h`) routed and in the AASA permanently (iOS evaluates the AASA before hitting the Worker, so redirects break existing links).
  - When renaming a shipped field, accept both names and document only the new one.
  - Legacy cutover switch (`auth:legacy`) must fail closed on KV errors so old paths never reopen during a KV outage.

## API Design & OpenAPI

- **Readable, standard REST**: This repo and `/docs` are public — cryptic names buy zero security. Use full camelCase names (`payload`, `signature`, units in names/descriptions) and standard HTTP semantics. Use `POST /{op}` only where IDs must stay out of URLs.
- **Shared error envelope**: Always return `{ ok: false, error, code }` (`src/errors.ts`), include `Retry-After` + `retryAfter` on 429/503 (except hard quotas), and send `WWW-Authenticate: Bearer error="invalid_token"` on 401.
- **CORS**: Exact origin allowlist (`WEB_APP_ORIGINS`, never wildcards or `Access-Control-Allow-Credentials`); preflights must be answered before rate limiters, auth, KV, or DOs.
- **OpenAPI in the same PR**: Every route requires `describeRoute(...)` in its sibling `openapi.ts` (`src/openapi/openapi.test.ts` fails on undocumented routes). Schemas are docs-only, not runtime validators, so update them whenever a contract changes.
- **Reusable senders**: Build new push notifications on feature-neutral `sendApnsNotifications` (`src/apns.ts`) and `sendFcmNotifications` (`src/fcm.ts`), not on `src/buddies/push.ts`.

## Privacy & Observability

- **Zero-PII logging**: Never log or report user content (notes, messages, tool args/results, addresses, coordinates), tokens, keys, account/session/slot/inbox/space/invite/link IDs, device labels, or raw AI/upstream error bodies.
- **Sentry hygiene**:
  - `ALLOWED_HEADERS` in `src/sentry.ts` is a strict allowlist (`content-type`, `content-length`); don't widen it lightly.
  - Wrap D1/DO errors with `captureFailure` / `captureOperationFailure` instead of raw `Sentry.captureException` (Drizzle and SQLite quote query parameters in error strings).
  - Use the **pre-Sentry `fetch`** for outbound calls whose URLs contain secrets, IDs, or coordinates (APNs device tokens, RevenueCat app user IDs, HERE Routing waypoints, PostHog).
  - Never put credentials or user data in query strings; if unavoidable, add the param to `SECRET_QUERY_PARAMETERS` in `src/sentry.ts`.
  - Keep contact link pages (`/c`, `/contacts`) untraced and served with `Cache-Control: no-store, no-transform` so Cloudflare never injects beacons.
- **Cloudflare logs & `wrangler tail`**: Invocation logs and Workers traces stay off on deployed workers (`src/environments.test.ts` pins this). Because `wrangler tail` still exposes all request headers — **including Worker→DO forwarded headers** — never put raw tokens or IDs in forwarded headers (pass opaque one-use admission IDs or `*-token`/`*-auth` names) and never put access tokens in `Sec-WebSocket-Protocol` (use short-lived encrypted live tickets).
- **Analytics**: Keep `POSTHOG_PROJECT_TOKEN` unset on Beta and dev so test traffic stays out of production dashboards.
- **Non-reversible quota keys**: Name rate-counter DOs (`AccountRateCounter`, `BuddyRegistrationQuota`) with HMACs of IPs/ASNs, never plain SHA-256 (which is reversible over IPv4).

## Platform & Service Learnings

- **Durable Objects & SQLite**:
  - Never break early out of a `for ... of exec()` cursor before `DROP TABLE` (`SQLITE_LOCKED`); read pages in whole chunks.
  - Cloudflare bills dropped SQLite tables until `deleteAll()`, and from compat date `2026-02-24` `deleteAll()` also clears alarms — use `deleteAllThen` (`src/durableObjectStorage.ts`) and re-arm any retry alarm after `deleteAll()`.
  - Hibernated WebSocket `ping`/`pong` auto-responses don't wake a DO, so expire browser sockets from the DO alarm. Under `wrangler dev`, closed sockets linger ~10 s at TCP level after the close frame arrives.
  - Keep `sync/changes/put` a single DO call with zero D1/R2 reads (each D1 read adds ~250 ms p50 / >1 s p95).
  - Never expose raw D1 autoincrement IDs externally (seal per-account like `src/accounts/activityIds.ts`).
  - Never add an age-expiry lifecycle rule to `ww-account-photos` (live photos are written once and never rewritten).
- **Scribe AI / OpenRouter / Azure**:
  - Keep `enable_request_signal` in `wrangler.toml` so client cancels abort upstream model calls.
  - Enforce ZDR allowlist only (`zdr: true`, `data_collection: 'deny'`); never widen providers automatically.
  - Don't send `parallel_tool_calls` (Azure omits it from capabilities, breaking `require_parameters`, yet still makes parallel calls).
  - Always pass hashed `providerUserId` as OpenRouter `user` so one user's provider policy block cannot block the shared API key.
  - Put per-user app context in a **user-role** message (not a second system message) so the shared system prompt + tools prefix caches across users; disable prompt caching (`explicit` mode, no breakpoints) for one-shot image/note reads.
  - Default `reasoningEffort` to `medium` (`low` drops secondary tool calls in multi-action turns); follow-up steps (`step > 0`) downgrade `medium`/`high` to `low`, and the final step (`maxStepsPerTurn - 1`, `toolChoice: 'none'`) disables reasoning (`null`). Silence AI SDK `streamText` `onError` (its default logs provider bodies), and always `await settleStep` before emitting SSE `done`.
  - After changing prompts/instructions, run the app's Scribe evals (`SCRIBE_EVAL_WORKER=services/api pnpm exec vitest run src/features/scribe/evals` from repo root) or the paid territory-notes eval.
- **External API quirks**:
  - App Store ratings: don't use `itunes.apple.com/lookup` (returns 403 to Workers) and don't sweep all 175 storefronts in one run (429s after ~90 sequential pages).
  - Route optimization: use HERE Waypoints Sequence v8 (`findsequence2`, 1 tx/request; Matrix/Tour cost far more).

## Verification & Workflow

- **Local dev vs. agent verification**: `pnpm dev` (`localhost:8787`) belongs to the user. Agents verify via the `verify-ww-api` skill (`node scripts/verify/dev.mjs up`, `doctor`, `pnpm test:e2e`, `pnpm fuzz:buddies` for relay changes, `down` — isolated on `8790-8799`).
- **D1 schema changes**: Edit `src/accounts/schema.ts` → `pnpm db:generate --name <change>` → `wrangler d1 migrations apply ww-accounts-dev --env dev --local` (CI applies Beta/prod).
- **Checks before PR / deploy**:
  ```bash
  pnpm test
  pnpm typecheck
  wrangler deploy --dry-run
  wrangler deploy --env beta --dry-run
  ```
- **Architecture diagram**: If you add, remove, or move a route group, DO, R2 bucket, KV namespace, cron, or external service, update `../../readme.md#architecture` and run `pnpm readme:diagram-link` from the repo root.
