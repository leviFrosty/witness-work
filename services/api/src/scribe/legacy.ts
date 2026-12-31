import type { MiddlewareHandler } from 'hono'
import type { AppContext, Environment } from '../types'
import { attestationProviders } from '../attestation/providers'

/**
 * Compatibility layer for retired Notes Import routes (`/notes-import` and
 * `/notes-import/*`), kept for v1.42–1.44.1 clients still installed:
 *
 * - `GET /notes-import/status` returns `{ available: false, reason: 'upgrade_required',
 *   capabilities }` so older clients can still read attestation providers when opening
 *   account sessions (newer clients read `GET /attestation/v1/status`).
 * - `GET /notes-import/usage` answers 404, as a server from before the route did.
 *   Older composers read it on every open through the session client, which shows
 *   Update Required over the whole app on a 426; a 404 leaves the composer unavailable
 *   and the rest of the app usable.
 * - Every other `/notes-import` and `/notes-import/*` request answers 426
 *   `upgrade_required` (no `Retry-After`) before rate limits or auth.
 */

export const LEGACY_STATUS_PATH = '/notes-import/status'
export const LEGACY_USAGE_PATH = '/notes-import/usage'

export const upgradeRequiredResponse = (): Response =>
  Response.json(
    { ok: false, error: 'Update required', code: 'upgrade_required' },
    { status: 426 }
  )

const notFoundResponse = (): Response =>
  Response.json({ ok: false, error: 'not_found', code: 'not_found' }, { status: 404 })

export const notesImportCutover =
  (): MiddlewareHandler<{ Bindings: Environment }> => async (context, next) => {
    const read = context.req.method === 'GET'
    if (read && context.req.path === LEGACY_STATUS_PATH) return next()
    if (read && context.req.path === LEGACY_USAGE_PATH) return notFoundResponse()
    return upgradeRequiredResponse()
  }

/**
 * `GET /notes-import/status`: reports Notes Import unavailable (`upgrade_required`)
 * while continuing to advertise attestation `capabilities` for v1.42–1.44.1 clients.
 */
export const handleLegacyNotesImportStatusRequest = (context: AppContext) =>
  context.json(
    {
      available: false as const,
      reason: 'upgrade_required' as const,
      capabilities: attestationProviders(context.env),
    },
    200,
    { 'Cache-Control': 'no-store' }
  )
