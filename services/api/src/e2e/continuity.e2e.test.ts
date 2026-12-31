import { afterAll, describe, expect, it } from 'vitest'
import { bytesToBase64Url } from '../crypto'
import { ADMIN_TOKEN, http, writeTranscript } from '../test/e2e'

/**
 * Isolated local Worker + local D1 end-to-end verification for
 * `/admin/continuity/*` rollout controls and aggregate dashboard.
 */

afterAll(() => {
  writeTranscript('continuity')
})

const randomAccountId = () =>
  bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))

describe('/admin/continuity (isolated local worker)', () => {
  it('returns identical 404 for missing and wrong admin tokens', async () => {
    const missing = await http('GET', '/admin/continuity/dashboard')
    expect(missing.status).toBe(404)
    expect(missing.body).toEqual({
      ok: false,
      error: 'not_found',
      code: 'not_found',
    })

    const wrong = await http('GET', '/admin/continuity/dashboard', {
      headers: { 'x-ww-admin-token': 'wrong-token' },
    })
    expect(wrong.status).toBe(404)
    expect(wrong.body).toEqual(missing.body)
  })

  describe.skipIf(!ADMIN_TOKEN)('with the launcher admin token', () => {
    const auth = () => ({ 'x-ww-admin-token': ADMIN_TOKEN ?? '' })

    it('creates, freezes, enforces frozen denominator & cohort immutability, reads aggregate dashboard, and keeps account IDs out of responses', async () => {
      const suffix = `${Date.now()}`
      const cohortId = `e2e-cont-${suffix.slice(-8)}`
      const accountA = randomAccountId()
      const accountB = randomAccountId()

      // Freeze single migration-wide denominator (idempotent across reruns: 200 or 409 already frozen).
      const pop = await http('POST', '/admin/continuity/population/freeze', {
        headers: auth(),
        body: {
          eligibleWithDataPopulation: 100,
          eligibleNoDataPopulation: 20,
          confirm: 'FREEZE_ELIGIBLE_POPULATION',
        },
      })
      expect([200, 409]).toContain(pop.status)

      const created = await http('POST', '/admin/continuity/cohorts', {
        headers: auth(),
        body: { cohortId, plannedMemberCount: 10 },
      })
      expect(created.status).toBe(201)
      expect(created.body).toMatchObject({
        ok: true,
        cohort: { cohortId, migrationVersion: 2, status: 'draft' },
      })

      const added = await http('POST', '/admin/continuity/cohorts/members', {
        headers: auth(),
        body: {
          cohortId,
          members: [
            {
              accountId: accountA,
              priorData: true,
              isCanary: true,
              platform: 'ios',
              appBuild: '1.50.0+1',
            },
            {
              accountId: accountB,
              priorData: false,
              isCanary: true,
              platform: 'web',
              appBuild: '1.50.0+1',
            },
          ],
        },
      })
      expect(added.status).toBe(200)
      expect(added.body).toEqual({
        ok: true,
        cohortId,
        addedCount: 2,
        assignedCount: 2,
        plannedMemberCount: 10,
      })
      expect(JSON.stringify(added.body)).not.toContain(accountA)
      expect(JSON.stringify(added.body)).not.toContain(accountB)

      const beforeDash = await http(
        'GET',
        `/admin/continuity/dashboard?cohortId=${cohortId}`,
        { headers: auth() }
      )
      expect(beforeDash.status).toBe(200)
      const stateVersion = (
        beforeDash.body as {
          dashboard: { rollout: { stateVersion: number } }
        }
      ).dashboard.rollout.stateVersion

      // Draft cohort cannot be expanded before freeze.
      const draftExpand = await http(
        'POST',
        '/admin/continuity/rollout/expand',
        {
          headers: auth(),
          body: {
            cohortId,
            expectedStateVersion: stateVersion,
            confirm: 'EXPAND_ROLLOUT',
          },
        }
      )
      expect(draftExpand.status).toBe(409)
      expect(draftExpand.body).toMatchObject({
        ok: false,
        code: 'cohort_not_frozen',
      })

      // Freeze cohort.
      const frozen = await http('POST', '/admin/continuity/cohorts/freeze', {
        headers: auth(),
        body: { cohortId },
      })
      expect(frozen.status).toBe(200)
      expect(frozen.body).toMatchObject({
        ok: true,
        cohort: { cohortId, status: 'frozen', frozenMemberCount: 2 },
      })

      // Frozen cohort rejects further member edits.
      const postFreezeAdd = await http(
        'POST',
        '/admin/continuity/cohorts/members',
        {
          headers: auth(),
          body: {
            cohortId,
            members: [
              {
                accountId: randomAccountId(),
                priorData: true,
                platform: 'android',
                appBuild: '1.50.0+1',
              },
            ],
          },
        }
      )
      expect(postFreezeAdd.status).toBe(409)
      expect(postFreezeAdd.body).toMatchObject({
        ok: false,
        code: 'cohort_frozen',
      })

      // Read aggregate dashboard and verify zero account IDs appear.
      const dash = await http(
        'GET',
        `/admin/continuity/dashboard?cohortId=${cohortId}`,
        { headers: auth() }
      )
      expect(dash.status).toBe(200)
      expect(dash.body).toMatchObject({
        ok: true,
        dashboard: {
          totals: {
            eligibleWithDataPopulation: 100,
            assignedTotal: 2,
            assignedWithData: 1,
            assignedNoData: 1,
            notStartedCount: 2,
            missingCount: 2,
            coverageRate: 0,
          },
        },
      })
      const raw = JSON.stringify(dash.body)
      expect(raw).not.toContain(accountA)
      expect(raw).not.toContain(accountB)

      const swept = await http('POST', '/admin/continuity/sweep-timeouts', {
        headers: auth(),
      })
      expect(swept.status).toBe(200)
      expect(swept.body).toMatchObject({ ok: true })
    })
  })
})

describe('/accounts/v1/continuity/probe/* (default off on isolated local worker)', () => {
  it('keeps probe put, get, delete, and report disabled by default with 503 no-store and documents report in OpenAPI', async () => {
    for (const path of [
      '/accounts/v1/continuity/probe/put',
      '/accounts/v1/continuity/probe/get',
      '/accounts/v1/continuity/probe/delete',
      '/accounts/v1/continuity/probe/report',
    ]) {
      const res = await http('POST', path, { body: {} })
      expect(res.status, path).toBe(503)
      expect(res.body, path).toEqual({
        ok: false,
        error: 'disabled',
        code: 'disabled',
        retryAfter: 60,
      })
      expect(res.headers.get('retry-after'), path).toBe('60')
      expect(res.headers.get('cache-control'), path).toBe('no-store')
    }

    const openapi = await http('GET', '/openapi.json')
    expect(openapi.status).toBe(200)
    const spec = openapi.body as {
      paths?: Record<string, Record<string, unknown>>
    }
    expect(spec.paths?.['/accounts/v1/continuity/probe/report']?.post).toBeDefined()
  })
})
