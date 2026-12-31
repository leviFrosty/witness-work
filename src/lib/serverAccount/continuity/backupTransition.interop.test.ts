import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { signAccountEnvelope } from '@shared/pq/accountEnvelope'
import { derivePqKeypairFromSeed, signProof } from '@shared/pq/proofs'
import { expect, it, vi } from 'vitest'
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

it.runIf(process.env.WW_PQ_LOCAL_INTEROP === '1')(
  'retains the same backup through local workerd reservation, v1 session rejection and v2 sign-in',
  async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const cwd = resolve('services/api')
    const local = join(cwd, '.verify')
    const state = join(local, 'state.json')
    if (existsSync(state))
      throw new Error('A verification Worker is already running')
    mkdirSync(local, { recursive: true })
    const persist = mkdtempSync(join(local, 'continuity-'))
    const dev = (...args: string[]) =>
      execFileSync(process.execPath, ['scripts/verify/dev.mjs', ...args], {
        cwd,
        stdio: 'pipe',
        env: {
          HOME: process.env.HOME,
          NODE_ENV: 'test',
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          CI: '1',
          WRANGLER_SEND_METRICS: 'false',
        },
      })
    const owned = () => {
      const info = JSON.parse(readFileSync(state, 'utf8'))
      if (
        info.persistDir !== persist ||
        info.env !== 'dev' ||
        !/^http:\/\/127\.0\.0\.1:879\d$/.test(info.url) ||
        !info.tokens?.devBypass
      )
        throw new Error('Expected an isolated local Worker')
      return {
        baseUrl: info.url as string,
        token: info.tokens.devBypass as string,
      }
    }
    const up = () => {
      if (existsSync(state)) throw new Error('Worker started during setup')
      dev('up', '--persist-to', persist)
      return owned()
    }
    const down = () => {
      if (existsSync(state)) {
        owned()
        dev('down')
      }
    }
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
    const legacy = ({ baseUrl, token }: ReturnType<typeof up>) =>
      sendSessionOpen(
        { proof: { kind: 'devBypass', token } },
        { baseUrl, key, randomBytes: random, now: Date.now, fetchImpl }
      )
    const bearer = (baseUrl: string, access: string): BearerAccountOptions => ({
      baseUrl,
      fetchImpl,
      authorize: (run) => run('Bearer ' + access),
    })
    try {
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
    } finally {
      down()
      rmSync(persist, { recursive: true, force: true })
    }
  },
  240000
)
