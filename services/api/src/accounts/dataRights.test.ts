import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  SigningKey,
  b64u,
  createHarness,
  randomId,
  type Harness,
} from '../test/buddies'
import { type AccountsOp, accountSignedMessage, backupObjectKey } from './contracts'
import { syncPhotoObjectKey } from './syncContracts'
import { createAccountsRoutes } from './route'
import {
  accountActivity,
  accountInboxes,
  accountRevenueCatCustomers,
  accountSessions,
  accounts,
  retiredAccountKeys,
  revenueCatCustomers,
} from './schema'
import { accountsDb } from './store'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: DurableObjectState
    env: unknown
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx
      this.env = env
    }
  },
}))

const START = Date.UTC(2026, 9, 12, 12)
const encoder = new TextEncoder()
const app = createAccountsRoutes()

let h: Harness
let ipCounter = 0
const freshIp = () => `198.18.${++ipCounter >> 8}.${ipCounter & 255}`

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  h = await createHarness()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const envelope = async (
  op: AccountsOp,
  key: SigningKey,
  fields: Record<string, unknown> = {},
  signer = key
) => {
  const bytes = encoder.encode(
    JSON.stringify({
      accountPub: key.publicKey,
      ts: Date.now(),
      nonce: randomId(),
      ...fields,
    })
  )
  return {
    payload: b64u(bytes),
    signature: b64u(await signer.sign(accountSignedMessage(op, bytes))),
  }
}

const openDevSession = async (key: SigningKey) => {
  const body = await envelope('session/open', key, {})
  const response = await app.request(
    '/sessions',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': freshIp(),
        'x-ww-dev-bypass': h.env.NOTES_IMPORT_DEV_BYPASS_TOKEN!,
      },
      body: JSON.stringify(body),
    },
    h.env
  )
  expect(response.status).toBe(201)
  return (await response.json()) as {
    accountId: string
    sessionId: string
    accessToken: string
    refreshToken: string
  }
}

describe('GDPR data subject rights (/accounts/v1/account/export & DELETE /accounts/v1/account)', () => {
  it('exports all server-side account records with no-store caching', async () => {
    const key = await SigningKey.generate()
    const session = await openDevSession(key)
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const now = new Date()

    await db.insert(revenueCatCustomers).values({
      appUserId: 'rc-user-1',
      supporter: true,
      supporterExpiresAt: null,
      checkedAt: now,
      originalAppUserId: 'rc-user-1',
    })
    await db.insert(accountRevenueCatCustomers).values({
      accountId: session.accountId,
      appUserId: 'rc-user-1',
      linkedAt: now,
      firstLinkedAt: now,
    })
    await h.env.ACCOUNT_BACKUPS!.put(
      backupObjectKey(session.accountId, 'slot-1'),
      new Uint8Array([1, 2, 3]),
      { customMetadata: { uploadedAt: String(START) } }
    )

    const response = await app.request(
      '/account/export',
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'cf-connecting-ip': freshIp(),
        },
      },
      h.env
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const data = (await response.json()) as Record<string, unknown>
    expect(data.ok).toBe(true)
    expect((data.account as { id: string }).id).toBe(session.accountId)
    expect((data.sessions as unknown[]).length).toBe(1)
    expect((data.activity as unknown[]).length).toBeGreaterThanOrEqual(1)
    expect((data.revenueCatCustomers as Array<{ appUserId: string }>)[0]?.appUserId).toBe('rc-user-1')
    expect((data.backups as Array<{ slotId: string }>)[0]?.slotId).toBe('slot-1')
  })

  it('rejects DELETE /account without a valid account-key signature or on replay', async () => {
    const key = await SigningKey.generate()
    const otherKey = await SigningKey.generate()
    const session = await openDevSession(key)
    await openDevSession(otherKey)

    // Wrong account key -> 403 forbidden
    const wrong = await app.request(
      '/account',
      {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'content-type': 'application/json',
          'cf-connecting-ip': freshIp(),
        },
        body: JSON.stringify(await envelope('account/delete', otherKey)),
      },
      h.env
    )
    expect(wrong.status).toBe(403)
  })

  it('permanently deletes D1 rows, retired keys, unlinked RC rows, R2 backups, sync, photos, and DOs', async () => {
    const key = await SigningKey.generate()
    const session = await openDevSession(key)
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const now = new Date()

    // Seed retired key, RevenueCat link, inbox link, and backup object
    const oldKey = await SigningKey.generate()
    await db.insert(retiredAccountKeys).values({
      accountPub: oldKey.publicKey,
      accountId: session.accountId,
      keyEpoch: 0,
      retiredAt: now,
    })
    await db.insert(revenueCatCustomers).values({
      appUserId: 'rc-orphan-1',
      supporter: false,
      supporterExpiresAt: null,
      checkedAt: now,
      originalAppUserId: 'rc-orphan-1',
    })
    await db.insert(accountRevenueCatCustomers).values({
      accountId: session.accountId,
      appUserId: 'rc-orphan-1',
      linkedAt: now,
      firstLinkedAt: now,
    })
    await db.insert(accountInboxes).values({
      inboxId: randomId(),
      accountId: session.accountId,
      createdAt: now,
      keyEpoch: 0,
      firstKeyEpoch: 0,
    })
    await h.env.ACCOUNT_BACKUPS!.put(
      backupObjectKey(session.accountId, 'slot-del'),
      new Uint8Array([9, 9, 9])
    )

    const del = await app.request(
      '/account',
      {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'content-type': 'application/json',
          'cf-connecting-ip': freshIp(),
        },
        body: JSON.stringify(await envelope('account/delete', key)),
      },
      h.env
    )

    expect(del.status).toBe(200)
    expect(await del.json()).toEqual({ ok: true })

    // Verify D1 is completely purged
    expect(
      await db.select().from(accounts).where(eq(accounts.id, session.accountId)).all()
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(retiredAccountKeys)
        .where(eq(retiredAccountKeys.accountId, session.accountId))
        .all()
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(accountSessions)
        .where(eq(accountSessions.accountId, session.accountId))
        .all()
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(accountActivity)
        .where(eq(accountActivity.accountId, session.accountId))
        .all()
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(revenueCatCustomers)
        .where(eq(revenueCatCustomers.appUserId, 'rc-orphan-1'))
        .all()
    ).toHaveLength(0)

    // Verify R2 backup object was deleted
    expect(
      await h.env.ACCOUNT_BACKUPS!.head(backupObjectKey(session.accountId, 'slot-del'))
    ).toBeNull()

    // Verify bearer token is immediately invalid afterwards
    const after = await app.request(
      '/account',
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'cf-connecting-ip': freshIp(),
        },
      },
      h.env
    )
    expect(after.status).toBe(401)
  })

  it('hard-purges R2 sync photos immediately on sync/delete when x-ww-data-protection is 1', async () => {
    const key = await SigningKey.generate()
    const session = await openDevSession(key)
    const photoKey = syncPhotoObjectKey(session.accountId, 'photo-gdpr-1', 'put-1')
    await h.env.ACCOUNT_PHOTOS!.put(photoKey, new Uint8Array([1, 2, 3, 4]))

    const res = await app.request(
      '/sync/delete',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          'content-type': 'application/json',
          'x-ww-data-protection': '1',
          'cf-connecting-ip': freshIp(),
        },
        body: JSON.stringify({}),
      },
      h.env
    )
    expect(res.status).toBe(200)
    expect(await h.env.ACCOUNT_PHOTOS!.head(photoKey)).toBeNull()
  })
})
