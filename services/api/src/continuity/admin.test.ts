import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../app'
import { bytesToBase64Url } from '../crypto'
import { makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import {
  beginRecoveryVerificationAttempt,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  observeCleanDeviceRecovery,
  observeFreshV2Login,
  observeIsolatedProbe,
  observeMembershipCheck,
  observeReadRevisions,
  recordClientVerificationResult,
  recordConfirmedIncident,
  stageMigrationStart,
} from './index'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const ADMIN_TOKEN = 'test-continuity-admin-secret-0123456789'
const V2 = CONTINUITY_MIGRATION_VERSION

let d1: MemoryD1 & D1Database
let workerEnv: Record<string, unknown>

const acct = (n: number) => {
  const bytes = new Uint8Array(16)
  bytes[0] = n
  bytes.fill(0x33, 1)
  return bytesToBase64Url(bytes)
}

const req = async (
  method: 'GET' | 'POST',
  path: string,
  options: { token?: string; body?: unknown; env?: Record<string, unknown> } = {}
) => {
  const headers: Record<string, string> = {
    'cf-connecting-ip': '198.18.0.10',
  }
  if (options.token !== undefined) headers['x-ww-admin-token'] = options.token
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(
    path,
    {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    },
    (options.env ?? workerEnv) as never
  )
  return {
    status: res.status,
    cacheControl: res.headers.get('cache-control'),
    body: (await res.json()) as Record<string, unknown>,
  }
}

beforeEach(() => {
  d1 = makeMemoryD1()
  workerEnv = {
    ADMIN_API_TOKEN: ADMIN_TOKEN,
    ACCOUNTS_DB: d1,
    RATE_LIMITER: { limit: async () => ({ success: true }) },
  }
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('/admin/continuity protected HTTP routes', () => {
  it('returns 404 fail-closed on missing token, wrong token, or missing ACCOUNTS_DB', async () => {
    for (const path of [
      '/admin/continuity/dashboard',
      '/admin/continuity/population/freeze',
      '/admin/continuity/cohorts',
      '/admin/continuity/cohorts/members',
      '/admin/continuity/cohorts/freeze',
      '/admin/continuity/rollout/expand',
      '/admin/continuity/rollout/pause',
      '/admin/continuity/incidents/acknowledge',
      '/admin/continuity/remediations',
      '/admin/continuity/rollout/resume',
      '/admin/continuity/pre-existing/reopen',
      '/admin/continuity/sweep-timeouts',
    ]) {
      const method = path.endsWith('/dashboard') ? 'GET' : 'POST'
      const noToken = await req(method, path)
      expect(noToken.status, path).toBe(404)
      expect(noToken.body).toEqual({
        ok: false,
        error: 'not_found',
        code: 'not_found',
      })

      const wrongToken = await req(method, path, { token: 'wrong' })
      expect(wrongToken.status, path).toBe(404)
      expect(wrongToken.body).toEqual(noToken.body)

      const noDb = await req(method, path, {
        token: ADMIN_TOKEN,
        env: { ...workerEnv, ACCOUNTS_DB: undefined },
      })
      expect(noDb.status, path).toBe(404)
    }
  })

  it('runs full protected rollout admin workflow including frozen denominator, denied early resume, remediation, reverification, canary rerun, and zero PII', async () => {
    const a1 = acct(1)
    const a2 = acct(2)

    expect(
      await req('POST', '/admin/continuity/population/freeze', {
        token: ADMIN_TOKEN,
        body: {
          eligibleWithDataPopulation: 50,
          eligibleNoDataPopulation: 10,
          confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
        },
      })
    ).toMatchObject({
      status: 200,
      body: {
        ok: true,
        population: { eligibleWithDataPopulation: 50, stateVersion: 1 },
      },
    })

    expect(
      await req('POST', '/admin/continuity/cohorts', {
        token: ADMIN_TOKEN,
        body: { cohortId: 'http-canary', plannedMemberCount: 10 },
      })
    ).toMatchObject({
      status: 201,
      body: { ok: true, cohort: { cohortId: 'http-canary', status: 'draft' } },
    })

    const addRes = await req('POST', '/admin/continuity/cohorts/members', {
      token: ADMIN_TOKEN,
      body: {
        cohortId: 'http-canary',
        members: [
          {
            accountId: a1,
            priorData: true,
            isCanary: true,
            platform: 'ios',
            appBuild: '1.49.0+1',
          },
          {
            accountId: a2,
            priorData: false,
            isCanary: true,
            platform: 'web',
            appBuild: '1.49.0+1',
          },
        ],
      },
    })
    expect(addRes.status).toBe(200)
    expect(addRes.body).toEqual({
      ok: true,
      cohortId: 'http-canary',
      addedCount: 2,
      assignedCount: 2,
      plannedMemberCount: 10,
    })
    expect(JSON.stringify(addRes.body)).not.toContain(a1)
    expect(JSON.stringify(addRes.body)).not.toContain(a2)

    expect(
      await req('POST', '/admin/continuity/cohorts/freeze', {
        token: ADMIN_TOKEN,
        body: { cohortId: 'http-canary' },
      })
    ).toMatchObject({
      status: 200,
      body: {
        ok: true,
        cohort: {
          cohortId: 'http-canary',
          status: 'frozen',
          frozenMemberCount: 2,
        },
      },
    })

    expect(
      await req('POST', '/admin/continuity/rollout/expand', {
        token: ADMIN_TOKEN,
        body: {
          cohortId: 'http-canary',
          expectedStateVersion: 1,
          confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        },
      })
    ).toMatchObject({
      status: 200,
      body: {
        ok: true,
        rollout: {
          status: 'active',
          stateVersion: 2,
          activeCohortId: 'http-canary',
          stageOrder: 1,
        },
      },
    })

    // Start a1 then trigger confirmed incident pausing rollout.
    const started = await stageMigrationStart(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        idempotencyKey: 'http-start-1',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 2,
      }
    )
    if (!started.ok) throw new Error('expected ok')

    await recordConfirmedIncident(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        incidentClass: 'accepted_downgrade',
        summaryCode: 'v1_token_accepted',
        dedupKey: 'http-sim-inc-1',
        accountId: a1,
        attemptId: started.attemptId,
      }
    )

    // Acknowledge alone does NOT unlock resume!
    await req('POST', '/admin/continuity/incidents/acknowledge', {
      token: ADMIN_TOKEN,
      body: {
        incidentNumber: 1,
        acknowledgedCode: 'downgrade_guard_patched',
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
      },
    })
    const deniedAfterAck = await req('POST', '/admin/continuity/rollout/resume', {
      token: ADMIN_TOKEN,
      body: {
        expectedStateVersion: 3,
        expectedPauseIncidentNumber: 1,
        confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
        reason: 'too_early',
      },
    })
    expect(deniedAfterAck.status).toBe(409)
    expect(deniedAfterAck.body.code).toBe('remediation_required')

    // Record remediation -> bumps stateVersion to 4 and sets minAppBuild.
    expect(
      await req('POST', '/admin/continuity/remediations', {
        token: ADMIN_TOKEN,
        body: {
          incidentNumber: 1,
          remediationCode: 'reject_v1_patch',
          fixedAppBuild: '1.49.1+2',
          confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        },
      })
    ).toMatchObject({
      status: 200,
      body: {
        ok: true,
        remediation: { minAppBuild: '1.49.1+2', stateVersion: 4 },
      },
    })

    // Reverify affected canary account via genuine clean-device restore AFTER remediation.
    const rec = await beginRecoveryVerificationAttempt(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        idempotencyKey: 'http-rec-canary',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 2,
        appBuild: '1.49.1+2',
      }
    )
    if (!rec.ok) throw new Error('expected recovery ok')
    await observeFreshV2Login(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        dedupKey: 'hr-login',
        outcome: 'passed',
        observedProtocolVersion: 2,
        observedKeyEpoch: 2,
        freshSignIn: true,
      }
    )
    await observeCleanDeviceRecovery(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        challenge: rec.challenge,
        dedupKey: 'hr-clean',
        observedKeyEpoch: 2,
        noCachedKeysConfirmed: true,
        recoveryProofVerified: true,
        freshV2SignInVerified: true,
        recoveryMethod: 'passkey_prf',
      }
    )
    await observeReadRevisions(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        dedupKey: 'hr-rev',
        observedKeyEpoch: 2,
        expectedRevisionCount: 4,
        observedRevisionCount: 4,
        expectedRevisionSetMatched: true,
        generationMatched: true,
        checksumMatched: true,
        inventoryComplete: true,
      }
    )
    await observeIsolatedProbe(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        probeObjectToken: rec.probeObjectToken,
        dedupKey: 'hr-pw',
        observedKeyEpoch: 2,
        phase: 'write',
        outcome: 'passed',
        objectGeneration: 1,
      }
    )
    await observeIsolatedProbe(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        probeObjectToken: rec.probeObjectToken,
        dedupKey: 'hr-pr',
        observedKeyEpoch: 2,
        phase: 'read',
        outcome: 'passed',
        objectGeneration: 1,
        checksumMatched: true,
      }
    )
    await observeIsolatedProbe(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        probeObjectToken: rec.probeObjectToken,
        dedupKey: 'hr-pd',
        observedKeyEpoch: 2,
        phase: 'delete',
        outcome: 'passed',
        cleanupConfirmed: true,
      }
    )
    await observeMembershipCheck(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        dedupKey: 'hr-mem',
        observedKeyEpoch: 2,
        expectedMembershipCount: 1,
        observedMembershipCount: 1,
        expectedMemberSetMatched: true,
        generationMatched: true,
        permissionSetMatched: true,
        coverageComplete: true,
      }
    )
    await recordClientVerificationResult(
      { ACCOUNTS_DB: d1 },
      {
        migrationVersion: V2,
        accountId: a1,
        attemptId: rec.attemptId,
        challenge: rec.challenge,
        dedupKey: 'hr-client',
        observedKeyEpoch: 2,
        outcome: 'passed',
      }
    )

    // Resume now succeeds with stickyIncidentTotal preserved.
    expect(
      await req('POST', '/admin/continuity/rollout/resume', {
        token: ADMIN_TOKEN,
        body: {
          expectedStateVersion: 4,
          expectedPauseIncidentNumber: 1,
          confirm: CONTINUITY_CONFIRMATIONS.resumeStarts,
          reason: 'remediated_and_verified',
        },
      })
    ).toMatchObject({
      status: 200,
      body: {
        ok: true,
        rollout: {
          status: 'active',
          stateVersion: 5,
          minAppBuild: '1.49.1+2',
          stickyIncidentTotal: 1,
        },
      },
    })

    const finalDash = await req('GET', '/admin/continuity/dashboard', {
      token: ADMIN_TOKEN,
    })
    expect(finalDash.status).toBe(200)
    expect(finalDash.cacheControl).toBe('no-store')
    expect(finalDash.body).toMatchObject({
      ok: true,
      dashboard: {
        rollout: {
          status: 'active',
          pauseFirstIncidentNumber: null,
          pauseIncidentNumber: null,
          stickyIncidentTotal: 1,
        },
      },
    })
    const raw = JSON.stringify(finalDash.body)
    expect(raw).not.toContain(a1)
    expect(raw).not.toContain(a2)

    // Pre-existing reopen endpoint rejects non-pre_existing accounts without echoing accountId.
    const reopenRes = await req('POST', '/admin/continuity/pre-existing/reopen', {
      token: ADMIN_TOKEN,
      body: {
        accountId: a1,
        repairCode: 'manual_repair',
        confirm: CONTINUITY_CONFIRMATIONS.reopenPreExisting,
      },
    })
    expect(reopenRes.status).toBe(409)
    expect(reopenRes.body.code).toBe('not_pre_existing_issue')
    expect(JSON.stringify(reopenRes.body)).not.toContain(a1)
  })
})
