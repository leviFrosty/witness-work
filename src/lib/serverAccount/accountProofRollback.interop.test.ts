import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  encodeRecoveryKey,
  parseRecoveryKey,
} from '@/lib/accountKey/recoveryKey'
import {
  deriveAccountProofPublicKey,
  signAccountProof,
} from '@/lib/serverAccount/accountProofKeys'
import {
  getBackup,
  listBackups,
  putBackup,
} from '@/lib/serverAccount/backupClient'
import {
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  newBackupSlotId,
  openBackup,
  sealBackup,
} from '@/lib/serverAccount/backupCrypto'
import type {
  BearerAccountOptions,
  CommittedAccountSigner,
} from '@/lib/serverAccount/client'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import { sendSessionOpen } from '@/lib/serverAccount/sessionClient'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

const priorReader = 'ea51bffde82251a5b66dcdee19b18844510ea8e8'
const random = (size: number) => new Uint8Array(randomBytes(size))

function extractReader(directory: string, revision: string) {
  mkdirSync(directory)
  const archive = execFileSync(
    'git',
    ['archive', '--format=tar', revision, 'services/api', 'shared'],
    { maxBuffer: 64 * 1024 * 1024 }
  )
  execFileSync('tar', ['-xf', '-', '-C', directory], { input: archive })
  const api = join(directory, 'services/api')
  symlinkSync(
    realpathSync('services/api/node_modules'),
    join(api, 'node_modules'),
    'dir'
  )
  return api
}

async function onWorker(
  cwd: string,
  persist: string,
  run: (baseUrl: string, token: string) => Promise<void>
) {
  const dev = (...args: string[]) =>
    execFileSync(process.execPath, ['scripts/verify/dev.mjs', ...args], {
      cwd,
      stdio: 'pipe',
      env: {
        HOME: process.env.HOME,
        NODE_ENV: 'test',
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        WRANGLER_SEND_METRICS: 'false',
      },
    })
  const state = join(cwd, '.verify/state.json')
  if (existsSync(state)) throw new Error('Unexpected running Worker')
  try {
    dev('up', '--persist-to', persist)
    const info = JSON.parse(readFileSync(state, 'utf8'))
    if (
      info.persistDir !== persist ||
      info.env !== 'dev' ||
      !/^http:\/\/127\.0\.0\.1:879\d$/.test(info.url) ||
      !info.tokens.devBypass
    )
      throw new Error('Expected own verification Worker')
    await run(info.url, info.tokens.devBypass)
  } finally {
    dev('down')
  }
}

it.runIf(process.env.WW_PQ_LOCAL_ROLLBACK === '1')(
  'restores a separate snapshot and rolls a dual reader back and forward without losing later backups',
  async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const parent = resolve('.verify')
    mkdirSync(parent, { recursive: true })
    const scratch = mkdtempSync(join(parent, 'proof-rollback-'))
    const live = join(scratch, 'live')
    const restored = join(scratch, 'restored')
    const fetchImpl: typeof fetch = (url, options) => {
      const headers = new Headers(options?.headers)
      headers.set('connection', 'close')
      return fetch(url, { ...options, headers, redirect: 'error' })
    }
    const open = (
      baseUrl: string,
      token: string,
      root: Uint8Array,
      committedProof?: CommittedAccountSigner
    ) =>
      sendSessionOpen(
        { proof: { kind: 'devBypass', token } },
        {
          baseUrl,
          key: deriveAccountSigningKey(root),
          committedProof,
          randomBytes: random,
          now: Date.now,
          fetchImpl,
        }
      )
    const bearer = (baseUrl: string, access: string): BearerAccountOptions => ({
      baseUrl,
      fetchImpl,
      authorize: (run) => run('Bearer ' + access),
    })
    try {
      const current = extractReader(join(scratch, 'current'), 'HEAD')
      const prior = extractReader(join(scratch, 'prior'), priorReader)
      const root = random(32)
      const recovery = encodeRecoveryKey(root)
      const slots = [newBackupSlotId(random), newBackupSlotId(random)]
      const records = slots.map((_, index) => ({
        v: BACKUP_PLAINTEXT_VERSION,
        deviceName: 'Synthetic recovery',
        platform: 'ios' as const,
        createdAt: Date.now(),
        payload: { revision: index + 1, text: 'Café 日本語' },
      }))
      let accountId = ''
      await onWorker(current, live, async (url, token) => {
        const session = await open(url, token, root)
        accountId = session.accountId
        const blob = sealBackup(
          deriveBackupKey(root),
          records[0],
          { accountId, slotId: slots[0] },
          random(24)
        )
        await putBackup(bearer(url, session.accessToken), slots[0], blob)
      })
      const scope = { accountId, keyEpoch: 0, keyGeneration: 1 }
      const publicKey = await deriveAccountProofPublicKey(root, scope)
      root.fill(0)
      const d1 = join(live, 'v3/d1/miniflare-D1DatabaseObject')
      const files = readdirSync(d1).filter((name) =>
        /^[a-f0-9]{64}\.sqlite$/.test(name)
      )
      expect(files).toHaveLength(1)
      const db = new DatabaseSync(join(d1, files[0]))
      try {
        db.exec('PRAGMA foreign_keys=ON')
        let now = Math.floor(Date.now() / 1000) - 1021
        db.function('unixepoch', () => now)
        db.prepare(
          'INSERT INTO account_proof_guards(account_id) VALUES(?)'
        ).run(accountId)
        now += 1021
        db.prepare(
          'INSERT INTO account_proofs(account_id, minimum_version, public_key, generation, key_epoch, committed_at) VALUES(?,2,?,1,0,?)'
        ).run(accountId, publicKey, Date.now())
      } finally {
        db.close()
      }
      cpSync(live, restored, {
        recursive: true,
        errorOnExist: true,
        force: false,
      })
      const check = (
        api: string,
        storage: string,
        count: number,
        append = false
      ) =>
        onWorker(api, storage, async (url, token) => {
          const parsed = parseRecoveryKey(recovery)
          if (!parsed.ok) throw new Error('Fixture recovery failed')
          const recovered = parsed.accountKey
          try {
            await expect(open(url, token, recovered)).rejects.toMatchObject({
              status: 426,
            })
            const session = await open(url, token, recovered, {
              ...scope,
              assertCurrentCommitment: () => {},
              sign: (context) => signAccountProof(recovered, scope, context),
            })
            expect(session.accountId === accountId).toBe(true)
            const auth = bearer(url, session.accessToken)
            const key = deriveBackupKey(recovered)
            if (append) {
              const slotId = slots[1]
              await putBackup(
                auth,
                slotId,
                sealBackup(key, records[1], { accountId, slotId }, random(24))
              )
            }
            expect(
              (await listBackups(auth)).map((s) => s.slotId).sort()
            ).toEqual(slots.slice(0, count).sort())
            for (const [i, slotId] of slots.slice(0, count).entries()) {
              const blob = await getBackup(auth, slotId)
              expect(openBackup(key, blob, { accountId, slotId })).toEqual(
                records[i]
              )
            }
          } finally {
            recovered.fill(0)
          }
        })
      await check(current, live, 2, true)
      await check(prior, restored, 1)
      await check(prior, live, 2)
      await check(current, live, 2)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  },
  300000
)
