import { Hono } from 'hono'
import { timingSafeEqual } from '../crypto'
import { apiError } from '../errors'
import type { AppContext, AppEnv } from '../types'
import { isCohortId } from './contracts'
import { getContinuityDashboard } from './dashboard'
import { continuityDb } from './guard'
import { sweepTimedOutAttempts } from './observations'
import {
  continuityAcknowledgeIncidentDocs,
  continuityAddMembersDocs,
  continuityCreateCohortDocs,
  continuityDashboardDocs,
  continuityExpandRolloutDocs,
  continuityFreezeCohortDocs,
  continuityFreezePopulationDocs,
  continuityPauseRolloutDocs,
  continuityRecordRemediationDocs,
  continuityReopenPreExistingDocs,
  continuityResumeRolloutDocs,
  continuitySweepTimeoutsDocs,
} from './openapi'
import {
  acknowledgeIncident,
  addDraftCohortMembers,
  createDraftCohort,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  pauseRollout,
  recordRemediation,
  reopenPreExistingIssue,
  resumeRollout,
  type RolloutControlError,
} from './rollout'

/**
 * Maintainer-only post-quantum migration continuity controls and aggregate
 * dashboard, mounted at `/admin/continuity` (behind the existing `admin` rate
 * limiter and `x-ww-admin-token` auth). Missing/wrong tokens and workers
 * without `ACCOUNTS_DB` all answer 404 `not_found` (fail-closed).
 */

const NO_STORE = { 'Cache-Control': 'no-store' } as const

const notFound = () => apiError(404, 'not_found', { headers: NO_STORE })
const badRequest = (message: string) =>
  apiError(400, 'bad_request', { message, headers: NO_STORE })

const authorized = (c: AppContext): boolean => {
  const expected = c.env.ADMIN_API_TOKEN
  const supplied = c.req.header('x-ww-admin-token') ?? ''
  return Boolean(expected) && timingSafeEqual(supplied, expected!)
}

const readBody = async (
  c: AppContext
): Promise<Record<string, unknown> | null> => {
  try {
    const body: unknown = await c.req.json()
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const controlErrorResponse = (error: RolloutControlError): Response =>
  apiError(error.status, error.code, {
    message: error.message,
    headers: NO_STORE,
    extras: {
      ...(error.expansionGate ? { expansionGate: error.expansionGate } : {}),
      ...(error.resumeGate ? { resumeGate: error.resumeGate } : {}),
    },
  })

const handleDashboard = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const cohortId = c.req.query('cohortId')
  if (cohortId !== undefined && !isCohortId(cohortId)) {
    return badRequest('Invalid cohortId')
  }
  const includeDraftsParam = c.req.query('includeDrafts')
  if (
    includeDraftsParam !== undefined &&
    includeDraftsParam !== 'true' &&
    includeDraftsParam !== 'false'
  ) {
    return badRequest('includeDrafts must be true or false')
  }
  const dashboard = await getContinuityDashboard(c.env, {
    cohortId,
    includeDrafts: includeDraftsParam === 'true',
  })
  return c.json({ ok: true, dashboard }, 200, NO_STORE)
}

const handleFreezePopulation = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await freezeMigrationPopulation(
    continuityDb(c.env.ACCOUNTS_DB),
    {
      eligibleWithDataPopulation: body.eligibleWithDataPopulation,
      eligibleNoDataPopulation: body.eligibleNoDataPopulation,
      confirm: body.confirm,
    }
  )
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleCreateCohort = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await createDraftCohort(continuityDb(c.env.ACCOUNTS_DB), {
    cohortId: body.cohortId,
    plannedMemberCount: body.plannedMemberCount,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 201, NO_STORE)
}

const handleAddMembers = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await addDraftCohortMembers(continuityDb(c.env.ACCOUNTS_DB), {
    cohortId: body.cohortId,
    members: body.members,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleFreezeCohort = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await freezeCohort(continuityDb(c.env.ACCOUNTS_DB), {
    cohortId: body.cohortId,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleExpandRollout = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await expandRolloutToCohort(continuityDb(c.env.ACCOUNTS_DB), {
    cohortId: body.cohortId,
    expectedStateVersion: body.expectedStateVersion,
    confirm: body.confirm,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handlePauseRollout = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await pauseRollout(continuityDb(c.env.ACCOUNTS_DB), {
    expectedStateVersion: body.expectedStateVersion,
    reason: body.reason,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleAcknowledgeIncident = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await acknowledgeIncident(continuityDb(c.env.ACCOUNTS_DB), {
    incidentNumber: body.incidentNumber,
    acknowledgedCode: body.acknowledgedCode,
    confirm: body.confirm,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleRecordRemediation = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await recordRemediation(continuityDb(c.env.ACCOUNTS_DB), {
    incidentNumber: body.incidentNumber,
    remediationCode: body.remediationCode,
    fixedAppBuild: body.fixedAppBuild,
    confirm: body.confirm,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleResumeRollout = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await resumeRollout(continuityDb(c.env.ACCOUNTS_DB), {
    expectedStateVersion: body.expectedStateVersion,
    expectedPauseIncidentNumber: body.expectedPauseIncidentNumber,
    confirm: body.confirm,
    reason: body.reason,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleReopenPreExisting = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const body = await readBody(c)
  if (!body) return badRequest('Invalid JSON')
  const result = await reopenPreExistingIssue(continuityDb(c.env.ACCOUNTS_DB), {
    accountId: body.accountId,
    repairCode: body.repairCode,
    confirm: body.confirm,
  })
  if (!result.ok) return controlErrorResponse(result)
  return c.json(result, 200, NO_STORE)
}

const handleSweepTimeouts = async (c: AppContext): Promise<Response> => {
  if (!authorized(c) || !c.env.ACCOUNTS_DB) return notFound()
  const result = await sweepTimedOutAttempts(c.env)
  if (!result.ok) {
    return apiError(500, 'server_error', { headers: NO_STORE })
  }
  return c.json(result, 200, NO_STORE)
}

/** Mounted at `/admin/continuity` (behind the `admin` rate limit). */
export const createContinuityAdminRoutes = () => {
  const routes = new Hono<AppEnv>()
  routes.get('/dashboard', continuityDashboardDocs, handleDashboard)
  routes.post(
    '/population/freeze',
    continuityFreezePopulationDocs,
    handleFreezePopulation
  )
  routes.post('/cohorts', continuityCreateCohortDocs, handleCreateCohort)
  routes.post('/cohorts/members', continuityAddMembersDocs, handleAddMembers)
  routes.post('/cohorts/freeze', continuityFreezeCohortDocs, handleFreezeCohort)
  routes.post('/rollout/expand', continuityExpandRolloutDocs, handleExpandRollout)
  routes.post('/rollout/pause', continuityPauseRolloutDocs, handlePauseRollout)
  routes.post(
    '/incidents/acknowledge',
    continuityAcknowledgeIncidentDocs,
    handleAcknowledgeIncident
  )
  routes.post(
    '/remediations',
    continuityRecordRemediationDocs,
    handleRecordRemediation
  )
  routes.post('/rollout/resume', continuityResumeRolloutDocs, handleResumeRollout)
  routes.post(
    '/pre-existing/reopen',
    continuityReopenPreExistingDocs,
    handleReopenPreExisting
  )
  routes.post('/sweep-timeouts', continuitySweepTimeoutsDocs, handleSweepTimeouts)
  return routes
}
