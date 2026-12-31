import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { derivePqKeypairFromSeed, signProof } from '@shared/pq/proofs'
import { expect, it, vi } from 'vitest'
import type {
  BearerAccountOptions,
  SignedAccountOptions,
} from '@/lib/serverAccount/client'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import { sendSessionOpen } from '@/lib/serverAccount/sessionClient'
import {
  askSyncRequest,
  listSyncSlots,
} from '@/lib/syncTransport/server/syncClient'
import { percentile } from './stats.mjs'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

type Sample = {
  protocol: 1 | 2
  operation: 'session/open' | 'sync/request' | 'sync/list'
  failed: boolean
  retries: number
  requestBodyBytes: number
  authorizationBytes: number
  prepareMs: number | null
  totalMs: number
}

function summarize(samples: Sample[]) {
  const passed = samples.filter((s) => !s.failed)
  const stats = (
    key: 'requestBodyBytes' | 'authorizationBytes' | 'prepareMs' | 'totalMs'
  ) => {
    const values = passed.flatMap((row) =>
      row[key] === null ? [] : [row[key]]
    )
    return { median: percentile(values, 0.5), p95: percentile(values, 0.95) }
  }
  return {
    attempts: samples.length,
    failures: samples.length - passed.length,
    retries: samples.reduce((n, s) => n + s.retries, 0),
    prepareMs: stats('prepareMs'),
    totalMs: stats('totalMs'),
    requestBodyBytes: stats('requestBodyBytes'),
    authorizationBytes: stats('authorizationBytes'),
  }
}

it('keeps failures and retries in operational counts without misreporting failed latency as success', () => {
  const sample: Sample = {
    protocol: 1,
    operation: 'sync/list',
    failed: false,
    retries: 0,
    requestBodyBytes: 2,
    authorizationBytes: 120,
    prepareMs: 1,
    totalMs: 10,
  }
  const failed = { ...sample, failed: true, retries: 1, totalMs: 300 }
  expect(summarize([sample, failed, { ...sample, totalMs: 30 }])).toMatchObject(
    {
      attempts: 3,
      failures: 1,
      retries: 1,
      totalMs: { median: 20, p95: 29 },
    }
  )
  expect(summarize([failed]).totalMs).toEqual({ median: null, p95: null })
})

async function measure<T>(
  protocol: Sample['protocol'],
  operation: Sample['operation'],
  samples: Sample[],
  run: (transport: typeof fetch) => Promise<T>
): Promise<T | undefined> {
  const start = performance.now()
  let calls = 0
  const sample: Sample = {
    protocol,
    operation,
    failed: true,
    retries: 0,
    requestBodyBytes: 0,
    authorizationBytes: 0,
    prepareMs: null,
    totalMs: 0,
  }
  try {
    const value = await run((url, init) => {
      if (!/^http:\/\/127\.0\.0\.1:879\d\/accounts\/v1\//.test(String(url)))
        throw new Error('Expected local Worker')
      sample.prepareMs ??= performance.now() - start
      calls++
      sample.requestBodyBytes += Buffer.byteLength(String(init?.body ?? ''))
      sample.authorizationBytes += Buffer.byteLength(
        new Headers(init?.headers).get('authorization') ?? ''
      )
      return fetch(url, { ...init, redirect: 'error' })
    })
    sample.failed = calls === 0
    return value
  } catch {
    return undefined
  } finally {
    sample.totalMs = performance.now() - start
    sample.retries = Math.max(0, calls - 1)
    samples.push(sample)
  }
}

it.runIf(process.env.WW_MEASURE_ACCOUNT_PROOFS === '1')(
  'measures paired existing accounts against an isolated local Worker',
  async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const cwd = resolve('services/api')
    const scratch = join(cwd, '.verify')
    const state = join(scratch, 'state.json')
    if (existsSync(state))
      throw new Error(
        'A verification Worker is already running in this checkout'
      )
    mkdirSync(scratch, { recursive: true })
    const persist = mkdtempSync(join(scratch, 'proof-perf-'))
    const env: NodeJS.ProcessEnv = {
      HOME: process.env.HOME,
      NODE_ENV: 'test',
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      CI: '1',
      WRANGLER_SEND_METRICS: 'false',
    }
    const dev = (...args: string[]) =>
      execFileSync(process.execPath, ['scripts/verify/dev.mjs', ...args], {
        cwd,
        env,
        stdio: 'pipe',
      })
    const readWorker = () => JSON.parse(readFileSync(state, 'utf8'))
    const owned = () => {
      const info = readWorker()
      if (
        info?.persistDir !== persist ||
        info.env !== 'dev' ||
        !/^http:\/\/127\.0\.0\.1:879\d$/.test(info.url) ||
        !info.tokens?.devBypass
      )
        throw new Error('Expected own local Worker')
      return {
        baseUrl: info.url as string,
        token: info.tokens.devBypass as string,
        gitSha: info.gitSha as string | null,
      }
    }
    const random = (size: number) => new Uint8Array(randomBytes(size))
    const samples: Sample[] = []
    const warmups: Sample[] = []
    const errors: unknown[] = []
    try {
      execFileSync(
        process.execPath,
        [
          'node_modules/wrangler/bin/wrangler.js',
          'd1',
          'migrations',
          'apply',
          'ww-accounts-dev',
          '--env',
          'dev',
          '--local',
          '--persist-to',
          persist,
        ],
        {
          cwd,
          stdio: 'pipe',
          env,
        }
      )
      const dir = join(persist, 'v3', 'd1', 'miniflare-D1DatabaseObject')
      const files = readdirSync(dir).filter((name) =>
        /^[0-9a-f]{64}\.sqlite$/.test(name)
      )
      if (files.length !== 1) throw new Error('Expected one local D1 fixture')
      const db = new DatabaseSync(join(dir, files[0]))
      const accounts: Record<
        1 | 2,
        Pick<SignedAccountOptions, 'key' | 'committedProof'>[]
      > = { 1: [], 2: [] }
      try {
        db.exec('PRAGMA foreign_keys=ON')
        const now = Date.now()
        let seconds = Math.floor(now / 1000)
        db.function('unixepoch', () => seconds)
        for (const protocol of [1, 2] as const) {
          for (let i = 0; i < 2; i++) {
            const accountId = randomBytes(16).toString('base64url')
            const key = deriveAccountSigningKey(random(32))
            db.prepare(
              'INSERT INTO accounts(id,account_pub,key_epoch,created_at) VALUES(?,?,0,?)'
            ).run(accountId, key.publicKey, now - 3600000)
            if (protocol === 1) {
              accounts[1].push({ key })
              continue
            }
            const pq = await derivePqKeypairFromSeed(random(32))
            seconds -= 1021
            db.prepare(
              'INSERT INTO account_proof_guards(account_id) VALUES(?)'
            ).run(accountId)
            seconds += 1021
            db.prepare(
              'INSERT INTO account_proofs(account_id,minimum_version,public_key,generation,key_epoch,committed_at) VALUES(?,2,?,1,0,?)'
            ).run(accountId, pq.publicKey, now)
            accounts[2].push({
              key,
              committedProof: {
                accountId,
                keyGeneration: 1,
                keyEpoch: 0,
                assertCurrentCommitment: () => {},
                sign: (ctx) => signProof(ctx, pq),
              },
            })
          }
        }
      } finally {
        db.close()
      }
      if (existsSync(state)) throw new Error('Worker started during setup')
      dev('up', '--persist-to', persist)
      const { baseUrl, token, gitSha } = owned()
      for (let i = 0; i < 22; i++) {
        const bucket = i < 2 ? warmups : samples
        const order = i % 2 ? ([2, 1] as const) : ([1, 2] as const)
        for (const version of order) {
          const sign = {
            baseUrl,
            ...accounts[version][i % 2],
            now: Date.now,
            randomBytes: random,
          }
          const session = await measure(
            version,
            'session/open',
            bucket,
            (fetchImpl) =>
              sendSessionOpen(
                { proof: { kind: 'devBypass', token }, appVersion: '1.47.0' },
                { ...sign, fetchImpl }
              )
          )
          if (!session) continue
          const bearer: BearerAccountOptions = {
            baseUrl,
            authorize: (run) => run('Bearer ' + session.accessToken),
          }
          await measure(version, 'sync/request', bucket, (fetchImpl) =>
            askSyncRequest({ ...bearer, sign: { ...sign, fetchImpl } })
          )
          await measure(version, 'sync/list', bucket, (fetchImpl) =>
            listSyncSlots({ ...bearer, fetchImpl }, { readsChanges: true })
          )
        }
      }
      const rows = ([1, 2] as const).flatMap((protocol) =>
        (['session/open', 'sync/request', 'sync/list'] as const).map(
          (operation) => ({
            protocol,
            operation,
            ...summarize(
              samples.filter(
                (s) => s.operation === operation && s.protocol === protocol
              )
            ),
          })
        )
      )
      const report = {
        runtime:
          'local workerd, Node client, synthetic credentials, development attestation bypass',
        gitSha,
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        network: 'loopback',
        workerCpuMs: null,
        battery: null,
        warmupFailures: warmups.filter((s) => s.failed).length,
        rows,
      }
      const out = resolve('.verify/artifacts')
      mkdirSync(out, { recursive: true })
      writeFileSync(
        join(out, 'account-proof-perf.json'),
        JSON.stringify(report, null, 2) + '\n'
      )
      expect(report.warmupFailures).toBe(0)
      for (const row of rows) {
        expect(row.attempts).toBe(20)
        expect(row.failures).toBe(0)
        if (row.operation === 'sync/list')
          expect(row.requestBodyBytes.p95).toBe(2)
      }
    } catch (error) {
      errors.push(error)
    } finally {
      try {
        if (existsSync(state)) {
          const worker = readWorker()
          if (worker?.persistDir === persist && worker.env === 'dev')
            dev('down')
        }
      } catch (error) {
        errors.push(error)
      }
      try {
        if (existsSync(state) && readWorker()?.persistDir === persist)
          errors.push(new Error('Local Worker still owns benchmark storage'))
        else rmSync(persist, { recursive: true, force: true })
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1)
      throw new AggregateError(errors, 'Benchmark and cleanup failures')
  },
  180000
)
