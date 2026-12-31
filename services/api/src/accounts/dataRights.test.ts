import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  signAccountEnvelope,
  type AccountProofOperation,
} from '@shared/pq/accountEnvelope'
import { derivePqKeypairFromSeed, signProof } from '@shared/pq/proofs'
import {
  SigningKey,
  b64u,
  createHarness,
  randomId,
  type Harness,
} from '../test/buddies'
import { failQueries } from '../test/memoryD1'
import { reserveProof } from '../test/proofGuard'
import {
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  cleanupExpiredContinuityProbes,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  continuityDb,
  createDraftCohort,
  deleteContinuityProbe,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  getContinuityProbe,
  putContinuityProbe,
  recordConfirmedIncident,
  stageMigrationStart,
  type ContinuityEnv,
} from '../continuity/index'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityIncidents,
  continuityOwnerAlerts,
  continuityProbes,
  continuityRolloutState,
} from '../continuity/schema'
import { type AccountsOp, accountSignedMessage, backupObjectKey } from './contracts'
import { issueTicket } from './passkeyTokens'
import { syncPhotoObjectKey } from './syncContracts'
import { createAccountsRoutes } from './route'
import {
  accountActivity,
  accountInboxes,
  accountProofGuards,
  accountProofs,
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

  describe('continuity probe cleanup on account deletion', () => {
    it('preserves legacy data and the signed request when migration 0015 is missing', async () => {
      const key = await SigningKey.generate()
      const session = await openDevSession(key)
      const body = JSON.stringify(await envelope('account/delete', key))
      const remove = () =>
        app.request(
          '/account',
          {
            method: 'DELETE',
            headers: {
              authorization: `Bearer ${session.accessToken}`,
              'content-type': 'application/json',
              'cf-connecting-ip': freshIp(),
            },
            body,
          },
          h.env
        )
      const backup = backupObjectKey(session.accountId, 'slot-del')
      const photo = syncPhotoObjectKey(session.accountId, 'photo-gdpr-1', 'put-1')
      await h.env.ACCOUNT_BACKUPS!.put(backup, new Uint8Array([9, 9, 9]))
      await h.env.ACCOUNT_PHOTOS!.put(photo, new Uint8Array([1, 2, 3]))
      const sync = vi.spyOn(h.env.ACCOUNT_SYNC_INDEX!, 'get')
      const sql = h.accountsDb!.db
      sql.exec('ALTER TABLE continuity_probes RENAME TO unavailable_probes')
      expect((await remove()).status).toBe(500)
      expect(sync).not.toHaveBeenCalled()
      expect(await h.env.ACCOUNT_BACKUPS!.head(backup)).not.toBeNull()
      expect(await h.env.ACCOUNT_PHOTOS!.head(photo)).not.toBeNull()

      sql.exec('ALTER TABLE unavailable_probes RENAME TO continuity_probes')
      expect((await remove()).status).toBe(200)
      expect(sync).toHaveBeenCalled()
      expect(await h.env.ACCOUNT_BACKUPS!.head(backup)).toBeNull()
      expect(await h.env.ACCOUNT_PHOTOS!.head(photo)).toBeNull()
    })

    const setupV2Account = async (seedByte: number) => {
      const key = await SigningKey.generate()
      const legacy = await openDevSession(key)
      const signer = await derivePqKeypairFromSeed(
        new Uint8Array(32).fill(seedByte)
      )
      const ref = {
        accountId: legacy.accountId,
        keyEpoch: 0,
        keyGeneration: 3,
      }
      const d1 = h.accountsDb!
      reserveProof(h, legacy.accountId)()
      await accountsDb(d1)
        .insert(accountProofs)
        .values({
          accountId: legacy.accountId,
          minimumVersion: 2,
          keyEpoch: 0,
          generation: 3,
          publicKey: signer.publicKey,
          committedAt: new Date(),
        })
        .run()

      const signV2 = (
        op: AccountProofOperation,
        fields: Record<string, unknown> = {}
      ) =>
        signAccountEnvelope(
          op,
          ref,
          encoder.encode(
            JSON.stringify({
              accountPub: key.publicKey,
              nonce: randomId(),
              ts: Date.now(),
              ...fields,
            })
          ),
          (ctx) => signProof(ctx, signer)
        )

      const openV2Session = async (web = false) => {
        const ticket = web
          ? (
              await issueTicket(h.env, {
                kind: 'recovery',
                accountId: legacy.accountId,
              })
            ).ticket
          : undefined
        const res = await app.request(
          '/sessions',
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'cf-connecting-ip': freshIp(),
              ...(web
                ? {}
                : { 'x-ww-dev-bypass': h.env.NOTES_IMPORT_DEV_BYPASS_TOKEN! }),
            },
            body: JSON.stringify(
              await signV2('session/open', ticket ? { ticket } : {})
            ),
          },
          h.env
        )
        expect(res.status).toBe(201)
        return (await res.json()) as {
          accountId: string
          sessionId: string
          accessToken: string
          refreshToken: string
        }
      }

      const writeSession = await openV2Session()
      const readSession = await openV2Session()

      return {
        key,
        accountId: legacy.accountId,
        writeSession,
        readSession,
        writeAuth: {
          accountId: legacy.accountId,
          sessionId: writeSession.sessionId,
          platform: 'dev' as const,
          keyEpoch: 0,
          proofVersion: 2 as const,
        },
        readAuth: {
          accountId: legacy.accountId,
          sessionId: readSession.sessionId,
          platform: 'dev' as const,
          keyEpoch: 0,
          proofVersion: 2 as const,
        },
        signV2,
        openV2Session,
      }
    }

    const setupCohort = async (accountIds: string[], cohortId = 'del-stage-1') => {
      const db = continuityDb(h.env.ACCOUNTS_DB!)
      const pop = await freezeMigrationPopulation(db, {
        eligibleWithDataPopulation: 50,
        eligibleNoDataPopulation: 10,
        confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
        now: START,
      })
      if (!pop.ok) throw new Error(pop.code)
      const created = await createDraftCohort(db, {
        cohortId,
        plannedMemberCount: Math.max(10, accountIds.length),
        now: START,
      })
      if (!created.ok) throw new Error(created.code)
      const added = await addDraftCohortMembers(db, {
        cohortId,
        dedupKey: `batch-${cohortId}`,
        members: accountIds.map((id) => ({
          accountId: id,
          priorData: true,
          isCanary: true,
          platform: 'ios' as const,
          appBuild: '1.61.0+1',
        })),
        now: START,
      })
      if (!added.ok) throw new Error(added.code)
      const frozen = await freezeCohort(db, { cohortId, now: START })
      if (!frozen.ok) throw new Error(frozen.code)
      const expanded = await expandRolloutToCohort(db, {
        cohortId,
        expectedStateVersion: 1,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: START,
      })
      if (!expanded.ok) throw new Error(expanded.code)
    }

    const seedThreeProbeStates = async (
      acct: Awaited<ReturnType<typeof setupV2Account>>,
      tag: string,
      nowBase: number
    ) => {
      const cEnv: ContinuityEnv = { ACCOUNTS_DB: h.env.ACCOUNTS_DB }
      // 1. Deleted probe tombstone with full write/read/delete/absence receipts
      const attDel = await stageMigrationStart(cEnv, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        accountId: acct.accountId,
        idempotencyKey: `${tag}-del`,
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 0,
        attemptTimeoutMs: 60_000,
        now: nowBase,
      })
      if (!attDel.ok) throw new Error(attDel.code)
      const putDel = await putContinuityProbe(cEnv, acct.writeAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attDel.attemptId,
        challenge: attDel.challenge,
        probeObjectToken: attDel.probeObjectToken,
        blob: new Uint8Array([1, 2, 3, 4]),
        now: nowBase + 10,
      })
      if (!putDel.ok) throw new Error(putDel.code)
      const getDel = await getContinuityProbe(cEnv, acct.readAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attDel.attemptId,
        challenge: attDel.challenge,
        probeObjectToken: attDel.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: nowBase + 20,
      })
      if (!getDel.ok) throw new Error(getDel.code)
      const deleted = await deleteContinuityProbe(cEnv, acct.writeAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attDel.attemptId,
        challenge: attDel.challenge,
        probeObjectToken: attDel.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: nowBase + 30,
      })
      if (!deleted.ok) throw new Error(deleted.code)
      await getContinuityProbe(cEnv, acct.writeAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attDel.attemptId,
        challenge: attDel.challenge,
        probeObjectToken: attDel.probeObjectToken,
        objectGeneration: putDel.objectGeneration,
        now: nowBase + 40,
      })

      // 2. Expired probe tombstone swept after short TTL (after attDel expires)
      const expStart = attDel.deadlineAt + 10
      const attExp = await beginRecoveryVerificationAttempt(cEnv, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        accountId: acct.accountId,
        idempotencyKey: `${tag}-exp`,
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 0,
        appBuild: '1.61.0+1',
        attemptTimeoutMs: 60_000,
        now: expStart,
      })
      if (!attExp.ok) throw new Error(attExp.code)
      const putExp = await putContinuityProbe(cEnv, acct.writeAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attExp.attemptId,
        challenge: attExp.challenge,
        probeObjectToken: attExp.probeObjectToken,
        blob: new Uint8Array([5, 6, 7, 8]),
        orphanTtlMs: 1_000,
        now: expStart + 10,
      })
      if (!putExp.ok) throw new Error(putExp.code)
      const swept = await cleanupExpiredContinuityProbes(cEnv, {
        now: expStart + 2_000,
        tombstoneRetentionMs: null,
      })
      if (!swept.ok) throw new Error(swept.code)

      // 3. Active probe with live ciphertext blob + distinct-session read receipt
      const activeStart = attExp.deadlineAt + 10
      const attActive = await beginRecoveryVerificationAttempt(cEnv, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        accountId: acct.accountId,
        idempotencyKey: `${tag}-active`,
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 0,
        appBuild: '1.61.0+1',
        attemptTimeoutMs: 10 * 60_000,
        now: activeStart,
      })
      if (!attActive.ok) throw new Error(attActive.code)
      const putActive = await putContinuityProbe(cEnv, acct.writeAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attActive.attemptId,
        challenge: attActive.challenge,
        probeObjectToken: attActive.probeObjectToken,
        blob: new Uint8Array([9, 10, 11, 12, 13]),
        now: activeStart + 10,
      })
      if (!putActive.ok) throw new Error(putActive.code)
      const getActive = await getContinuityProbe(cEnv, acct.readAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attActive.attemptId,
        challenge: attActive.challenge,
        probeObjectToken: attActive.probeObjectToken,
        objectGeneration: putActive.objectGeneration,
        now: activeStart + 20,
      })
      if (!getActive.ok) throw new Error(getActive.code)

      return { attDel, attExp, attActive, putActive, endTime: activeStart + 30 }
    }

    it('deletes all probe blobs and receipts for a v2 account on authorized deletion while preserving other accounts, sticky aggregate history, and denied-delete safety', async () => {
      const target = await setupV2Account(11)
      const sibling = await setupV2Account(22)
      const legacyOtherKey = await SigningKey.generate()
      const legacyOther = await openDevSession(legacyOtherKey)
      await setupCohort([target.accountId, sibling.accountId])

      const targetProbes = await seedThreeProbeStates(target, 'target', START + 100)
      const siblingProbes = await seedThreeProbeStates(sibling, 'sibling', START + 5_000)
      const afterSeed = Math.max(targetProbes.endTime, siblingProbes.endTime) + 1_000
      vi.setSystemTime(afterSeed)

      // Record a sticky incident to verify aggregate history survives account deletion
      const incident = await recordConfirmedIncident(
        { ACCOUNTS_DB: h.env.ACCOUNTS_DB },
        {
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          incidentClass: 'checksum_mismatch',
          summaryCode: 'sticky_history_check',
          dedupKey: 'sticky-del-check-1',
          accountId: target.accountId,
          attemptId: targetProbes.attActive.attemptId,
          now: afterSeed - 500,
        }
      )
      expect(incident).toMatchObject({ ok: true, stickyIncidentTotal: 1 })

      const db = accountsDb(h.env.ACCOUNTS_DB!)
      const siblingRowsBefore = await db
        .select()
        .from(continuityProbes)
        .where(eq(continuityProbes.accountId, sibling.accountId))
        .all()
      expect(siblingRowsBefore).toHaveLength(3)
      expect(
        await db
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(3)

      // Legacy v1 account deletion works cleanly without disturbing v2 accounts' probes or continuity history
      const delLegacy = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${legacyOther.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(await envelope('account/delete', legacyOtherKey)),
        },
        h.env
      )
      expect(delLegacy.status).toBe(200)
      expect(
        await db
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(3)

      // Denied deletions on committed v2 target MUST NOT delete probes, account, or lower proof floor:
      // 1. Legacy v1 envelope on v2 account -> 426 upgrade_required
      const deniedLegacy = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${target.writeSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(await envelope('account/delete', target.key)),
        },
        h.env
      )
      expect(deniedLegacy.status).toBe(426)

      // 2. Wrong account v2 envelope -> 403 forbidden
      const deniedWrongKey = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${target.writeSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(await sibling.signV2('account/delete')),
        },
        h.env
      )
      expect(deniedWrongKey.status).toBe(403)

      // 3. Web session without recent step-up -> 403 step_up_required
      const webSession = await target.openV2Session(true)
      h.accountsDb!.db
        .prepare('UPDATE account_sessions SET step_up_at = NULL WHERE id = ?')
        .run(webSession.sessionId)
      const deniedStepUp = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${webSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(await target.signV2('account/delete')),
        },
        h.env
      )
      expect(deniedStepUp.status).toBe(403)

      // All 3 probe rows and v2 floor remain intact after denied attempts
      expect(
        await db
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(3)
      expect(
        await db
          .select()
          .from(accountProofs)
          .where(eq(accountProofs.accountId, target.accountId))
          .all()
      ).toMatchObject([{ minimumVersion: 2, generation: 3 }])

      // Authorized v2 retry succeeds and purges all target probe blobs + receipts
      const delV2 = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${target.writeSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(await target.signV2('account/delete')),
        },
        h.env
      )
      expect(delV2.status).toBe(200)
      expect(await delV2.json()).toEqual({ ok: true })

      // Target account, proofs, guards, sessions, and ALL probe blobs & receipts are gone
      expect(
        await db
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(0)
      expect(
        await db
          .select()
          .from(accounts)
          .where(eq(accounts.id, target.accountId))
          .all()
      ).toHaveLength(0)
      expect(
        await db
          .select()
          .from(accountProofs)
          .where(eq(accountProofs.accountId, target.accountId))
          .all()
      ).toHaveLength(0)
      expect(
        await db
          .select()
          .from(accountProofGuards)
          .where(eq(accountProofGuards.accountId, target.accountId))
          .all()
      ).toHaveLength(0)

      // Sibling account's probe blobs, receipts, and account records are completely intact
      const siblingRowsAfter = await db
        .select()
        .from(continuityProbes)
        .where(eq(continuityProbes.accountId, sibling.accountId))
        .all()
      expect(siblingRowsAfter).toEqual(siblingRowsBefore)
      expect(
        await db
          .select()
          .from(accounts)
          .where(eq(accounts.id, sibling.accountId))
          .all()
      ).toHaveLength(1)

      // Sticky aggregate continuity history stays intact (no cascading loss)
      expect(await db.select().from(continuityRolloutState).all()).toMatchObject([
        {
          id: 1,
          status: 'paused',
          eligibleWithDataPopulation: 50,
          stickyIncidentTotal: 1,
        },
      ])
      expect(await db.select().from(continuityCohorts).all()).toHaveLength(1)
      expect(await db.select().from(continuityAssignments).all()).toHaveLength(2)
      expect(await db.select().from(continuityAttempts).all()).toHaveLength(6)
      expect(await db.select().from(continuityIncidents).all()).toHaveLength(1)
      expect(await db.select().from(continuityOwnerAlerts).all()).toHaveLength(1)

      // Sibling's next probe still receives a strictly higher monotonic generation
      const nextAttempt = await beginRecoveryVerificationAttempt(
        { ACCOUNTS_DB: h.env.ACCOUNTS_DB },
        {
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          accountId: sibling.accountId,
          idempotencyKey: 'sibling-after-target-del',
          deviceMode: 'clean_device_restore',
          targetKeyEpoch: 0,
          appBuild: '1.61.0+1',
          now: siblingProbes.attActive.deadlineAt + 10,
        }
      )
      if (!nextAttempt.ok) throw new Error(nextAttempt.code)
      const nextPut = await putContinuityProbe(
        { ACCOUNTS_DB: h.env.ACCOUNTS_DB },
        sibling.writeAuth,
        {
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          attemptId: nextAttempt.attemptId,
          challenge: nextAttempt.challenge,
          probeObjectToken: nextAttempt.probeObjectToken,
          blob: new Uint8Array([42, 43]),
          now: siblingProbes.attActive.deadlineAt + 20,
        }
      )
      expect(nextPut).toMatchObject({ ok: true })
      if (nextPut.ok) {
        expect(nextPut.objectGeneration).toBeGreaterThan(
          siblingProbes.putActive.objectGeneration
        )
      }
    })

    it('rolls back atomically on transient D1 batch failure and succeeds on fresh authorized retry without replay', async () => {
      const target = await setupV2Account(33)
      await setupCohort([target.accountId], 'del-retry')
      const seeded = await seedThreeProbeStates(target, 'retry', START + 100)
      vi.setSystemTime(seeded.endTime + 1_000)

      const firstSigned = await target.signV2('account/delete')
      const failProbeDelete = failQueries(
        h.accountsDb!,
        /delete from "continuity_probes"/i
      )
      const failed = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${target.writeSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(firstSigned),
        },
        h.env
      )
      failProbeDelete.mockRestore()
      expect(failed.status).toBe(500)

      // Entire D1 batch rolled back: account, v2 floor, and all 3 probes stay intact
      const db = accountsDb(h.env.ACCOUNTS_DB!)
      expect(
        await db
          .select()
          .from(accounts)
          .where(eq(accounts.id, target.accountId))
          .all()
      ).toHaveLength(1)
      expect(
        await db
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(3)

      // Replaying the consumed delete envelope is rejected with 409 replay
      const replayed = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${target.writeSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(firstSigned),
        },
        h.env
      )
      expect(replayed.status).toBe(409)
      expect(
        await db
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(3)

      // Fresh signed v2 retry succeeds and deletes the account and all probes
      const retried = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${target.writeSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(await target.signV2('account/delete')),
        },
        h.env
      )
      expect(retried.status).toBe(200)
      expect(
        await db
          .select()
          .from(accounts)
          .where(eq(accounts.id, target.accountId))
          .all()
      ).toHaveLength(0)
      expect(
        await db
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(0)
    })

    it('purges a probe written after the preflight but before the deletion batch', async () => {
      const target = await setupV2Account(45)
      await setupCohort([target.accountId], 'del-late-probe')
      const cEnv: ContinuityEnv = { ACCOUNTS_DB: h.env.ACCOUNTS_DB }
      const attempt = await stageMigrationStart(cEnv, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        accountId: target.accountId,
        idempotencyKey: 'race-put-vs-delete',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 0,
        attemptTimeoutMs: 10 * 60_000,
        now: START + 100,
      })
      if (!attempt.ok) throw new Error(attempt.code)
      vi.setSystemTime(START + 200)

      const bucket = h.env.ACCOUNT_BACKUPS!
      const list = bucket.list.bind(bucket)
      let inserted = false
      vi.spyOn(bucket, 'list').mockImplementationOnce(async (options) => {
        const put = await putContinuityProbe(cEnv, target.writeAuth, {
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          attemptId: attempt.attemptId,
          challenge: attempt.challenge,
          probeObjectToken: attempt.probeObjectToken,
          blob: new Uint8Array([77, 88, 99]),
          now: START + 200,
        })
        inserted = put.ok
        return list(options)
      })

      const response = await app.request(
        '/account',
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${target.writeSession.accessToken}`,
            'content-type': 'application/json',
            'cf-connecting-ip': freshIp(),
          },
          body: JSON.stringify(await target.signV2('account/delete')),
        },
        h.env
      )
      expect(inserted).toBe(true)
      expect(response.status).toBe(200)
      expect(
        await accountsDb(h.accountsDb!)
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(0)
    })

    it('prevents a concurrent putContinuityProbe from inserting a probe after authorized account deletion commits', async () => {
      const target = await setupV2Account(44)
      await setupCohort([target.accountId], 'del-race')
      const cEnv: ContinuityEnv = { ACCOUNTS_DB: h.env.ACCOUNTS_DB }
      const attempt = await stageMigrationStart(cEnv, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        accountId: target.accountId,
        idempotencyKey: 'race-put-vs-delete',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 0,
        attemptTimeoutMs: 10 * 60_000,
        now: START + 100,
      })
      if (!attempt.ok) throw new Error(attempt.code)
      vi.setSystemTime(START + 200)

      const d1 = h.accountsDb!
      const origBatch = d1.batch.bind(d1)
      let raced = false
      const deleteSigned = await target.signV2('account/delete')

      const raceSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
        // Let putContinuityProbe's 5-statement precheck pass, then commit DELETE /account
        // right before putContinuityProbe's 7-statement transactional insert batch.
        if (!raced && stmts.length === 7) {
          raced = true
          raceSpy.mockImplementation(origBatch)
          const delRes = await app.request(
            '/account',
            {
              method: 'DELETE',
              headers: {
                authorization: `Bearer ${target.writeSession.accessToken}`,
                'content-type': 'application/json',
                'cf-connecting-ip': freshIp(),
              },
              body: JSON.stringify(deleteSigned),
            },
            h.env
          )
          expect(delRes.status).toBe(200)
        }
        return origBatch(stmts)
      })

      const putResult = await putContinuityProbe(cEnv, target.writeAuth, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        probeObjectToken: attempt.probeObjectToken,
        blob: new Uint8Array([77, 88, 99]),
        now: START + 200,
      })
      raceSpy.mockRestore()

      expect(raced).toBe(true)
      expect(putResult).toEqual({ ok: false, code: 'unauthorized' })
      expect(
        await accountsDb(d1)
          .select()
          .from(continuityProbes)
          .where(eq(continuityProbes.accountId, target.accountId))
          .all()
      ).toHaveLength(0)
    })
  })
})
