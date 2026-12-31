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

function runWorker(command: WorkerCommand, run: WorkerRun) {
  try {
    execFileSync(process.execPath, ['scripts/verify/dev.mjs', command], {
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
    up: () => OwnedWorkerEndpoint
    down: () => void
  }) => Promise<void>,
  launch = runWorker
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
  const up = (): OwnedWorkerEndpoint => {
    if (started || inspectWorker(run)) throw new Error('Worker already running')
    started = true
    launch('up', run)
    const info = inspectWorker(run)
    if (
      !info ||
      typeof info.url !== 'string' ||
      !/^http:\/\/127\.0\.0\.1:879\d$/.test(info.url) ||
      typeof info.tokens?.devBypass !== 'string' ||
      !info.tokens.devBypass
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
  })

  function fakeWorker(command: WorkerCommand, run: WorkerRun) {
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
      })
    )
  }

  it('gives overlapping runs independent state and cleans only the finished run', async () => {
    await withIsolatedLocalWorker(async (first) => {
      first.up()
      const firstState = join(first.persist, '..', 'state.json')
      let secondDir = ''
      await withIsolatedLocalWorker(async (second) => {
        second.up()
        secondDir = join(second.persist, '..')
        expect(second.persist).not.toBe(first.persist)
        expect(existsSync(firstState)).toBe(true)
      }, fakeWorker)
      expect(existsSync(secondDir)).toBe(false)
      expect(existsSync(firstState)).toBe(true)
    }, fakeWorker)
  })

  it('stops an owned Worker after partial startup and preserves the startup error', async () => {
    let directory = ''
    const launch = vi.fn((command: WorkerCommand, run: WorkerRun) => {
      directory = run.directory
      fakeWorker(command, run)
      if (command === 'up') throw new Error('startup failed')
    })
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
      const launch = vi.fn((command: WorkerCommand, run: WorkerRun) => {
        directory = run.directory
        if (command === 'down') {
          if (mode === 'failed stop') throw new Error('stop failed')
          return
        }
        fakeWorker(command, run)
      })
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
  'keeps the first local Worker healthy while another starts and stops',
  async () => {
    await withIsolatedLocalWorker(async (first) => {
      const { baseUrl } = first.up()
      await withIsolatedLocalWorker(async (second) => {
        expect(second.up().baseUrl).not.toBe(baseUrl)
      })
      const response = await fetch(baseUrl + '/health', {
        headers: { connection: 'close' },
        redirect: 'error',
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'ok' })
    })
  },
  180000
)

it.runIf(process.env.WW_PQ_LOCAL_INTEROP === '1')(
  'retains the same backup through local workerd reservation, v1 session rejection and v2 sign-in',
  async () => {
    const { DatabaseSync } = await import('node:sqlite')
    await withIsolatedLocalWorker(async ({ persist, up, down }) => {
      const editFixture = (
        edit: (db: InstanceType<typeof DatabaseSync>) => void
      ) => {
        down()
        const dir = join(persist, 'v3', 'd1', 'miniflare-D1DatabaseObject')
        const files = readdirSync(dir).filter((name) =>
          /^[0-9a-f]{64}\.sqlite$/.test(name)
        )
        if (files.length !== 1) throw new Error('Expected one local D1 fixture')
        const db = new DatabaseSync(join(dir, files[0]), { open: true })
        try {
          db.exec('PRAGMA foreign_keys = ON')
          edit(db)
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
      const { baseUrl, token } = committed
      await expect(legacy(committed)).rejects.toMatchObject({ status: 426 })
      await expect(
        refreshSession(v1.refreshToken, { baseUrl, fetchImpl })
      ).rejects.toMatchObject({ status: 426 })
      await expect(
        capture(baseUrl, v1.accessToken, 'after')
      ).rejects.toMatchObject({ status: 426 })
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
      const response = await fetch(baseUrl + '/accounts/v1/sessions', {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          'x-ww-dev-bypass': token,
        },
        body: JSON.stringify(envelope),
      })
      expect(response.status).toBe(201)
      const v2 = parseOpenedSession(await response.json(), response.status)
      expect(v2.accountId === accountId).toBe(true)
      const fresh = await refreshSession(v2.refreshToken, {
        baseUrl,
        fetchImpl,
      })
      const after = await capture(baseUrl, fresh.accessToken, 'after')
      expect(after.done).toBe(true)
      expect(after.items).toEqual(before.items)
    })
  },
  240000
)
