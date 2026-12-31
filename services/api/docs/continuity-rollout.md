# Post-quantum migration continuity controls (`services/api/src/continuity`)

Reference documentation for the backend post-quantum migration (`migrationVersion = 2`)
operational rollout controls, durable D1 ledger, server-side observation API,
atomic incident auto-pause with durable alert delivery state, and sanitized
aggregate admin dashboard.

## Default state & module exports

Rollout starts **disabled (default DENY)** in every environment. The isolated
HTTP probe routes (`POST /accounts/v1/continuity/probe/{put,get,delete,report}`)
are mounted under `/accounts/v1` but stay disabled (`503 disabled`) in every
environment—including development and Beta—unless `CONTINUITY_PROBE_ROUTES_ENABLED="true"`
and `ACCOUNTS_DB` is bound. No other user-facing continuity routes are mounted.

### Isolated HTTP probe routes (`services/api/src/continuity/probeRoute.ts`)

- Mounted at `POST /accounts/v1/continuity/probe/put`,
  `POST /accounts/v1/continuity/probe/get`,
  `POST /accounts/v1/continuity/probe/delete`, and
  `POST /accounts/v1/continuity/probe/report` only.
- Live committed v2 bearer sessions only (`authenticateAccount(c, { requireLiveSession: true })`),
  preserving `426 upgrade_required` for obsolete sessions below a committed
  proof minimum and `401 unauthorized` for uncommitted v1 sessions or
  uncommitted accounts.
- Remains available while continuity rollout is paused for in-flight
  verification, recovery, and crash cleanup.
- Enforces bounded JSON request bodies (8 KiB for `{put,get,delete}`, 1 KiB for
  `report`, with or without `Content-Length`), exact shared codec fields
  (`@shared/continuity/probe` and `@shared/continuity/probeReport`), canonical
  16/24/16-byte base64url binding tokens, and `Cache-Control: no-store`.
- Uses the server's per-account `attempt_number` as the public
  `objectGeneration`, translating generation-bound `{get,delete}` requests to
  the exact internal `continuity_probes.object_generation` via
  `readContinuityProbeReceipt` plus a current-attempt check before mutation,
  never exposing or trusting raw D1 autoincrement IDs and never marking
  plaintext verification or ledger pass from `{put,get,delete}`.
- `POST /accounts/v1/continuity/probe/report` delegates exclusively to
  `reconcileContinuityProbe` (`probeReconciliation.ts`) with the trusted live
  `AccountAuth` and sanitized exact evidence (`migrationVersion: 2`,
  `attemptId`, `challenge`, `probeObjectToken`, `localComparison: 'matched' |
  'mismatch' | 'incomplete'`, and public `objectGeneration` required unless
  `incomplete`).
  - Returns exact `{ ok: true, objectGeneration, outcome: 'passed' |
    'incident_recorded', deduplicated: boolean }` (strictly bounded to 1 KiB)
    and never claims overall account verification or exposes privileged rollout
    state, identifiers, or tokens.
  - `matched` requires an objective distinct-session read, explicit deletion,
    and post-delete absence confirmation; `incomplete` fails closed with
    `409 incomplete_evidence` without marking passed or triggering incidents;
    pending cleanup on `matched` returns `409 probe_cleanup_incomplete`.
  - `mismatch` with an objective distinct-session read records a confirmed
    `checksum_mismatch` incident with sticky automatic rollout pause and
    sanitized owner alert enqueueing even while cleanup is pending; duplicate
    retries return `200` with `deduplicated: true`.
- A GET response of `{ "ok": true, "absent": true }` only reports that no
  blob was returned. A verification read by a third session racing a deletion
  and cleanup of a never-written probe both return absence without recording
  a confirmation. After an authorized delete, the writer or deleter can
  confirm absence with the generation. A live authorized replacement can
  confirm it during recovery by omitting the generation. Neither the response
  nor the receipt proves that the device decrypted and matched the contents.

### Core integration exports (`services/api/src/continuity/index.ts`)

- **Guard & staging (`guard.ts`)**:
  - `canStartMigration(env, accountId, options?)` — read-only eligibility check
    failing closed unless the migration-wide eligible population is frozen, the
    account belongs to an enrolled (`active`/`completed`) frozen cohort,
    rollout is `active`, and `appBuild` meets any durable `minAppBuild` floor.
    Allows a designated prior-data canary (`isCanary && priorData`) previously
    verified on `returning_device` to recheck on `clean_device_restore`.
  - `stageMigrationStart(env, input)` — atomically creates a new attempt with a
    fresh per-attempt `challenge` and `probeObjectToken`, enforcing rollout
    status and `minAppBuild` inside the SQLite transaction (`activeRolloutGuardSql`).
  - `beginRecoveryVerificationAttempt(env, input)` — creates a verification or
    post-remediation recovery attempt while rollout is `active` or `paused`,
    strictly restricted to enrolled (`active`/`completed`) cohorts (refuses
    unstarted frozen future cohorts with `cohort_not_enrolled`) and builds
    meeting `minAppBuild`.
  - `recordFailedStart(env, input)` — records failed starts in the denominator.
  - `parseAppBuild(raw)`, `appBuildSortKey(raw)`, `compareAppBuilds(a, b)` —
    strict `major.minor.patch[+build]` parsing (reusing `parseMinAppVersion`)
    and fixed-width sortable keys; unparseable builds fail closed.
- **Server-side observations (`observations.ts`)**:
  - `observeFreshV2Login` — requires `migrationVersion: 2`, `observedKeyEpoch`,
    `freshSignIn: true`; detects accepted downgrades (`< 2`) and evaluates
    lockout threshold atomically post-increment.
  - `observeCleanDeviceRecovery` — required for `deviceMode = 'clean_device_restore'`;
    verifies `noCachedKeysConfirmed`, `recoveryProofVerified`, and
    `freshV2SignInVerified`, bound to current account, attempt, timing-safe
    `challenge`, and `targetKeyEpoch`.
  - `observeReadRevisions` — requires exact inventory match (`observed ===
    expected`), `expectedRevisionSetMatched`, `generationMatched`,
    `checksumMatched`, and `inventoryComplete`; legitimate revision changes
    return `reconciliation_required` instead of passing. Never stores contents
    or comparison fingerprints.
  - `observeIsolatedProbe` — enforces strict `write -> read -> delete` ordering
    on the same `probeObjectToken`, `objectGeneration` + `checksumMatched` on
    `read`, and `cleanupConfirmed: true` on `delete`.
  - `observeMembershipCheck` — requires `expectedMemberSetMatched`,
    `generationMatched`, `permissionSetMatched`, and `coverageComplete`.
  - `recordClientVerificationResult` — bound to current attempt + timing-safe
    `challenge` + `observedKeyEpoch`; never promotes without all required
    server-side checks.
  - `recordConfirmedIncident` — records a confirmed severe incident, atomically
    pauses all new starts (keeping verification/recovery open), increments
    `stickyIncidentTotal`, and durably enqueues a sanitized owner alert.
  - `sweepTimedOutAttempts` — expires overdue attempts hourly or on demand.
- **Alert delivery (`alerts.ts`)**:
  - `retryPendingOwnerAlerts(env, { alertSink })` — delivers durably queued
    sanitized alerts in `continuity_owner_alerts` (`pending`,
    `retry_scheduled`, `delivered`, `failed`) with backoff and zero PII.
    Without a configured or injected receiver, alerts stay queued as
    `pending` (`lastErrorCode: 'transport_not_configured'`).
- **Rollout controls & dashboard (`rollout.ts`, `dashboard.ts`)**:
  - `freezeMigrationPopulation`, `createDraftCohort`, `addDraftCohortMembers`,
    `freezeCohort`, `expandRolloutToCohort`, `pauseRollout`,
    `acknowledgeIncident`, `recordRemediation`, `reopenPreExistingIssue`,
    `resumeRollout`, `getContinuityDashboard`.

## Incident delivery

The Worker attempts delivery after the pause commits. Its hourly scheduled
handler sweeps expired attempts and retries up to ten due alerts even while
rollout is paused. A timeout stays in the assigned population and blocks expansion.

Delivery defaults to off. Each environment needs its own HTTPS receiver in
`CONTINUITY_ALERT_URL` and dedicated bearer secret in `CONTINUITY_ALERT_TOKEN`.
The receiver must accept a JSON POST, deduplicate by the Idempotency-Key header
within that environment, and return 2xx only after durable acceptance. Delivery
has a five-second timeout and refuses redirects. The payload contains the event,
severity, migration version, incident number and class, pause status, incident
total and timestamp. No account or cohort fields are transmitted.

Before activation verify that a synthetic incident reaches the release owner
and a failed delivery retries. A queued alert alone cannot demonstrate this.
The dashboard reports pending and exhausted deliveries.

## Key invariants

- **Frozen migration-wide denominator**: One immutable
  `eligibleWithDataPopulation` (and `eligibleNoDataPopulation`) frozen before
  enrollment. `totals.coverageRate = verifiedWithData /
  eligibleWithDataPopulation`; `verifiedWithDataRate` and `verifiedNoDataRate`
  stay separate and retain pending, missing, stalled, failed, and pre-existing
  accounts. Cumulative enrolled + target assignments cannot exceed frozen
  populations (enforced in SQL).
- **Controlled canary gate**: First expansion (`stageOrder = 0`) is restricted
  to a cohort with `>= 1` prior-data canary and every member designated
  `isCanary = true` (including no-data users). Subsequent expansions require
  zero unresolved enrolled assignments, zero overdue live attempts, and `>= 1`
  verified explicit `isCanary = true` enrolled prior-data `clean_device_restore`
  attempt with clean recovery proof (rechecked in SQL).
- **Guarded post-incident restart**: `recordRemediation` raises `minAppBuild`
  monotonically inside SQLite and rejects unparseable build strings.
  `resumeRollout` atomically requires zero unacknowledged incidents, durable
  remediation for every pause-window incident, post-remediation reverification
  of affected accounts and affected `(cohortId, platform)` groups on fixed
  builds, and a fresh post-remediation explicit `isCanary = true` enrolled
  prior-data `clean_device_restore` canary started and completed after the
  latest remediation on a fixed build. Pre-activation pauses reset to
  `disabled`.
- **Zero PII**: Account IDs, revision contents, and comparison fingerprints are
  never returned in dashboard responses, admin responses, alerts, or logs.

## Protected admin controls (`/admin/continuity/*`)

Authenticated via `x-ww-admin-token` (`ADMIN_API_TOKEN`) behind `/admin/*`
rate limiting (`404` fail-closed on missing/wrong token or missing
`ACCOUNTS_DB`). All responses set `Cache-Control: no-store`.

1. `POST /admin/continuity/population/freeze` — freeze single migration-wide
   `eligibleWithDataPopulation` + `eligibleNoDataPopulation` once.
2. `POST /admin/continuity/cohorts` — create draft cohort (`plannedMemberCount`).
3. `POST /admin/continuity/cohorts/members` — assign distinct `(accountId,
   migrationVersion=2)` accounts (`priorData`, optional `isCanary`, `platform`,
   `appBuild`); chunked under D1's 100-parameter limit; never echoes IDs.
4. `POST /admin/continuity/cohorts/freeze` — freeze non-empty cohort atomically.
5. `POST /admin/continuity/rollout/expand` — enroll/expand to a frozen cohort.
6. `POST /admin/continuity/rollout/pause` — manual pause keeping verification
   and recovery open.
7. `POST /admin/continuity/incidents/acknowledge` — acknowledge incident.
8. `POST /admin/continuity/remediations` — record remediation + monotonic
   `fixedAppBuild` floor (`minAppBuild`).
9. `POST /admin/continuity/rollout/resume` — guarded post-incident restart or
   pre-activation reset to `disabled`.
10. `POST /admin/continuity/pre-existing/reopen` — audited post-repair transition
    from `pre_existing_issue` to `failed` so an account can run a genuine v2
    verification retry without forcing `verified` or changing denominators.
11. `POST /admin/continuity/sweep-timeouts` — expire overdue attempts.
12. `GET /admin/continuity/dashboard` — aggregate metrics, expansion/resume
    gates, enrolled-scope breakdowns, and sanitized incidents/alerts.

## Local verification (isolated local D1 and worker only)

Run from `services/api` under the repo `.nvmrc` Node version (`24.15.0`):

```bash
pnpm typecheck
pnpm vitest run --maxWorkers=2 src/continuity/continuity.test.ts src/continuity/admin.test.ts src/openapi/openapi.test.ts src/environments.test.ts

# Isolated local Worker + local D1 e2e verification:
node scripts/verify/dev.mjs up
node scripts/verify/dev.mjs doctor
pnpm test:e2e src/e2e/continuity.e2e.test.ts
node scripts/verify/dev.mjs down
```
