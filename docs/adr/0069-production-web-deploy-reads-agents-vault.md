---
status: accepted
supersedes: [0037]
---

# Production web deploys read their token from the Agents vault

## Context

ADR 0037 §4 required production web deploys (`scripts/web-host.mjs`, `scripts/web-maps.mjs`, `scripts/web-verify.mjs`) to drop `OP_SERVICE_ACCOUNT_TOKEN` and read `WitnessWork web deploy (production)` through the 1Password desktop app so a human approved the read on the Mac.

In practice, the owner already stores `WitnessWork web deploy (production)` in the `Agents` vault and frequently authorizes urgent production web releases remotely (for example from a phone through T3 Code), where nobody is sitting at the Mac to approve a desktop Touch ID prompt. Blocking on a desktop prompt causes remote web hotfixes to time out even after the owner explicitly typed `SHIP-PROD-X.Y.Z`.

## Decision

`deployTokenRead` in `scripts/web-host.mjs` (shared with `scripts/web-maps.mjs` and `scripts/web-verify.mjs`) keeps `OP_SERVICE_ACCOUNT_TOKEN` and passes `--vault Agents` to `op item get "WitnessWork web deploy (production)"`.

- When `OP_SERVICE_ACCOUNT_TOKEN` is set, `op` reads the deploy token from the `Agents` vault without a desktop prompt.
- When `OP_SERVICE_ACCOUNT_TOKEN` is unset, `op` falls back to the 1Password app on the Mac.
- `wranglerEnv` continues to strip `OP_SERVICE_ACCOUNT_TOKEN` before invoking `wrangler`, so `wrangler` only ever receives `CLOUDFLARE_API_TOKEN`.
- All other production gates remain unchanged: a clean checkout, `origin/main`, an exact `v<version>` tag at `HEAD`, and `WW_RELEASE_CONFIRM=SHIP-PROD-<version>` typed by the user. Production OTA signing (`scripts/ota.mjs`) is unchanged.

## Considered options

- **Keep forcing the 1Password desktop app prompt:** prevents remote production web hotfixes when the owner is away from the Mac.
- **Deploy production web from CI:** would require storing a production Cloudflare deploy token in GitHub Actions secrets, violating ADR 0037's local-only production deploy boundary.

## Consequences

- Agents on the Mac can complete a production web deploy end to end once the owner invokes `/cut-release` and types `SHIP-PROD-X.Y.Z`, without waiting for physical Mac presence.
- The `SHIP-PROD-X.Y.Z` keyword, clean tagged `origin/main` commit, and scoped `Agents`-vault token remain the human-approved gate for production web deploys.
