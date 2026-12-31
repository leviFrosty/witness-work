import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import {
  CONTINUITY_PROBE_MIGRATION_VERSION,
  CONTINUITY_PROBE_PATHS,
} from '@shared/continuity/probe'
import { signAccountEnvelope } from '@shared/pq/accountEnvelope'
import { derivePqKeypairFromSeed, signProof } from '@shared/pq/proofs'
import { describe, expect, it, vi } from 'vitest'
import { toB64u, utf8 } from '@/lib/bytes'
import { putBackup } from '@/lib/serverAccount/backupClient'
import {
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  newBackupSlotId,
  sealBackup,
} from '@/lib/serverAccount/backupCrypto'
import type { BearerAccountOptions } from '@/lib/serverAccount/client'
import { createBackupContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/backupAdapter'
import {
  deriveProbeKey,
  sealEnvelope,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import { createHttpContinuityProbePort } from '@/lib/serverAccount/continuity/httpProbePort'
import {
  cleanupOrphanedProbe,
  makeProbeHandle,
  runIsolatedProbeRoundtrip,
} from '@/lib/serverAccount/continuity/probe'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import {
  parseOpenedSession,
  refreshSession,
  sendSessionOpen,
} from '@/lib/serverAccount/sessionClient'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

type OwnedWorkerEndpoint = {
  baseUrl: string
  token: string
}

type WorkerCommand = 'up' | 'down'

type WorkerUpOptions = {
  enableContinuityProbeRoutes?: boolean
}

type WorkerRun = {
  directory: string
  persist: string
  state: string
  root: string
}

function workerEnv(directory: string): NodeJS.ProcessEnv {
  return {
    HOME: process.env.HOME,
    NODE_ENV: 'test',
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    CI: '1',
    WRANGLER_SEND_METRICS: 'false',
    WW_VERIFY_RUN_ID: basename(directory),
  }
}

function workerArgs(
  command: WorkerCommand,
  options?: WorkerUpOptions
): string[] {
  return [
    'scripts/verify/dev.mjs',
    command,
    ...(command === 'up' && options?.enableContinuityProbeRoutes
      ? ['--enable-continuity-probe-routes']
      : []),
  ]
}

function runWorker(
  command: WorkerCommand,
  run: WorkerRun,
  options?: WorkerUpOptions
) {
  try {
    execFileSync(process.execPath, workerArgs(command, options), {
      cwd: run.root,
      stdio: 'pipe',
      env: workerEnv(run.directory),
    })
  } catch {
    throw new Error('Local Worker command failed: ' + command)
  }
}

function inspectWorker(run: WorkerRun) {
  let info
  try {
    info = JSON.parse(readFileSync(run.state, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('Cannot read local Worker state')
  }
  if (
    info?.env !== 'dev' ||
    info.root !== run.root ||
    info.persistDir !== run.persist ||
    info.varsFile !== join(run.directory, 'dev.vars.env') ||
    !Number.isSafeInteger(info.pid) ||
    info.pid <= 0
  )
    throw new Error('Unrecognized local Worker state')
  return info
}

async function withIsolatedLocalWorker(
  test: (ctx: {
    persist: string
    up: (options?: WorkerUpOptions) => OwnedWorkerEndpoint
    down: () => void
  }) => Promise<void>,
  launch: (
    command: WorkerCommand,
    run: WorkerRun,
    options?: WorkerUpOptions
  ) => void = runWorker
) {
  const root = realpathSync(resolve('services/api'))
  const local = join(root, '.verify')
  mkdirSync(local, { recursive: true })
  const directory = mkdtempSync(join(local, 'continuity-'))
  const run = {
    directory,
    persist: join(directory, 'wrangler-state'),
    state: join(directory, 'state.json'),
    root,
  }
  let started = false
  const up = (options?: WorkerUpOptions): OwnedWorkerEndpoint => {
    if (started || inspectWorker(run)) throw new Error('Worker already running')
    started = true
    launch('up', run, options)
    const info = inspectWorker(run)
    const expectedProbeRoutes = Boolean(options?.enableContinuityProbeRoutes)
    if (
      !info ||
      typeof info.url !== 'string' ||
      !/^http:\/\/127\.0\.0\.1:879\d$/.test(info.url) ||
      typeof info.tokens?.devBypass !== 'string' ||
      !info.tokens.devBypass ||
      info.continuityProbeRoutesEnabled !== expectedProbeRoutes
    )
      throw new Error('Invalid local Worker endpoint')
    return { baseUrl: info.url, token: info.tokens.devBypass }
  }
  const down = () => {
    const state = inspectWorker(run)
    if (started || state) launch('down', run)
    if (inspectWorker(run)) throw new Error('Worker still owns local storage')
    started = false
  }
  const errors: unknown[] = []
  try {
    await test({ persist: run.persist, up, down })
  } catch (error) {
    errors.push(error)
  } finally {
    try {
      down()
      rmSync(directory, { recursive: true, force: true })
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1)
    throw new AggregateError(errors, 'Worker test and cleanup failed')
}

describe('isolated local Worker lifecycle', () => {
  it('only passes explicit verification settings to the private Worker', () => {
    const env = workerEnv('/unused/continuity-test01')
    expect(env.WW_VERIFY_RUN_ID).toBe('continuity-test01')
    expect(Object.keys(env).sort()).toEqual([
      'CI',
      'HOME',
      'NODE_ENV',
      'PATH',
      'TMPDIR',
      'WRANGLER_SEND_METRICS',
      'WW_VERIFY_RUN_ID',
    ])
    expect(workerArgs('up')).toEqual(['scripts/verify/dev.mjs', 'up'])
    expect(workerArgs('up', { enableContinuityProbeRoutes: true })).toEqual([
      'scripts/verify/dev.mjs',
      'up',
      '--enable-continuity-probe-routes',
    ])
    expect(workerArgs('down', { enableContinuityProbeRoutes: true })).toEqual([
      'scripts/verify/dev.mjs',
      'down',
    ])
  })

  function fakeWorker(
    command: WorkerCommand,
    run: WorkerRun,
    options?: WorkerUpOptions
  ) {
    if (command === 'down') {
      rmSync(run.state, { force: true })
      return
    }
    writeFileSync(
      run.state,
      JSON.stringify({
        env: 'dev',
        root: run.root,
        persistDir: run.persist,
        varsFile: join(run.directory, 'dev.vars.env'),
        pid: 1234,
        url: 'http://127.0.0.1:8791',
        tokens: { devBypass: 'fixture-token' },
        continuityProbeRoutesEnabled: Boolean(
          options?.enableContinuityProbeRoutes
        ),
      })
    )
  }

  it('gives overlapping runs independent state and cleans only the finished run', async () => {
    await withIsolatedLocalWorker(async (first) => {
      first.up()
      const firstState = join(first.persist, '..', 'state.json')
      let secondDir = ''
      await withIsolatedLocalWorker(async (second) => {
        second.up({ enableContinuityProbeRoutes: true })
        secondDir = join(second.persist, '..')
        expect(second.persist).not.toBe(first.persist)
        expect(existsSync(firstState)).toBe(true)
      }, fakeWorker)
      expect(existsSync(secondDir)).toBe(false)
      expect(existsSync(firstState)).toBe(true)
    }, fakeWorker)
  })

  it('rejects mismatched probe-route state and cleans up the owned Worker', async () => {
    let directory = ''
    const launch = vi.fn((command: WorkerCommand, run: WorkerRun) => {
      directory = run.directory
      fakeWorker(command, run, { enableContinuityProbeRoutes: true })
    })
    await expect(
      withIsolatedLocalWorker(async ({ up }) => {
        up()
      }, launch)
    ).rejects.toThrow('Invalid local Worker endpoint')
    expect(launch.mock.calls.map(([op]) => op)).toEqual(['up', 'down'])
    expect(existsSync(directory)).toBe(false)
  })

  it('rejects a non-boolean opt-in marker even when truthy', async () => {
    const launch = (command: WorkerCommand, run: WorkerRun) => {
      fakeWorker(command, run)
      if (command === 'up') {
        const state = inspectWorker(run)
        state.continuityProbeRoutesEnabled = 'false'
        writeFileSync(run.state, JSON.stringify(state))
      }
    }
    await expect(
      withIsolatedLocalWorker(async ({ up }) => {
        up({ enableContinuityProbeRoutes: true })
      }, launch)
    ).rejects.toThrow('Invalid local Worker endpoint')
  })

  it('stops an owned Worker after partial startup and preserves the startup error', async () => {
    let directory = ''
    const launch = vi.fn(
      (command: WorkerCommand, run: WorkerRun, options?: WorkerUpOptions) => {
        directory = run.directory
        fakeWorker(command, run, options)
        if (command === 'up') throw new Error('startup failed')
      }
    )
    await expect(
      withIsolatedLocalWorker(async ({ up }) => {
        up()
      }, launch)
    ).rejects.toThrow('startup failed')
    expect(launch.mock.calls.map(([op]) => op)).toEqual(['up', 'down'])
    expect(existsSync(directory)).toBe(false)
  })

  it.each([
    'foreign',
    'missing root',
    'malformed',
    'failed stop',
    'still running',
  ])(
    'keeps potentially active storage and both failures for %s state',
    async (mode) => {
      let directory = ''
      const launch = vi.fn(
        (command: WorkerCommand, run: WorkerRun, options?: WorkerUpOptions) => {
          directory = run.directory
          if (command === 'down') {
            if (mode === 'failed stop') throw new Error('stop failed')
            return
          }
          fakeWorker(command, run, options)
        }
      )
      try {
        const caught = await withIsolatedLocalWorker(async ({ up }) => {
          up()
          const path = join(directory, 'state.json')
          const info = JSON.parse(readFileSync(path, 'utf8'))
          if (mode === 'foreign') info.persistDir = join(directory, 'foreign')
          if (mode === 'missing root') delete info.root
          writeFileSync(
            path,
            mode === 'malformed' ? '{fixture-token' : JSON.stringify(info)
          )
          throw new Error('original failure')
        }, launch).catch((e: unknown) => e)
        expect(caught).toBeInstanceOf(AggregateError)
        const messages = (caught as AggregateError).errors.map(
          (e: Error) => e.message
        )
        expect(messages).toHaveLength(2)
        expect(messages[0]).toBe('original failure')
        expect(messages.join(' ')).not.toContain('fixture-token')
        expect(existsSync(join(directory, 'state.json'))).toBe(true)
        expect(launch).toHaveBeenCalledTimes(
          mode === 'failed stop' || mode === 'still running' ? 2 : 1
        )
      } finally {
        if (directory) rmSync(directory, { recursive: true, force: true })
      }
    }
  )
})

it.runIf(process.env.WW_PQ_LOCAL_INTEROP === '1')(
  'keeps default probe routes off and isolates overlapping local Workers',
  async () => {
    const postProbe = (baseUrl: string, path: string) =>
      fetch(baseUrl + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          connection: 'close',
        },
        body: '{}',
        redirect: 'error',
      })

    await withIsolatedLocalWorker(async (first) => {
      const { baseUrl } = first.up()
      await withIsolatedLocalWorker(async (second) => {
        const enabled = second.up({ enableContinuityProbeRoutes: true })
        expect(enabled.baseUrl).not.toBe(baseUrl)

        for (const path of Object.values(CONTINUITY_PROBE_PATHS)) {
          const disabledRes = await postProbe(baseUrl, path)
          expect(disabledRes.status).toBe(503)
          expect(disabledRes.headers.get('cache-control')).toBe('no-store')
          expect(await disabledRes.json()).toMatchObject({
            ok: false,
            error: 'disabled',
            code: 'disabled',
          })
        }

        const enabledRes = await postProbe(
          enabled.baseUrl,
          CONTINUITY_PROBE_PATHS.put
        )
        expect(enabledRes.status).toBe(401)
        expect(enabledRes.headers.get('cache-control')).toBe('no-store')
        expect(await enabledRes.json()).toMatchObject({
          ok: false,
          error: 'unauthorized',
          code: 'unauthorized',
        })
      })

      const health = await fetch(baseUrl + '/health', {
        headers: { connection: 'close' },
        redirect: 'error',
      })
      expect(health.status).toBe(200)
      expect(await health.json()).toMatchObject({ status: 'ok' })

      const stillDisabled = await postProbe(baseUrl, CONTINUITY_PROBE_PATHS.put)
      expect(stillDisabled.status).toBe(503)
      expect(await stillDisabled.json()).toMatchObject({
        ok: false,
        error: 'disabled',
        code: 'disabled',
      })
    })
  },
  180000
)

it.runIf(process.env.WW_PQ_LOCAL_INTEROP === '1')(
  'verifies backup transition, continuity probe roundtrip and crash cleanup against local workerd',
  async () => {
    const { DatabaseSync } = await import('node:sqlite')
    await withIsolatedLocalWorker(async ({ persist, up, down }) => {
      const editFixture = <T>(
        edit: (db: InstanceType<typeof DatabaseSync>) => T
      ): T => {
        down()
        const dir = join(persist, 'v3', 'd1', 'miniflare-D1DatabaseObject')
        const files = readdirSync(dir).filter((name) =>
          /^[0-9a-f]{64}\.sqlite$/.test(name)
        )
        if (files.length !== 1) throw new Error('Expected one local D1 fixture')
        const db = new DatabaseSync(join(dir, files[0]), { open: true })
        try {
          db.exec('PRAGMA foreign_keys = ON')
          return edit(db)
        } finally {
          db.close()
        }
      }
      const random = (size: number) => new Uint8Array(randomBytes(size))
      const accountKey = random(32)
      const key = deriveAccountSigningKey(accountKey)
      const fetchImpl: typeof fetch = (url, options) => {
        const headers = new Headers(options?.headers)
        headers.set('connection', 'close')
        return fetch(url, { ...options, headers, redirect: 'error' })
      }
      const legacy = ({ baseUrl, token }: OwnedWorkerEndpoint) =>
        sendSessionOpen(
          { proof: { kind: 'devBypass', token } },
          { baseUrl, key, randomBytes: random, now: Date.now, fetchImpl }
        )
      const bearer = (
        baseUrl: string,
        access: string
      ): BearerAccountOptions => ({
        baseUrl,
        fetchImpl,
        authorize: (run) => run('Bearer ' + access),
      })

      const { accountId } = await legacy(up())
      const pq = await derivePqKeypairFromSeed(random(32))
      const openV2Session = async ({ baseUrl, token }: OwnedWorkerEndpoint) => {
        const payload = utf8(
          JSON.stringify({
            accountPub: key.publicKey,
            nonce: toB64u(random(16)),
            ts: Date.now(),
          })
        )
        const envelope = await signAccountEnvelope(
          'session/open',
          { accountId, keyEpoch: 0, keyGeneration: 1 },
          payload,
          (context) => signProof(context, pq)
        )
        const response = await fetchImpl(baseUrl + '/accounts/v1/sessions', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-ww-dev-bypass': token,
          },
          body: JSON.stringify(envelope),
        })
        expect(response.status).toBe(201)
        const opened = parseOpenedSession(
          await response.json(),
          response.status
        )
        expect(opened.accountId).toBe(accountId)
        return opened
      }

      editFixture((db) => {
        db.prepare(
          'INSERT INTO account_proof_guards(account_id) VALUES (?)'
        ).run(accountId)
      })
      const reserved = up()
      const v1 = await legacy(reserved)
      const slotId = newBackupSlotId(random)
      const blob = sealBackup(
        deriveBackupKey(accountKey),
        {
          v: BACKUP_PLAINTEXT_VERSION,
          deviceName: 'Fixture',
          platform: 'ios',
          createdAt: Date.now(),
          payload: { revision: 3 },
        },
        { accountId, slotId },
        random(24)
      )
      await putBackup(bearer(reserved.baseUrl, v1.accessToken), slotId, blob)
      const capture = (
        baseUrl: string,
        access: string,
        phase: 'before' | 'after'
      ) =>
        createBackupContinuityAdapter({
          bearer: () => bearer(baseUrl, access),
        }).capture({
          accountId,
          accountKey,
          keyHistory: null,
          keyEpoch: 0,
          phase,
          deviceMode: 'returning_device',
          cursor: null,
          existingItems: [],
        })
      const before = await capture(reserved.baseUrl, v1.accessToken, 'before')
      expect(before.items).toHaveLength(1)
      expect(before.items[0].status).toBe('readable')
      editFixture((db) => {
        const row = db
          .prepare(
            'SELECT reserved_at FROM account_proof_guards WHERE account_id=?'
          )
          .get(accountId)
        let elapsed = 1020
        db.function('unixepoch', () => Number(row?.reserved_at) + elapsed)
        const commit = () =>
          db
            .prepare(
              'INSERT INTO account_proofs(account_id, minimum_version, public_key, generation, key_epoch, committed_at) VALUES (?,2,?,1,0,?)'
            )
            .run(accountId, pq.publicKey, Date.now())
        expect(commit).toThrow('proof reservation not ready')
        elapsed++
        commit()
      })
      const committed = up()
      const { baseUrl } = committed
      await expect(legacy(committed)).rejects.toMatchObject({ status: 426 })
      await expect(
        refreshSession(v1.refreshToken, { baseUrl, fetchImpl })
      ).rejects.toMatchObject({ status: 426 })
      await expect(
        capture(baseUrl, v1.accessToken, 'after')
      ).rejects.toMatchObject({ status: 426 })

      const v2 = await openV2Session(committed)
      const fresh = await refreshSession(v2.refreshToken, {
        baseUrl,
        fetchImpl,
      })
      expect('sessionId' in fresh).toBe(false)
      const after = await capture(baseUrl, fresh.accessToken, 'after')
      expect(after.done).toBe(true)
      expect(after.items).toEqual(before.items)

      const disabledWithV2 = await fetchImpl(
        baseUrl + CONTINUITY_PROBE_PATHS.put,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer ' + fresh.accessToken,
          },
          body: '{}',
        }
      )
      expect(disabledWithV2.status).toBe(503)
      expect(disabledWithV2.headers.get('cache-control')).toBe('no-store')
      expect(await disabledWithV2.json()).toMatchObject({
        ok: false,
        error: 'disabled',
        code: 'disabled',
      })

      const cohortId = 'interop-cohort-1'
      const appBuild = '1.52.2+1'
      const appBuildSortKey = '000001.000052.000002.000001'
      const attempt1 = {
        attemptId: toB64u(random(16)),
        challenge: toB64u(random(24)),
        probeObjectToken: toB64u(random(16)),
        attemptNumber: 5,
      }
      const attempt2 = {
        attemptId: toB64u(random(16)),
        challenge: toB64u(random(24)),
        probeObjectToken: toB64u(random(16)),
        attemptNumber: 9,
      }
      const sequenceOffset = 40
      const seedTime = Date.now()
      const assignmentId = editFixture((db) => {
        db.prepare(
          `INSERT INTO continuity_cohorts(
            cohort_id, migration_version, status, stage_order,
            planned_member_count, frozen_member_count,
            created_at, frozen_at, activated_at
          ) VALUES (?, ?, 'active', 1, 1, 1, ?, ?, ?)`
        ).run(
          cohortId,
          CONTINUITY_PROBE_MIGRATION_VERSION,
          seedTime,
          seedTime,
          seedTime
        )
        const inserted = db
          .prepare(
            `INSERT INTO continuity_assignments(
              cohort_id, account_id, migration_version, prior_data, is_canary,
              platform, app_build, current_app_build, outcome,
              current_attempt_id, attempt_count,
              assigned_at, first_started_at, last_activity_at, updated_at
            ) VALUES (?, ?, ?, 1, 0, 'ios', ?, ?, 'in_progress', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            cohortId,
            accountId,
            CONTINUITY_PROBE_MIGRATION_VERSION,
            appBuild,
            appBuild,
            attempt1.attemptId,
            attempt1.attemptNumber,
            seedTime,
            seedTime,
            seedTime,
            seedTime
          )
        const id = Number(inserted.lastInsertRowid)
        db.prepare(
          `INSERT INTO continuity_attempts(
            id, assignment_id, account_id, cohort_id, migration_version,
            attempt_number, is_retry, is_recovery, device_mode,
            target_key_epoch, had_prior_data, platform, app_build,
            app_build_sort_key, idempotency_key, challenge,
            probe_object_token, status, started_at, deadline_at,
            last_observed_at, remediation_watermark
          ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 'returning_device', 0, 1, 'ios', ?, ?, ?, ?, ?, 'started', ?, ?, ?, 0)`
        ).run(
          attempt1.attemptId,
          id,
          accountId,
          cohortId,
          CONTINUITY_PROBE_MIGRATION_VERSION,
          attempt1.attemptNumber,
          appBuild,
          appBuildSortKey,
          'interop-attempt-1',
          attempt1.challenge,
          attempt1.probeObjectToken,
          seedTime,
          seedTime + 30 * 60_000,
          seedTime
        )
        db.prepare(
          `DELETE FROM sqlite_sequence WHERE name = 'continuity_probes'`
        ).run()
        db.prepare(
          `INSERT INTO sqlite_sequence(name, seq) VALUES ('continuity_probes', ?)`
        ).run(sequenceOffset)
        return id
      })

      const probed = up({ enableContinuityProbeRoutes: true })
      const reader = await openV2Session(probed)
      expect(reader.sessionId).not.toBe(v2.sessionId)

      const activeIdentity = {
        accountId,
        keyEpoch: 0,
        keyGeneration: 1,
        protocolVersion: CONTINUITY_PROBE_MIGRATION_VERSION,
        sessionAccepted: true,
      }
      const makeProbePort = (
        endpointUrl: string,
        tokensBySession: Map<string, string>,
        recorded: Array<{
          path: string
          status: number
          cacheControl: string | null
        }>
      ) =>
        createHttpContinuityProbePort({
          baseUrl: endpointUrl,
          expectedAccountId: accountId,
          expectedKeyEpoch: 0,
          expectedKeyGeneration: 1,
          getActiveIdentity: () => activeIdentity,
          resolveSessionBearer: async ({ sessionId }) => {
            const accessToken = tokensBySession.get(sessionId)
            if (!accessToken) return null
            return {
              ...activeIdentity,
              sessionId,
              authorization: 'Bearer ' + accessToken,
            }
          },
          fetchImpl: async (input, init) => {
            const response = await fetchImpl(input, init)
            const path = new URL(
              typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url
            ).pathname
            recorded.push({
              path,
              status: response.status,
              cacheControl: response.headers.get('cache-control'),
            })
            return response
          },
        })

      const roundtripCalls: Array<{
        path: string
        status: number
        cacheControl: string | null
      }> = []
      const roundtripSessions = new Map<string, string>([
        [v2.sessionId, fresh.accessToken],
        [reader.sessionId, reader.accessToken],
      ])
      const roundtripPort = makeProbePort(
        probed.baseUrl,
        roundtripSessions,
        roundtripCalls
      )

      const roundtripOutcome = await runIsolatedProbeRoundtrip({
        port: roundtripPort,
        accountId,
        attemptId: attempt1.attemptId,
        challenge: attempt1.challenge,
        probeObjectToken: attempt1.probeObjectToken,
        writeSessionId: v2.sessionId,
        writeKey: accountKey,
        withReadKey: async (run) =>
          run(new Uint8Array(accountKey), reader.sessionId),
        randomBytes: random,
        now: Date.now,
      })

      expect(roundtripOutcome).toEqual({
        status: 'pass',
        cleanup: 'cleaned',
        objectGeneration: attempt1.attemptNumber,
        checksumMatched: true,
        cleanupConfirmed: true,
        reason: 'ok',
      })
      expect(roundtripCalls).toEqual([
        {
          path: CONTINUITY_PROBE_PATHS.put,
          status: 200,
          cacheControl: 'no-store',
        },
        {
          path: CONTINUITY_PROBE_PATHS.get,
          status: 200,
          cacheControl: 'no-store',
        },
        {
          path: CONTINUITY_PROBE_PATHS.delete,
          status: 200,
          cacheControl: 'no-store',
        },
        {
          path: CONTINUITY_PROBE_PATHS.get,
          status: 200,
          cacheControl: 'no-store',
        },
      ])

      const attempt2SeedTime = Date.now()
      editFixture((db) => {
        const probeRow = db
          .prepare('SELECT * FROM continuity_probes WHERE attempt_id = ?')
          .get(attempt1.attemptId) as Record<string, unknown> | undefined
        expect(probeRow).toBeDefined()
        expect(probeRow?.object_generation).toBe(sequenceOffset + 1)
        expect(probeRow?.object_generation).not.toBe(attempt1.attemptNumber)
        expect(probeRow?.account_id).toBe(accountId)
        expect(probeRow?.migration_version).toBe(
          CONTINUITY_PROBE_MIGRATION_VERSION
        )
        expect(probeRow?.key_epoch).toBe(0)
        expect(probeRow?.committed_generation).toBe(1)
        expect(probeRow?.state).toBe('deleted')
        expect(probeRow?.blob_b64).toBeNull()
        expect(probeRow?.blob_size).toBeNull()
        expect(probeRow?.write_session_id).toBe(v2.sessionId)
        expect(Number(probeRow?.written_at)).toBeGreaterThan(0)
        expect(probeRow?.read_session_id).toBe(reader.sessionId)
        expect(Number(probeRow?.read_at)).toBeGreaterThan(0)
        expect(probeRow?.read_count).toBe(1)
        expect(probeRow?.delete_session_id).toBe(v2.sessionId)
        expect(Number(probeRow?.deleted_at)).toBeGreaterThan(0)
        expect(
          Number(probeRow?.post_delete_absence_confirmed_at)
        ).toBeGreaterThan(0)
        expect(probeRow?.expired_at).toBeNull()

        const attemptRow = db
          .prepare(
            `SELECT status, probe_write_status, probe_read_status,
                    probe_delete_status, client_result_status
             FROM continuity_attempts WHERE id = ?`
          )
          .get(attempt1.attemptId) as Record<string, unknown> | undefined
        expect(attemptRow).toEqual({
          status: 'started',
          probe_write_status: 'pending',
          probe_read_status: 'pending',
          probe_delete_status: 'pending',
          client_result_status: 'pending',
        })

        const assignmentRow = db
          .prepare(
            'SELECT outcome, verified_at FROM continuity_assignments WHERE id = ?'
          )
          .get(assignmentId) as Record<string, unknown> | undefined
        expect(assignmentRow).toEqual({
          outcome: 'in_progress',
          verified_at: null,
        })

        db.prepare(
          `INSERT INTO continuity_attempts(
            id, assignment_id, account_id, cohort_id, migration_version,
            attempt_number, is_retry, is_recovery, device_mode,
            target_key_epoch, had_prior_data, platform, app_build,
            app_build_sort_key, idempotency_key, challenge,
            probe_object_token, status, started_at, deadline_at,
            last_observed_at, remediation_watermark
          ) VALUES (?, ?, ?, ?, ?, ?, 1, 0, 'returning_device', 0, 1, 'ios', ?, ?, ?, ?, ?, 'started', ?, ?, ?, 0)`
        ).run(
          attempt2.attemptId,
          assignmentId,
          accountId,
          cohortId,
          CONTINUITY_PROBE_MIGRATION_VERSION,
          attempt2.attemptNumber,
          appBuild,
          appBuildSortKey,
          'interop-attempt-2',
          attempt2.challenge,
          attempt2.probeObjectToken,
          attempt2SeedTime,
          attempt2SeedTime + 30 * 60_000,
          attempt2SeedTime
        )
        db.prepare(
          `UPDATE continuity_assignments
           SET current_attempt_id = ?, attempt_count = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          attempt2.attemptId,
          attempt2.attemptNumber,
          attempt2SeedTime,
          assignmentId
        )
      })

      const recovery = up({ enableContinuityProbeRoutes: true })
      const writer2 = await openV2Session(recovery)
      const cleaner = await openV2Session(recovery)
      expect(writer2.sessionId).not.toBe(v2.sessionId)
      expect(cleaner.sessionId).not.toBe(writer2.sessionId)
      expect(cleaner.sessionId).not.toBe(v2.sessionId)

      const handle2 = makeProbeHandle(
        attempt2.attemptId,
        attempt2.probeObjectToken
      )
      const crashWriteCalls: Array<{
        path: string
        status: number
        cacheControl: string | null
      }> = []
      const preCrashPort = makeProbePort(
        recovery.baseUrl,
        new Map([[writer2.sessionId, writer2.accessToken]]),
        crashWriteCalls
      )
      const probeKey = deriveProbeKey(accountKey)
      let sealedOrphan: Uint8Array
      try {
        sealedOrphan = sealEnvelope(
          probeKey,
          utf8(
            JSON.stringify({
              v: 1,
              migrationVersion: CONTINUITY_PROBE_MIGRATION_VERSION,
              attemptId: attempt2.attemptId,
              challenge: attempt2.challenge,
              probeObjectToken: attempt2.probeObjectToken,
              marker: toB64u(random(24)),
              createdAt: Date.now(),
            })
          ),
          utf8(
            `ww-account/v1/continuity-probe\n${CONTINUITY_PROBE_MIGRATION_VERSION}\n${accountId}\n${attempt2.attemptId}\n${attempt2.challenge}\n${attempt2.probeObjectToken}\n${handle2}`
          ),
          random(24)
        )
      } finally {
        zeroizeBytes(probeKey)
      }

      const orphanPut = await preCrashPort.put(handle2, sealedOrphan, {
        migrationVersion: CONTINUITY_PROBE_MIGRATION_VERSION,
        attemptId: attempt2.attemptId,
        challenge: attempt2.challenge,
        probeObjectToken: attempt2.probeObjectToken,
        sessionId: writer2.sessionId,
      })
      expect(orphanPut.objectGeneration).toBe(attempt2.attemptNumber)
      expect(crashWriteCalls).toEqual([
        {
          path: CONTINUITY_PROBE_PATHS.put,
          status: 200,
          cacheControl: 'no-store',
        },
      ])

      const cleanupCalls: Array<{
        path: string
        status: number
        cacheControl: string | null
      }> = []
      const postCrashPort = makeProbePort(
        recovery.baseUrl,
        new Map([[cleaner.sessionId, cleaner.accessToken]]),
        cleanupCalls
      )
      const cleanupResult = await cleanupOrphanedProbe(postCrashPort, handle2, {
        sessionId: cleaner.sessionId,
        migrationVersion: CONTINUITY_PROBE_MIGRATION_VERSION,
        attemptId: attempt2.attemptId,
        challenge: attempt2.challenge,
        probeObjectToken: attempt2.probeObjectToken,
      })
      expect(cleanupResult).toBe('cleaned')
      expect(cleanupCalls).toEqual([
        {
          path: CONTINUITY_PROBE_PATHS.delete,
          status: 200,
          cacheControl: 'no-store',
        },
        {
          path: CONTINUITY_PROBE_PATHS.get,
          status: 200,
          cacheControl: 'no-store',
        },
      ])

      editFixture((db) => {
        const probeRow = db
          .prepare('SELECT * FROM continuity_probes WHERE attempt_id = ?')
          .get(attempt2.attemptId) as Record<string, unknown> | undefined
        expect(probeRow).toBeDefined()
        expect(probeRow?.object_generation).toBe(sequenceOffset + 2)
        expect(probeRow?.object_generation).not.toBe(attempt2.attemptNumber)
        expect(probeRow?.account_id).toBe(accountId)
        expect(probeRow?.migration_version).toBe(
          CONTINUITY_PROBE_MIGRATION_VERSION
        )
        expect(probeRow?.key_epoch).toBe(0)
        expect(probeRow?.committed_generation).toBe(1)
        expect(probeRow?.state).toBe('deleted')
        expect(probeRow?.blob_b64).toBeNull()
        expect(probeRow?.blob_size).toBeNull()
        expect(probeRow?.write_session_id).toBe(writer2.sessionId)
        expect(Number(probeRow?.written_at)).toBeGreaterThan(0)
        expect(probeRow?.read_session_id).toBeNull()
        expect(probeRow?.read_at).toBeNull()
        expect(probeRow?.read_count).toBe(0)
        expect(probeRow?.delete_session_id).toBe(cleaner.sessionId)
        expect(Number(probeRow?.deleted_at)).toBeGreaterThan(0)
        expect(
          Number(probeRow?.post_delete_absence_confirmed_at)
        ).toBeGreaterThan(0)
        expect(probeRow?.expired_at).toBeNull()

        const attemptRow = db
          .prepare(
            `SELECT status, probe_write_status, probe_read_status,
                    probe_delete_status, client_result_status
             FROM continuity_attempts WHERE id = ?`
          )
          .get(attempt2.attemptId) as Record<string, unknown> | undefined
        expect(attemptRow).toEqual({
          status: 'started',
          probe_write_status: 'pending',
          probe_read_status: 'pending',
          probe_delete_status: 'pending',
          client_result_status: 'pending',
        })

        const assignmentRow = db
          .prepare(
            'SELECT outcome, verified_at FROM continuity_assignments WHERE id = ?'
          )
          .get(assignmentId) as Record<string, unknown> | undefined
        expect(assignmentRow).toEqual({
          outcome: 'in_progress',
          verified_at: null,
        })
      })
    })
  },
  300000
)
