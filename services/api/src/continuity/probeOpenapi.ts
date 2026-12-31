import { describeRoute } from 'hono-openapi'
import { z } from 'zod'
import {
  CONTINUITY_PROBE_LIMITS,
  CONTINUITY_PROBE_MIGRATION_VERSION,
} from '@shared/continuity/probe'
import {
  CONTINUITY_PROBE_REPORT_LIMITS,
  CONTINUITY_PROBE_REPORT_OUTCOMES,
} from '@shared/continuity/probeReport'
import {
  b64u,
  errorResponse,
  jsonBody,
  jsonResponse,
} from '../openapi/schemas'

/**
 * OpenAPI descriptions for `POST /accounts/v1/continuity/probe/{put,get,delete,report}`.
 * Doc-only: `src/continuity/probeRoute.ts` enforces the shared wire codecs
 * (`@shared/continuity/probe`, `@shared/continuity/probeReport`) and canonical
 * generated binding lengths.
 */

const PROBE_COMMON_NOTES = `Disabled by default in every environment (including development and Beta) unless \`CONTINUITY_PROBE_ROUTES_ENABLED="true"\` and \`ACCOUNTS_DB\` is bound.

Requires a live v2 bearer session (\`requireLiveSession: true\`). Obsolete sessions below the account’s committed proof minimum answer \`426 upgrade_required\`; uncommitted v1 sessions answer \`401 unauthorized\`. Remains available while continuity rollout is paused so in-flight verification, recovery, and crash cleanup can complete.

Every request body is strictly bounded to ${CONTINUITY_PROBE_LIMITS.maxRequestJsonBytes} bytes of JSON (enforced with or without \`Content-Length\`) and accepts only exact shared-codec fields—no caller identity, timestamps, storage paths, or flags. \`objectGeneration\` is the server-assigned per-account attempt number scoped to the authenticated attempt, never an internal database row ID. All responses set \`Cache-Control: no-store\`. These routes record only objective transport receipts and never mark client plaintext verification or continuity ledger pass.`

const bindingFields = {
  migrationVersion: z
    .literal(CONTINUITY_PROBE_MIGRATION_VERSION)
    .meta({ description: 'Continuity migration version; must be `2`.' }),
  attemptId: b64u('Server-generated attempt ID, 16 bytes (22 base64url chars)')
    .length(CONTINUITY_PROBE_LIMITS.attemptIdProductionB64uChars),
  challenge: b64u('Server-generated attempt challenge, 24 bytes (32 base64url chars)')
    .length(CONTINUITY_PROBE_LIMITS.challengeProductionB64uChars),
  probeObjectToken: b64u(
    'Server-generated probe object token, 16 bytes (22 base64url chars)'
  ).length(CONTINUITY_PROBE_LIMITS.probeObjectTokenProductionB64uChars),
}

const publicGeneration = z
  .number()
  .int()
  .positive()
  .meta({
    description:
      'Positive per-account generation (the authenticated attempt number), never a global database row ID.',
  })

const probeBlob = b64u(
  `Opaque client-sealed probe ciphertext, ${CONTINUITY_PROBE_LIMITS.minBlobBytes}–${CONTINUITY_PROBE_LIMITS.maxBlobBytes} decoded bytes`
)
  .min(2)
  .max(CONTINUITY_PROBE_LIMITS.maxBlobB64uChars)

const probeCommonErrors = {
  400: errorResponse(
    'Missing/non-JSON `Content-Type`, malformed JSON, unknown fields, non-canonical binding tokens, unsupported `migrationVersion`, or invalid field values.',
    ['bad_request']
  ),
  401: errorResponse(
    'Missing, invalid, expired, revoked, uncommitted v1, or pre-rekey bearer token (`WWW-Authenticate: Bearer error="invalid_token"`).',
    ['unauthorized']
  ),
  403: errorResponse(
    'Challenge/token binding mismatch or forbidden same-session ciphertext read.',
    ['forbidden']
  ),
  404: errorResponse('Attempt not found for the authenticated account.', [
    'not_found',
  ]),
  409: errorResponse(
    'Generation/epoch/committed-generation mismatch, superseded or terminal attempt, or conflicting probe write.',
    ['conflict', 'stale_attempt', 'attempt_terminal', 'probe_conflict']
  ),
  410: errorResponse(
    'Attempt timed out, probe already deleted, or probe expired.',
    ['attempt_timed_out', 'probe_already_deleted', 'gone']
  ),
  413: errorResponse(
    `Request JSON exceeded ${CONTINUITY_PROBE_LIMITS.maxRequestJsonBytes} bytes or decoded \`blob\` exceeded ${CONTINUITY_PROBE_LIMITS.maxBlobBytes} bytes.`,
    ['too_large']
  ),
  426: errorResponse(
    'The session proof version is below the account’s committed minimum. No `Retry-After`.',
    ['upgrade_required']
  ),
  429: errorResponse(
    'Over the caller’s per-minute edge limit. `Retry-After: 60`.',
    ['rate_limited']
  ),
  500: errorResponse('Unexpected failure (redacted).', ['internal']),
  503: errorResponse(
    'Continuity probe routes are disabled or `ACCOUNTS_DB` is unavailable. `Retry-After: 60`.',
    ['disabled']
  ),
}

export const continuityProbePutDocs = describeRoute({
  tags: ['Accounts'],
  summary: 'Store an isolated encrypted continuity probe',
  description: `Stores one immutable client-sealed probe ciphertext (${CONTINUITY_PROBE_LIMITS.minBlobBytes}–${CONTINUITY_PROBE_LIMITS.maxBlobBytes} decoded bytes) bound to the authenticated live v2 session and current attempt. Identical retries from the same write session while active are idempotent; different bytes or sessions answer \`409 probe_conflict\`; writes after deletion or expiry answer \`410 probe_already_deleted\`.

${PROBE_COMMON_NOTES}

Limits: the Buddies photo-upload edge tier (60 a minute per caller IP).`,
  security: [{ bearerAuth: [] }],
  requestBody: jsonBody(
    z.strictObject({
      ...bindingFields,
      blob: probeBlob,
    }),
    'Strict continuity probe PUT request (exact fields only, <= 8 KiB JSON).'
  ),
  responses: {
    200: jsonResponse(
      'Probe stored (or idempotent same-session retry accepted).',
      z.strictObject({
        ok: z.literal(true),
        objectGeneration: publicGeneration,
      })
    ),
    ...probeCommonErrors,
  },
})

export const continuityProbeGetDocs = describeRoute({
  tags: ['Accounts'],
  summary: 'Fetch an active continuity probe or confirm post-delete absence',
  description: `Reads an active encrypted probe for verification from a **distinct** second live v2 session (requires matching \`objectGeneration\`), or confirms post-delete absence after deletion / crash recovery (with matching \`objectGeneration\` from the write/delete session, or without \`objectGeneration\` during generationless cleanup). A verification read by a third session racing a deletion, or a missing row during generationless cleanup, can return \`{ "ok": true, "absent": true }\` without recording a post-delete confirmation. Absence alone never proves that the device decrypted or matched the contents.

${PROBE_COMMON_NOTES}

Limits: the Buddies read edge tier (600 a minute per caller IP).`,
  security: [{ bearerAuth: [] }],
  requestBody: jsonBody(
    z.strictObject({
      ...bindingFields,
      objectGeneration: publicGeneration.optional(),
    }),
    'Strict continuity probe GET request (exact fields only, <= 8 KiB JSON).'
  ),
  responses: {
    200: jsonResponse(
      'Active encrypted probe (distinct second session with matching `objectGeneration`) or absence. The response does not certify a deletion receipt.',
      z.union([
        z.strictObject({
          ok: z.literal(true),
          objectGeneration: publicGeneration,
          blob: probeBlob,
        }),
        z.strictObject({
          ok: z.literal(true),
          absent: z.literal(true),
        }),
      ])
    ),
    ...probeCommonErrors,
  },
})

export const continuityProbeDeleteDocs = describeRoute({
  tags: ['Accounts'],
  summary: 'Delete an isolated continuity probe or clean up an orphan',
  description: `Wipes the stored probe ciphertext and leaves a tombstone preventing resurrection. Accepts an optional \`objectGeneration\` (validated against the authenticated current attempt before mutation); omitting \`objectGeneration\` permits authorized orphan cleanup after a lost PUT response or crash interruption. A verification read by a third session racing a deletion, or a missing row during generationless cleanup, can return \`{ "ok": true, "absent": true }\` without recording a post-delete confirmation. Absence alone never proves that the device decrypted or matched the contents.

${PROBE_COMMON_NOTES}

Limits: the Buddies read edge tier (600 a minute per caller IP).`,
  security: [{ bearerAuth: [] }],
  requestBody: jsonBody(
    z.strictObject({
      ...bindingFields,
      objectGeneration: publicGeneration.optional(),
    }),
    'Strict continuity probe DELETE request (exact fields only, <= 8 KiB JSON).'
  ),
  responses: {
    200: jsonResponse(
      'Probe deleted (or already absent during generationless cleanup).',
      z.strictObject({
        ok: z.literal(true),
        absent: z.literal(true),
      })
    ),
    ...probeCommonErrors,
  },
})

const PROBE_REPORT_NOTES = `Disabled by default in every environment (including development and Beta) unless \`CONTINUITY_PROBE_ROUTES_ENABLED="true"\` and \`ACCOUNTS_DB\` is bound.

Requires a live committed v2 bearer session (\`requireLiveSession: true\`). Obsolete sessions below the account’s committed proof minimum answer \`426 upgrade_required\`; uncommitted v1 sessions and uncommitted accounts answer \`401 unauthorized\`. Remains available while continuity rollout is paused so in-flight verification and recovery can complete.

The request body is strictly bounded to ${CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes} bytes of JSON (enforced with or without \`Content-Length\`) and accepts only exact \`@shared/continuity/probeReport\` fields—no caller identity, timestamps, booleans claiming server outcomes, or extra fields. \`objectGeneration\` is the public per-account attempt number (required for \`matched\` and \`mismatch\`, optional for \`incomplete\`), never a raw database row ID. All responses set \`Cache-Control: no-store\` and never return privileged rollout state, identifiers, tokens, or account-wide verification claims.`

export const continuityProbeReportDocs = describeRoute({
  tags: ['Accounts'],
  summary: 'Report client-local continuity probe verification outcome',
  description: `Reconciles client-local continuity probe comparison evidence (\`matched\`, \`mismatch\`, or \`incomplete\`) against the server’s objective D1 probe receipt into the continuity ledger.

- \`matched\`: requires an objective distinct-session read, explicit deletion, and post-delete absence confirmation; reconciles the isolated probe phases as \`passed\` and never claims overall account verification.
- \`mismatch\`: with an objective distinct-session read, records a confirmed \`checksum_mismatch\` incident (triggering sticky automatic pause and deduplicated sanitized owner alert delivery) even while cleanup is still pending; returns \`incident_recorded\`.
- \`incomplete\`: fails closed (\`409 incomplete_evidence\`) without marking passed or triggering an incident.
- Duplicate retries of an already-reconciled pass or mismatch incident return \`200\` with \`deduplicated: true\`.

${PROBE_REPORT_NOTES}

Limits: the Buddies photo-upload edge tier (60 a minute per caller IP).`,
  security: [{ bearerAuth: [] }],
  requestBody: jsonBody(
    z.union([
      z.strictObject({
        ...bindingFields,
        localComparison: z.enum(['matched', 'mismatch']).meta({
          description:
            'Client-local probe verification outcome (`matched` or `mismatch`); requires `objectGeneration`.',
        }),
        objectGeneration: publicGeneration,
      }),
      z.strictObject({
        ...bindingFields,
        localComparison: z.literal('incomplete').meta({
          description:
            'Client-local probe execution did not complete (`incomplete`); `objectGeneration` is optional.',
        }),
        objectGeneration: publicGeneration.optional(),
      }),
    ]),
    `Strict continuity probe report request (exact fields only, <= ${CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes} bytes JSON).`
  ),
  responses: {
    200: jsonResponse(
      'Probe evidence reconciled (or exact idempotent retry deduplicated). Never claims overall account verification.',
      z.strictObject({
        ok: z.literal(true),
        objectGeneration: publicGeneration,
        outcome: z.enum(CONTINUITY_PROBE_REPORT_OUTCOMES).meta({
          description:
            'Reconciliation outcome for the isolated probe only (`passed` or `incident_recorded`).',
        }),
        deduplicated: z.boolean().meta({
          description:
            'True when this request replayed an already-reconciled pass or mismatch incident for the attempt.',
        }),
      })
    ),
    400: probeCommonErrors[400],
    401: errorResponse(
      'Missing, invalid, expired, revoked, uncommitted v1/account, or pre-rekey bearer token (`WWW-Authenticate: Bearer error="invalid_token"`).',
      ['unauthorized']
    ),
    403: errorResponse('Challenge or probe object token binding mismatch.', [
      'forbidden',
    ]),
    404: probeCommonErrors[404],
    409: errorResponse(
      'Incomplete evidence/cleanup, generation/epoch/committed-generation mismatch, out-of-order probe state, or superseded/terminal attempt.',
      [
        'conflict',
        'stale_attempt',
        'attempt_terminal',
        'incomplete_evidence',
        'probe_cleanup_incomplete',
      ]
    ),
    410: errorResponse('Attempt timed out or probe expired.', [
      'attempt_timed_out',
      'gone',
    ]),
    413: errorResponse(
      `Request JSON exceeded ${CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes} bytes.`,
      ['too_large']
    ),
    426: probeCommonErrors[426],
    429: probeCommonErrors[429],
    500: probeCommonErrors[500],
    503: probeCommonErrors[503],
  },
})
