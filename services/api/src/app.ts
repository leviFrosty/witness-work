/**
 * The Hono app: every HTTP route the Worker serves. `src/index.ts` wraps it
 * with Sentry and the cron handler, and re-exports the Durable Objects.
 */
import { Hono } from "hono";
import { routePath } from "hono/route";
import type { AppEnv, AppContext, HealthCheckResponse } from "./types";
import { HERE_API, HTTP_STATUS } from "./config";
import { apiError, dateHeader } from "./errors";
import { rateLimit } from "./rateLimit";
import { cors } from "./cors";
import { securityHeaders } from "./securityHeaders";
import { proxyRequestToHereApi } from "./proxy";
import {
  handleAasaRequest,
  handleContactLinkRequest,
  handleLegacyContactLinkRequest,
} from "./contactLink";
import {
  ATTESTATION_BASE_PATH,
  handleAttestationChallengeRequest,
  handleAttestationRegisterRequest,
  handleAttestationStatusRequest,
  handleAttestationVerifyRequest,
} from "./attestation/route";
import {
  challengeDocs as attestationChallengeDocs,
  registerDocs as attestationRegisterDocs,
  statusDocs as attestationStatusDocs,
  verifyDocs as attestationVerifyDocs,
} from "./attestation/openapi";
import {
  handleScribeStatusRequest,
  handleScribeStepRequest,
  handleScribeSuggestionsRequest,
  handleScribeTerritoryNotesRequest,
  handleScribeTranscribeRequest,
  handleScribeUsageRequest,
} from "./scribe/route";
import { handleScribeAdminResetRequest } from "./scribe/admin";
import {
  handleLegacyNotesImportStatusRequest,
  notesImportCutover,
} from "./scribe/legacy";
import {
  legacyNotesImportStatusDocs,
  scribeAdminResetDocs,
  scribeStatusDocs,
  scribeStepDocs,
  scribeSuggestionsDocs,
  scribeTerritoryNotesDocs,
  scribeTranscribeDocs,
  scribeUsageDocs,
} from "./scribe/openapi";
import { handleAppStoreRatingsRequest } from "./appStoreRatings/route";
import { handleAppConfigRequest } from "./appConfig";
import { iosReleaseDocs } from "./iosRelease/openapi";
import { handleIosReleaseRequest } from "./iosRelease/route";
import { requireAccount } from "./accounts/auth";
import { handleWeatherRequest } from "./weather/route";
import { weatherDocs } from "./weather/openapi";
import { Sentry, reportableError } from "./sentry";
import { createBuddiesRoutes } from "./buddies/route";
import { createAccountsRoutes } from "./accounts/route";
import { createSpacesRoutes } from "./spaces/route";
import { createAccountsAdminRoutes } from "./accounts/admin";
import { handleBuddyInvitePage } from "./buddies/invitePage";
import { handleHandoffPage } from "./accounts/handoffPage";
import { apexPassthrough } from "./linkHosts";
import { createRoutePlanningRoutes } from "./routePlanning/route";
import { createMapsRoutes, createPlacesRoutes } from "./maps/route";
import { handleRevenueCatWebhook } from "./accounts/revenueCatWebhook";
import { revenueCatWebhookDocs } from "./accounts/openapi";
import { mountApiDocs } from "./openapi/route";
import {
  aasaDocs,
  appConfigDocs,
  appStoreRatingsDocs,
  autocompleteDocs,
  buddyInvitePageDocs,
  handoffPageDocs,
  contactLinkDocs,
  geocodeDocs,
  healthDocs,
  legacyContactLinkDocs,
  shortBuddyInvitePageDocs,
  shortContactLinkDocs,
  shortHandoffPageDocs,
} from "./openapi/coreDocs";

export const app = new Hono<AppEnv>();

/**
 * Liveness plus the server clock. Clients calibrate against `Date` (and
 * `serverTime`, epoch ms) before signing time-bound requests (Buddies `ts`),
 * so it is never cached anywhere: a cached copy would carry an old clock. No
 * I/O, no rate limit.
 */
function handleHealthCheckRequest(context: AppContext) {
  const now = Date.now();
  const response: HealthCheckResponse = {
    status: "ok",
    timestamp: new Date(now).toISOString(),
    serverTime: now,
    versionId: context.env.CF_VERSION_METADATA.id,
    versionTag: context.env.CF_VERSION_METADATA.tag || undefined,
    deployedAt: context.env.CF_VERSION_METADATA.timestamp,
  };
  return context.json(response, 200, {
    "Cache-Control": "no-store",
    ...dateHeader(now),
  });
}

function handleNotFound() {
  return apiError(HTTP_STATUS.NOT_FOUND, "not_found");
}

/**
 * A route that threw. A database error is reported and logged as the route
 * alone (`reportableError`), since its message quotes the query's parameters.
 */
function handleApplicationError(error: Error, context: AppContext) {
  const reported = reportableError(
    error,
    `${context.req.method} ${routePath(context)}`
  );
  Sentry.captureException(reported);
  console.error("Application error:", reported);
  return apiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, "server_error");
}

// On the website apex (witnesswork.app), only the link pages and association
// files are ww-api's; any other request a route catches goes on to the site
// Worker (src/linkHosts.ts), so it never sees ww-api's CORS either. Every
// other host skips it. Registered first.
app.use("*", apexPassthrough());

// Baseline transport and MIME-sniffing headers for every ww-api response,
// including CORS preflights and errors.
app.use("*", securityHeaders());

// CORS for the web app's origins (src/cors.ts): answers preflights before
// every other middleware (no limiter, auth, or KV read sees one) and adds the
// CORS headers to every answer, errors included. Registered right after the
// apex passthrough.
app.use("*", cors());

// Retired Notes Import routes (src/scribe/legacy.ts): every `/notes-import`
// and `/notes-import/*` request answers 426 `upgrade_required` (404 on
// `GET /notes-import/usage`), except `GET /notes-import/status` which stays
// for v1.42–1.44.1 clients reading attestation capabilities. Registered before
// rate limiters so 426/404 answers don't spend a bucket.
app.use("/notes-import", notesImportCutover());
app.use("/notes-import/*", notesImportCutover());

// Each family counts in its own per-IP bucket (src/rateLimit.ts).
app.use("/geocode", rateLimit("places"));
app.use("/autocomplete", rateLimit("places"));
app.use("/places/*", rateLimit("places"));
app.use("/notes-import/status", rateLimit("notes-import"));
app.use("/attestation/*", rateLimit("attestation"));
// Scribe AI's model calls; status and usage count in the read edge tier (in
// their handlers) instead.
app.use("/scribe/v1/step", rateLimit("scribe"));
app.use("/scribe/v1/suggestions", rateLimit("scribe"));
app.use("/scribe/v1/transcribe", rateLimit("scribe"));
app.use("/scribe/v1/territory-notes", rateLimit("scribe"));
app.use("/admin/*", rateLimit("admin"));
app.use("/route-planning/*", rateLimit("route-planning"));
app.use("/maps/*", rateLimit("maps"));
app.use("/app/v1/*", rateLimit("app"));

app.get("/geocode", geocodeDocs, (context) =>
  proxyRequestToHereApi(context, HERE_API.GEOCODE_URL)
);
app.get("/autocomplete", autocompleteDocs, (context) =>
  proxyRequestToHereApi(context, HERE_API.AUTOCOMPLETE_URL)
);
// Points of interest for the web app's place field (HERE Discover), shaped
// rather than passed through.
app.route("/places/v1", createPlacesRoutes());
app.get("/health", healthDocs, handleHealthCheckRequest);
// The app's minimum version (Update Required), read at launch and foreground.
app.get("/app/v1/config", appConfigDocs, handleAppConfigRequest);
app.get("/app/v1/ios-release", iosReleaseDocs, handleIosReleaseRequest);
app.get("/app/v1/weather", weatherDocs, requireAccount(), handleWeatherRequest);
// Paywall social proof (App Store ratings), edge-cached; refreshed by cron.
app.get(
  "/app-store/ratings",
  appStoreRatingsDocs,
  handleAppStoreRatingsRequest
);
// Device attestation for the whole API (App Attest on iOS, Play Integrity on
// Android): challenges, App Attest key registration, and a diagnostic verify.
// Each protected route checks its own assertion (src/attestation/http.ts).
const attestationPath = (op: string) => `${ATTESTATION_BASE_PATH}/${op}`;
app.get(
  attestationPath("status"),
  attestationStatusDocs,
  handleAttestationStatusRequest
);
app.post(
  attestationPath("challenge"),
  attestationChallengeDocs,
  handleAttestationChallengeRequest
);
app.post(
  attestationPath("register"),
  attestationRegisterDocs,
  handleAttestationRegisterRequest
);
app.post(
  attestationPath("verify"),
  attestationVerifyDocs,
  handleAttestationVerifyRequest
);
// Legacy Notes Import availability probe, kept for v1.42–1.44.1 clients that
// read attestation capabilities from it before opening account sessions.
app.get(
  "/notes-import/status",
  legacyNotesImportStatusDocs,
  handleLegacyNotesImportStatusRequest
);
// Scribe AI (witness-work docs/scribe-ai-protocol.md): the public status, the
// account's usage windows, one model step over SSE, paper pages, and
// territory notes. Bearer account sessions; metered per account in the
// ScribeMeter DO.
app.get("/scribe/v1/status", scribeStatusDocs, handleScribeStatusRequest);
app.get("/scribe/v1/usage", scribeUsageDocs, handleScribeUsageRequest);
app.get(
  "/scribe/v1/suggestions",
  scribeSuggestionsDocs,
  handleScribeSuggestionsRequest
);
app.post("/scribe/v1/step", scribeStepDocs, handleScribeStepRequest);
app.post(
  "/scribe/v1/transcribe",
  scribeTranscribeDocs,
  handleScribeTranscribeRequest
);
app.post(
  "/scribe/v1/territory-notes",
  scribeTerritoryNotesDocs,
  handleScribeTerritoryNotesRequest
);
// Maintainer-only usage resets (secret auth inside handler; 404 fail-closed).
app.post(
  "/admin/scribe/reset",
  scribeAdminResetDocs,
  handleScribeAdminResetRequest
);
// Account moderation: look up and suspend accounts (token auth; 404 fail-closed).
app.route("/admin/accounts", createAccountsAdminRoutes());
// Universal-link support for WitnessWork contact sharing. AASA must be served
// at this exact path with Content-Type application/json and no redirects.
app.get("/.well-known/apple-app-site-association", aasaDocs, handleAasaRequest);
// Shared contacts ride in the fragment (`/contacts#<payload>`), which never
// reaches the worker. The short `/c` (and `/c/:payload`, from the oldest
// builds) are in links people already sent, so they stay for good.
app.get("/contacts", contactLinkDocs, handleContactLinkRequest);
app.get("/c", shortContactLinkDocs, handleContactLinkRequest);
app.get("/c/:payload", legacyContactLinkDocs, handleLegacyContactLinkRequest);
// Buddies relay: POST /buddies/v1/{op}, ids only in bodies. Every op is
// rate-limited per caller inside the handler (src/buddies/limits.ts).
app.route("/buddies/v1", createBuddiesRoutes());
// Pseudonymous accounts (witness-work ADR 0024, 0026, 0027): sessions
// (`/accounts/v1/sessions`, attested once through /attestation/v1) hand out
// bearer tokens for `GET /accounts/v1/account` and the `POST
// /accounts/v1/{op}` handoff and backup ops; ops from before sessions still
// take signed envelopes while the legacy switch is on (handoff's new-phone ops
// carry a claim token instead). Rate-limited per caller inside the handler.
app.route("/accounts/v1", createAccountsRoutes());
// Shared Spaces (witness-work ADR 0037; Shared Cars): POST /spaces/v1/{op}
// and the GET /spaces/v1/live socket, bearer only, ids and member tokens in
// bodies (the socket's in `x-ww-space-auth` and `x-ww-space-token`).
// Rate-limited per caller inside the handler.
app.route("/spaces/v1", createSpacesRoutes());
// RevenueCat's webhook (ADR 0029): keeps linked customers' Supporter status
// current. RevenueCat's servers only, authenticated by the integration's
// Authorization header.
app.post(
  "/revenuecat/v1/webhook",
  revenueCatWebhookDocs,
  handleRevenueCatWebhook
);
// Buddy invite no-app fallback; the invite secret stays in the URL fragment.
// `/b` is the short path in invites already sent.
app.get("/buddies/invite", buddyInvitePageDocs, handleBuddyInvitePage);
app.get("/b", shortBuddyInvitePageDocs, handleBuddyInvitePage);
// Set Up Another Device QR codes opened by a camera instead of the app; the
// handoff secret stays in the URL fragment. `/h` is the short path.
app.get("/accounts/handoff", handoffPageDocs, handleHandoffPage);
app.get("/h", shortHandoffPageDocs, handleHandoffPage);
// Supporter-only route ordering (HERE Waypoints Sequence); coordinates only,
// with per-account limits in the RoutePlanningQuota DO.
app.route("/route-planning", createRoutePlanningRoutes());
// MapKit JS tokens for the web app's map frame (witness-work ADR 0037 §8);
// bearer, with per-account limits.
app.route("/maps/v1", createMapsRoutes());
// The OpenAPI document and Scalar reference for every route above.
mountApiDocs(app);
app.notFound(handleNotFound);
app.onError(handleApplicationError);
