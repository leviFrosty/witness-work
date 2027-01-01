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
- **Retired legacy paths**: `POST /notes-import/challenge`, `/notes-import/attest`, and `/notes-import/verify` have been removed and return `426 upgrade_required`. `GET /notes-import/status` remains as a deprecated compatibility route returning `{ available: false, reason: "upgrade_required", capabilities }` (`Cache-Control: no-store`) for v1.42–1.44.1 builds that read attestation capabilities from it.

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

### Android without Google services

The Worker accepts limited Android sessions when `ANDROID_TURNSTILE = "on"` (local development by default). Production and Beta start off. The feature requires the existing accounts database, session, ticket and challenge secrets, and Turnstile configuration. `GET /attestation/v1/status` advertises `capabilities.androidTurnstile: true` when configured. Set `accounts:android-turnstile` to `off` in `NOTES_KV` to pause challenges and session opens, including renewals. A failed KV read also pauses them. Status reports configuration only, and existing sessions continue to refresh.

1. Send `{ accountPub }` to `POST /accounts/v1/android/challenge`. The response includes `siteKey` and a five-minute `challenge` bound to that account key. Only the opaque challenge and public site key go to the verification page.
2. Use Turnstile action `android-session` with the challenge as `cData`. Sign the regular `session/open` envelope carrying `attestation: { provider: "android-turnstile", challenge, token }`. Siteverify must confirm the action, hostname and challenge. The Worker spends the challenge once and applies the shared web sign-up or recovery caps. A quota service outage refuses the open.
3. Use the regular session and refresh tokens. Each renewal needs a fresh security check. The session list and activity identify these sessions by `platform: "android"` and `method: "android-turnstile"`. Internally the stored and signed platform stays `android-turnstile` through refreshes. Such sessions cannot approve sign-ins or send a handoff. As for web recovery, a fresh signed open starts a five-minute window for enrolling a passkey and other step-up actions. Renewals and refreshes never extend that window. Afterwards sensitive actions require a verified passkey assertion. Account key changes still require a day-old session.

Turnstile mitigates automated sign-ups. It proves neither device integrity nor the installed APK’s identity. Only the existing Play Integrity path can establish an attested Android session. A restricted client can always request the limited path directly, regardless of its installer or access to Play services.

## Building Routes on Account Sessions (`src/accounts/auth.ts`)

- `requireAccount(options?)`: Hono middleware setting `c.var.account = { accountId, sessionId, platform, keyEpoch?, capabilities? }` (read via `accountOf(c)`).
  - `{ requireActive: true }`: refuses suspended accounts (`403 suspended`, D1 read cached 30 s per isolate).
  - `{ requireLiveSession: true }`: uncached D1 check (`liveSessionKeyEpoch`) refusing ended sessions (`401 unauthorized`) and pre-rekey tokens (`401 unauthorized`, `reason: "key_changed"`). Use on security surfaces (`GET /sessions`, `POST /sessions/revoke`, `GET /activity`, `GET /account`, `GET /account/export`, `DELETE /account`, `POST /live/ticket`, `handoff/open|send`, phone-side `approval/*` ops — `claim`, `send`, phone `status`/`cancel` — passkey routes, `account/rekey`, `account/key-history`), writes of re-sealable data (`sync/put`, `sync/delete`, `sync/changes/reseal`, `sync/photos/put|delete`, `backup/put|delete`), and sensitive Buddies owner ops (`BUDDIES_LIVE_SESSION_OPS`: `inbox/delete`, `device/register`, `slot/remove`, `blob/delete`, `inbox/live`). Omit on hot paths and `DELETE /sessions/current`.
- `authenticateAccount(c, options?)`: imperative form when a route orders its own gates or customizes error shapes.
- `bearerOrLegacy(c, { bearer, legacy }, options?)` (and `accountCall` in `src/accounts/signed.ts`): `Authorization` header always enforces bearer (`401` on bad token, never falls back); without it, runs `legacy` while `auth:legacy` is on, else `426 upgrade_required`.
- `isLegacyAuthEnabled(env)` / `refuseLegacyAuth(env)` (`src/accounts/legacySwitch.ts`): for legacy-only paths.
- **OpenAPI**: declare `security: [{ bearerAuth: [] }]` in the route's `openapi.ts`.
- **Tests**: `createHarness()` enables sessions by default; use `openTestSession()` (`src/test/accounts.ts`) and `requestJson()`.
