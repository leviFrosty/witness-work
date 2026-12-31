import type { Environment } from "./types";
import { runRatingsSweepStep } from "./appStoreRatings/ratings";
import { Sentry, captureFailure, createSentryConfig } from "./sentry";
import { maintainContinuity } from "./continuity/maintenance";
import { app } from "./app";
import { accountsDb } from "./accounts/store";
import { pruneEndedSessions } from "./accounts/sessionStore";
import { pruneActivity } from "./accounts/activity";
import { pruneSupporterRecords } from "./accounts/supporter";
import { pruneUsedTokens } from "./accounts/passkeyStore";
import { pruneInboxSuccessors } from "./accounts/inboxSuccessors";

const ACCOUNT_PRUNE_TASKS: ReadonlyArray<
  readonly [
    prune: (db: ReturnType<typeof accountsDb>) => Promise<unknown>,
    label: string,
    operation: string,
  ]
> = [
  [pruneEndedSessions, "ended sessions", "session prune"],
  [pruneActivity, "activity", "activity prune"],
  [pruneSupporterRecords, "supporter records", "supporter prune"],
  [pruneUsedTokens, "used token ids", "used token prune"],
  [pruneInboxSuccessors, "inbox successors", "inbox successor prune"],
];

/**
 * Deletes account sessions that ended over a week ago, activity entries
 * over 400 days old, RevenueCat webhook event ids over 30 days old,
 * RevenueCat customers no account links, used passkey challenge and
 * ticket ids whose tokens expired, and Buddies inbox successors over 90 days
 * old; failures only report.
 */
async function pruneAccountSessions(environment: Environment): Promise<void> {
  if (!environment.ACCOUNTS_DB) return;
  const db = accountsDb(environment.ACCOUNTS_DB);
  for (const [prune, label, operation] of ACCOUNT_PRUNE_TASKS) {
    try {
      await prune(db);
    } catch (error) {
      console.error(`accounts: pruning ${label} failed`);
      captureFailure(error, operation);
    }
  }
}

// Durable Object classes must be re-exported from the entry module so Wrangler
// can bind them (see wrangler.toml [[durable_objects.bindings]] + migrations).
export { NotesImportRun } from "./notesImport/runDO";
export { NotesImportIndex } from "./notesImport/indexDO";
export { AppAttestIdentity } from "./appAttest/identityDO";
export { PlayIntegrityChallenges } from "./playIntegrity/challengeDO";
export { BuddyInbox } from "./buddies/inboxDO";
export { BuddyInvite } from "./buddies/inviteDO";
export { RoutePlanningQuota } from "./routePlanning/quotaDO";
export { BuddyRegistrationQuota } from "./buddies/registrationQuota";
export { AccountHandoff } from "./accounts/handoffDO";
export { AccountSync } from "./accounts/syncDO";
export { SharedSpace } from "./spaces/spaceDO";
export { ScribeMeter } from "./scribe/meterDO";
export { AccountRateCounter } from "./accounts/rateCounterDO";
export { AccountApproval } from "./accounts/approvalDO";
export { RegionalWeather } from "./weather/forecastDO";

export default Sentry.withSentry(
  (environment: Environment) => createSentryConfig(environment),
  {
    async fetch(
      request: Request,
      environment: Environment,
      context: ExecutionContext
    ): Promise<Response> {
      return app.fetch(request, environment, context);
    },
    async scheduled(
      _controller: ScheduledController,
      environment: Environment,
      context: ExecutionContext
    ): Promise<void> {
      // Hourly (wrangler.toml [triggers]); idle once a weekly sweep is done.
      context.waitUntil(runRatingsSweepStep({ kv: environment.NOTES_KV }));
      context.waitUntil(pruneAccountSessions(environment));
      context.waitUntil(maintainContinuity(environment));
    },
  } satisfies ExportedHandler<Environment>
);
