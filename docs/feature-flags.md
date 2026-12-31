# Feature flags

Use `useFeatureFlag('shared-cars')` from `@/lib/featureFlags` to control feature
visibility. Add future keys to the `FeatureFlag` string union for type-checked
call sites. The app root mounts `useInitializeFeatureFlags()` once; consumers
read a shared Zustand store without making their own flag requests.

Flags fail closed until a fresh online response explicitly returns boolean
`true`. Offline state, loading, missing configuration, unknown flags, and provider
failures all hide the feature. Foregrounding and reconnecting refresh the flags;
effect cleanup ignores responses from a previous connection. SDK disk caches are
never used as a fallback. Analytics and flags share the configured provider
client, but neither calls the other's API.

**Default-on flags** (`DEFAULT_ON_FLAGS` in `src/lib/featureFlags.ts`) invert
that: `useFeatureFlag` returns `true` unless a loaded response for the current
identity returns `false`. Idle, offline, loading, failed loads, a missing flag
and an identity whose values haven't loaded all leave the feature on. Use them
for shipped features where the flag is an off switch for a rollback, not a
gate. Turning one off reaches only devices that load flags, so the backend
keeps its own kill switch. `useFeatureFlagValue` is unchanged (it still returns
`undefined` until values load).

**GDPR gate** (`isBlockedByGdpr` in `src/lib/featureFlags.ts`): when
`dataProtectionMode` is on and `analyticsEnabled` is off, flag polling stops and
any loaded flags and payloads are cleared (`status: 'idle'`). Turning analytics
back on or leaving Data Protection Mode resumes flag loading immediately.
Default-on flags stay enabled while polling is blocked; fail-closed flags stay
off.

Scribe AI uses the `scribe-ai` flag, default on (create it in PostHog only to
turn Scribe AI off for some or all users; set it to `false`).
`useScribeOffered()` (`@/hooks/useScribeEnabled`) reads
`useFeatureFlag('scribe-ai')`, and `useScribeEnabled()` checks both
`useScribeOffered()` and the user's `scribeAiEnabled` preference. Together they
gate every entry point, the Supporter benefits' Scribe AI perk, the startup
status check, attestation preparation and the Tools section's probes. ww-api's
`scribe:enabled` is the real kill switch: `GET /scribe/v1/status` returning
`enabled: false` hides Scribe AI even with the flag on
(`docs/scribe-ai-protocol.md`). Dev builds: `__WW_DEV__.setFlag('scribe-ai', false)`.

Scribe AI replaced Notes Import, so the app no longer reads the `notes-import`
and `notes-import-android` flags; archive them in PostHog once no supported app
version reads them.

Buddies no longer reads a flag: it's on wherever the device has an account
key (`useBuddiesEnabled()`), so a browser blocking PostHog still gets it. Keep
the `buddies` flag in PostHog on at 100% until no supported app version reads
it, because older versions hide Buddies when it's off. The relay enforces its
own kill switch (`buddies:enabled`); see `docs/buddies-protocol.md`.

Shared Cars uses the `shared-cars` flag (create it in PostHog before rollout;
it starts off). It gates the background runtime (`SharedCarsRuntime`), which
also waits for Buddies to be running, since Shared Cars builds on the Buddies
root seed and inbox, and syncs only while an account session exists. The
server's own kill switch is `spaces:enabled`; while it's off every op but
`leave`, `member/remove` and `delete` answers `disabled`, and the app backs off
(see `docs/shared-cars-protocol.md`). Dev builds:
`__WW_DEV__.setFlag('shared-cars', true)`.

Territories has no app flag: since 1.47.0 the Territories tab is always there,
and on iOS and Android (`territorySharing`) the sharing runtime
(`TerritoriesRuntime`) runs whenever Buddies is running and an account session
exists, like Shared Cars. The server's switches still turn sharing off:
`spaces:enabled` and, for guest links alone, `spaces:guests` (see
`docs/territories-protocol.md`). The PostHog `territories` flag only matters to
Beta builds from before 1.47.0.

## Targeting one app variant

The app sends its variant (`production`, `beta`, `development`) with every
flag request as the person property `app_variant`
(`setPersonPropertiesForFlags` in `src/lib/posthogClient.ts`). No person
profile is stored; PostHog evaluates the flag with it. To turn a flag on for the
Beta app only, give it one release condition: person property `app_variant`
equals `beta`, rolled out to 100%. Builds released before this change don't
send it, so they don't match.

## Announcements

The `announcement` flag posts a notice to the Home notifications tray without a
release, for news that can't wait (an outage, a correction). While the flag is
on, its JSON payload becomes one tray item, which bumps the bell's unread count:

```json
{
  "id": "android-us-2026-10",
  "tone": "error",
  "title": { "en": "Android isn't available in the US yet" },
  "body": { "en": "Sorry for the confusion. We'll let you know when it is." },
  "platforms": ["ios", "android"],
  "link": { "url": "https://…", "label": { "en": "Learn more" } }
}
```

- `id` and `title` are required. A dismissal is remembered per `id`, so change
  the `id` to show a new announcement to people who dismissed the last one.
- `tone`: `error` (red), `warn` (amber), or `accent` (default).
- Text is a string, or an object keyed by language (`es`) or locale (`pt-br`)
  with `en` as the fallback. Translate it yourself; the app has no strings for
  it.
- `platforms` (`ios`, `android`, `web`) limits where it shows; omit it for all
  platforms.
- `link` adds a button; only `https` URLs are used.
- Target people with the flag's release conditions. Turning the flag off
  removes the item on the next flag refresh (launch, or returning to the app
  after 6 hours, `FLAG_RELOAD_INTERVAL_MS` in `src/lib/featureFlags.ts`).
- Dev builds: `__WW_DEV__.setFlag('announcement', true)` and
  `__WW_DEV__.setFlagPayload('announcement', {…})` preview one locally.

The payload is parsed by `parseAnnouncement`
(`src/features/notifications/lib/announcement.ts`); a malformed payload shows
nothing.

PostHog SDK reference: https://posthog.com/docs/libraries/react-native#feature-flags
