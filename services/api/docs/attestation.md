# Attestation & Account Auth Reference

Server-side reference for device attestation (`src/attestation/`, `src/playIntegrity/`) and building routes on account sessions (`src/accounts/auth.ts`). For the wire contract of sessions, see [`../../../docs/accounts-protocol.md`](../../../docs/accounts-protocol.md).

## Device Attestation (`/attestation/v1/*`)

| Route | Purpose |
| --- | --- |
| `POST /attestation/v1/challenge` | One-time challenge (App Attest v1/v2, Play Integrity) |
| `POST /attestation/v1/register` | Bind an App Attest key, or enroll a v2 recovery token |
| `POST /attestation/v1/verify` | Attested no-op for in-app developer tools |
| `GET /attestation/v1/status` | Accepted providers (`capabilities.playIntegrity` once configured) |

- **Purposes**: Every App Attest v2 / Play Integrity assertion signs a `purpose` registered in `ATTESTATION_PURPOSES` (`src/attestation/purposes.ts`). **Never rename a shipped purpose.** (`attestation-verify` also accepts legacy `notes-import-verify`; `account-session` opens sessions.)
- **Protecting a non-user-scoped route**: Register a purpose, recompute `contentHash`/`requestHash` from the payload and reject mismatches, then call `requireAttestation(ctx, body, purpose)` (`src/attestation/http.ts`; App Attest v2 or Play Integrity, never v1) — or `verifyAttestation` for custom error formatting. User-scoped routes should use account bearer sessions instead of per-request attestation.
- **Deprecated paths**: `POST /notes-import/challenge`, `/notes-import/attest`, and `/notes-import/verify` delegate to the same handlers with `Deprecation: @1792022400` (2026-10-15), `Link: </attestation/v1/…>; rel="successor-version"`, `notes-import` rate-limit bucket, and log `deprecated path: <old> -> <new>`. Remove only after `minAppVersion` supersedes them and those logs stop.

### App Attest Bundle IDs

Each environment pins its bundle ID: prod `com.leviwilkerson.jwtime`, Beta `com.leviwilkerson.jwtimebeta` (Apple `production` App Attest), local dev `com.leviwilkerson.jwtimedev` (`development` App Attest).

Prod temporarily keeps `IOS_ADDITIONAL_BUNDLE_IDS = com.leviwilkerson.jwtimebeta` for older Beta builds that predate the Beta API; remove once no such builds remain. Each attested key binds to the matched `<APPLE_TEAM_ID>.<bundleId>` in `AppAttestIdentity` (pre-binding keys default to `IOS_BUNDLE_ID`), and removing a bundle ID fails its bound keys closed.

### Android Play Integrity (ADR 0017)

Opt-in via `attestationProvider: "play-integrity"`. Challenges live in the `PLAY_INTEGRITY_CHALLENGES` DO (migration `v4`), never `AppAttestIdentity`. Verification decodes via Google's `decodeIntegrityToken` and requires request binding, `PLAY_RECOGNIZED`, and `MEETS_DEVICE_INTEGRITY` (licensing not required).

| Setting | Kind | Value |
| --- | --- | --- |
| `ANDROID_PACKAGE_NAME` | var | `com.leviwilkerson.jwtime` |
| `PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER` | var | Google Cloud project number (not ID) |
| `PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON` | secret | Service-account JSON key |
| `ANDROID_CERT_SHA256_DIGESTS` | var (optional) | Base64url SHA-256 of Play app-signing cert |
| `PLAY_INTEGRITY_REQUIRED_DEVICE_VERDICT` | var (optional) | `MEETS_DEVICE_INTEGRITY` (default), `MEETS_BASIC_INTEGRITY`, `MEETS_STRONG_INTEGRITY` (basic/strong need Play Console opt-in) |

- Enabled (and advertised in `capabilities.playIntegrity`) only when the first three settings are present.
- **Key rotation**: create a new JSON key in the linked Cloud project, run `wrangler secret put PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON < key.json` (plus `--env beta` if configured), then delete the downloaded file.
- **Testing & limits**: Dev builds (`com.leviwilkerson.jwtimedev`) and emulators fail Play Integrity — test real tokens on a Play internal-testing build of `com.leviwilkerson.jwtime`, or use dev bypass locally. Failure reasons: `device_integrity_failed`, `app_not_recognized`, `integrity_token_invalid`, `integrity_unavailable` (reported to Sentry), or challenge errors. Default Google quota is 10,000 decodes/day.

## Building Routes on Account Sessions (`src/accounts/auth.ts`)

- `requireAccount(options?)`: Hono middleware setting `c.var.account = { accountId, sessionId, platform }` (read via `accountOf(c)`).
  - `{ requireActive: true }`: refuses suspended accounts (`403 suspended`, D1 read cached 30 s per isolate).
  - `{ requireLiveSession: true }`: uncached D1 check (`liveSessionKeyEpoch`) refusing ended sessions (`401 unauthorized`) and pre-rekey tokens (`401 unauthorized`, `reason: "key_changed"`). Use on security surfaces (`GET /sessions`, `POST /sessions/revoke`, `GET /activity`, `GET /account`, `handoff/open|send`, passkey routes, `account/rekey`, `account/key-history`) and writes of re-sealable data (`sync/put`, `sync/delete`, `sync/photos/put|delete`, `backup/put|delete`). Omit on hot paths and `DELETE /sessions/current`.
- `authenticateAccount(c, options?)`: imperative form when a route orders its own gates or customizes error shapes.
- `bearerOrLegacy(c, { bearer, legacy }, options?)` (and `accountCall` in `src/accounts/signed.ts`): `Authorization` header always enforces bearer (`401` on bad token, never falls back); without it, runs `legacy` while `auth:legacy` is on, else `426 upgrade_required`.
- `isLegacyAuthEnabled(env)` / `refuseLegacyAuth(env)` (`src/accounts/legacySwitch.ts`): for legacy-only paths.
- **OpenAPI**: declare `security: [{ bearerAuth: [] }]` in the route's `openapi.ts`.
- **Tests**: `createHarness()` enables sessions by default; use `openTestSession()` (`src/test/accounts.ts`) and `requestJson()`.

## Status Caching (`GET /notes-import/status`)

- Public response is cached per isolate for 30 s (`Cache-Control: no-store` prevents CDN/browser caching); degraded fail-open responses without limits are not cached. Enforcement routes always bypass this cache.
- OpenRouter metadata probe has a 2 s deadline (headers + body) and caches `{ healthy, checkedAt }` in `NOTES_KV` `notes-import:provider-health` for 5 min (fresh 60 s; stale entries serve immediately while `waitUntil` re-probes).
