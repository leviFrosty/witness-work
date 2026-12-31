# Scribe AI Operations & Cutover

Operational reference for Scribe AI (`src/scribe/`). The wire contract lives in [`../../../docs/scribe-ai-protocol.md`](../../../docs/scribe-ai-protocol.md) (ADR 0032); domain vocabulary is in [`../CONTEXT.md`](../CONTEXT.md).

## KV Switches & Configuration

Every limit and model field resolves independently: `NOTES_KV` (edge-cached 60 s) → `SCRIBE_*` env var (`wrangler.toml`) → code default (`src/scribe/config.ts`). Failed KV reads fail open for Scribe switches.

| Key | Value | Effect |
| --- | --- | --- |
| `scribe:enabled` | `off`/`false`/`0`/`no`/`disabled`, JSON `false`, or `{"available":false}`; absent = on | Kill switch: status reports `enabled: false, reason: "disabled"`; step & transcribe return `503 disabled` |
| `scribe:disabled-tools` | JSON array or comma list of tool names | Removes named tools from the offered set (`start.dropped`, reason `disabled`) |
| `scribe:protocol-min` | integer ≥ 1 | Steps below it get `426 upgrade_required` |
| `scribe:min-version` | `{"minVersion":"x.y.z"}` or `x.y.z` | Advisory floor in status (`SCRIBE_MIN_APP_VERSION` fallback); never rejects requests |
| `scribe:limits` | JSON subset of limits | Windows, weights, grace, caps, sizes, `stepTimeoutMs`, `transcribePagesPerDay` (`free.welcome` never goes below `free.weekly`) |
| `scribe:model` | JSON `{ model, providers, reasoningEffort, maxOutputTokens, strictTools, cacheKeyBuckets, fallback: { model, providers }, transcribeModel }` | Model & ZDR hosts. `reasoningEffort`: `low`, `medium`, `high`, `xhigh`, `max`, `off` (Luna has no `minimal`). `strictTools` and `cacheKeyBuckets` are KV-only |
| `scribe:provider-health` | Worker-written cache | 300 s TTL, fresh 60 s; delete to force immediate re-probe |
| `scribe:suggestions:v1:<locale>` | Worker-written cache | Globally cached starter prompt templates for `GET /scribe/v1/suggestions` (36 h fresh, 72 h stale-while-revalidate / KV TTL, plus 5 min per-isolate cache); delete to force regeneration |
| `scribe:dev-session` | JSON `{"limits":"real","plan":"supporter"}` | Local dev sessions only (ignored on Beta/prod): enforce real limits instead of unlimited and meter as named plan |

```bash
# Kill switch (re-enable: delete key)
wrangler kv key put --binding NOTES_KV scribe:enabled off
# Withdraw a tool
wrangler kv key put --binding NOTES_KV scribe:disabled-tools '["visits_log"]'
# Override a limit field
wrangler kv key put --binding NOTES_KV scribe:limits '{"free":{"weekly":30000}}'
# Trade accuracy for speed/cost
wrangler kv key put --binding NOTES_KV scribe:model '{"reasoningEffort":"low"}'
# Partition prompt cache keys (only above ~15 rpm sustained; see Model notes)
wrangler kv key put --binding NOTES_KV scribe:model '{"cacheKeyBuckets":4}'
# Fallback model/providers
wrangler kv key put --binding NOTES_KV scribe:model '{"fallback":{"model":"openai/<model>","providers":["azure"]}}'
```

Add `--env beta` for Beta; locally use `node scripts/verify/dev.mjs kv put …`. To hit the limit card locally in a minute, combine `scribe:dev-session '{"limits":"real","plan":"supporter"}'` with small `scribe:limits`.

Environment variables follow `SCRIBE_<FIELD_PATH_IN_SNAKE_CASE>` (e.g., `SCRIBE_FREE_WEEKLY`, `SCRIBE_FREE_WELCOME`, `SCRIBE_SUPPORTER_SESSION`, `SCRIBE_SUPPORTER_WEEKLY`, `SCRIBE_WINDOW_LENGTHS_SESSION_HOURS`, `SCRIBE_GRACE_UNITS`, `SCRIBE_MAX_INPUT_TOKENS`, `SCRIBE_STEP_TIMEOUT_MS`, `SCRIBE_TRANSCRIBE_PAGES_PER_DAY_FREE`, `SCRIBE_MODEL`, `SCRIBE_PROVIDERS`, `SCRIBE_REASONING_EFFORT`, `SCRIBE_MAX_OUTPUT_TOKENS`, `SCRIBE_FALLBACK_MODEL`, `SCRIBE_FALLBACK_PROVIDERS`, `SCRIBE_TRANSCRIBE_MODEL`).

## Model & Caching Notes (Measured)

- **Azure & `parallel_tool_calls`**: Azure serves `openai/gpt-6-luna` without advertising `parallel_tool_calls`; omit it so `require_parameters` still matches Azure (the model makes parallel calls anyway).
- **Per-user abuse isolation**: Always pass `user: providerUserId` (`ww_` + 32 hex SHA-256 of account ID under its own label) to OpenRouter so one user's `bio_policy`/`cyber_policy` 403 block never blocks the shared API key.
- **Prompt caching** (measured Oct 2026):
  - App context goes in a **user-role** message ahead of the conversation, not a second system message — otherwise per-user context splits the shared system prompt + tools prefix (~3,860 tokens) and step 0 gets no cache hit (~3,500 of 4,900 tokens cached as a user message).
  - GPT-6 Luna on Azure writes every uncached token of prompts ≥ 1,024 tokens at 1.25× input (`weights.cacheWrite = 1.25`, 1 unit ≈ $0.0000001).
  - Transcribe pages, `POST /scribe/v1/territory-notes`, `GET /scribe/v1/suggestions`, and steps under Data Protection Mode (`context.dataProtection === true` or header `x-ww-data-protection: 1`) disable prompt caching (`prompt_cache_options: { mode: 'explicit' }`, no breakpoints; also clears `prompt_cache_key` on steps) — 17.6% cheaper per page (~4,450 input tokens for a 2,000 px page; ~1,550–1,700 units for a typical territory note).
  - Leave `cacheKeyBuckets` at `0` until sustained traffic exceeds ~15 rpm on one key (watch step-0 `cached_input_tokens` and `turn_gap` in `api_scribe_step`); then set to roughly `peak_rpm / 10`. Turning it on early forces a cold ~4,800-unit write per idle bucket every 30 min.
- **Reasoning effort**: `low` dropped the second action on 2–3 of 12 multi-action utterances (1.4–3.8 s/step); `medium` completed 12/12 (3.6–10 s/step, +500–1,000 units). Keep `medium` as default for step 0 planning; follow-up synthesis steps (`step > 0`) automatically downgrade `medium`/`high` to `low`, and the final step (`maxStepsPerTurn - 1`, `toolChoice: 'none'`) disables reasoning (`null`). `GET /scribe/v1/suggestions` runs with reasoning disabled.
- **Prompt-injection guardrail recovery**: OpenRouter 403 `"Request blocked: prompt injection patterns detected"` triggers one automatic retry with untrusted tool results replaced by `WITHHELD_NOTICE` (`src/scribe/render.ts`); a second block (or no untrusted text) ends as `done` `refused` rather than retryable `model_error`. Tracked in `injection_block`.
- **Plan lookup & settlement**: Steps/pages use a 30 s per-isolate plan cache (`src/scribe/plan.ts`), started alongside body read; `GET /scribe/v1/usage` always reads fresh, and refusals re-check fresh first. Always `await settleStep` before sending SSE `done` so the next step sees the charge and settlement failures return an error.
- **Cancellation**: Requires `enable_request_signal` in `wrangler.toml` so `c.req.raw.signal` aborts upstream calls (charged as `cancelled`, `usage_estimated`). Under `wrangler dev`, the signal fires on the next stream write or 15 s heartbeat.

## Retired Notes Import Compatibility

Legacy Notes Import routes and the `NotesImportRun` / `NotesImportIndex` Durable Objects (deleted in migration `v14`) have been removed. `src/scribe/legacy.ts` keeps minimal compatibility for v1.42–1.44.1 clients:
- `GET /notes-import/status` returns `200` (`Cache-Control: no-store`) with `{ available: false, reason: "upgrade_required", capabilities }` so older builds can still read attestation providers.
- `GET /notes-import/usage` returns `404 not_found` (older composers read `/usage` through the session client on open, which would cover the app with Update Required on a `426`).
- All other `/notes-import` and `/notes-import/*` routes return `426 upgrade_required` before rate limits or auth.

## Usage Reset

```bash
pnpm run admin:reset-usage <accountId>                  # prod Scribe AI
pnpm run admin:reset-usage --beta <accountId>           # Beta Scribe AI
```

For a local worker, call `POST /admin/scribe/reset` with curl and the verify launcher's admin token (`../../../.agents/skills/verify-ww-api/features/admin.md`).

## Analytics & Logging

One JSON `console.info` line per call plus anonymous PostHog events (`$process_person_profile: false`, `$geoip_disable: true`, `distinct_id` = `ww_` + truncated SHA-256 of account ID, 2 s timeout in `waitUntil` using pre-Sentry `fetch`):
- **Scribe AI**: `api_scribe_step`, `api_scribe_transcribe`, `api_scribe_territory_notes`, `api_scribe_suggestions` — structural properties only (`protocol`, `step`, `plan`, `platform`, `app_version`, `conversation_id`, `turn_id`, `offered`, `offered_count`, `dropped`, `tool_calls`, unknown/bad-arg counts, `finish`, token counts incl. `cache_write_tokens`, `units`, `usage_estimated`, `cost_usd`, `turn_gap`, `model`, `provider`, `latency_ms`, `ttft_ms`, `tainted`, `grace`, `retried_without_reasoning`, `injection_block`, `rule`, `error_code`, and `locale` / `cache_status` / `templates_count` for suggestions). Never log message text, context, tool schemas/args/results, Refs, names, or provider error bodies; Sentry receives `ScribeModelError` and `streamText`'s `onError` is silenced.

## Real-Model Verification & Evals

- **Free e2e** (no model calls): `src/e2e/scribe.e2e.test.ts`
- **Paid model e2e** (a few cents; writes `.verify/artifacts/scribe-model-<timestamp>.json`):
  ```bash
  # File containing only OPENROUTER_API_KEY=... (mode 600, outside repo)
  node scripts/verify/dev.mjs up --secrets-from /path/to/openrouter.env
  WW_API_E2E_ALLOW_PAID=1 pnpm exec vitest run --config vitest.e2e.config.ts src/e2e/scribeModel.e2e.test.ts
  # Territory notes eval (run after changing territory notes instructions):
  WW_API_E2E_ALLOW_PAID=1 pnpm exec vitest run --config vitest.e2e.config.ts src/e2e/scribeTerritoryNotes.e2e.test.ts
  node scripts/verify/dev.mjs down
  ```
- **App-level Scribe evals** (run from repo root after any `src/scribe/prompt.ts` change):
  ```bash
  SCRIBE_EVAL_WORKER=services/api pnpm exec vitest run src/features/scribe/evals
  ```
