---
status: accepted
supersedes: [0043]
---

# Lower web session replay sample rate to 3%

## Context

ADR 0043 sampled 10% of eligible web sessions for masked PostHog session replay.
As web traffic grew, 10% generated more replay volume and PostHog cost than
needed to spot layout and interaction issues.

## Decision

Lower `REPLAY_SAMPLE_RATE` (`src/lib/sessionReplay/replaySampling.ts`) from
`0.1` (10%) to `0.03` (3%). Every other rule from ADR 0043 — bundled
`posthog-js`, strict text/input/attribute/media masking, EU/UK/CH/unknown
opt-in, and Data Protection Mode exclusion — stays unchanged.

## Consequences

- Replay volume and PostHog replay spend drop by 70% while still capturing a
  representative sample of web sessions.
- Partially supersedes ADR 0043's 10% sample rate; `docs/analytics.md` reflects
  the 3% rate.
