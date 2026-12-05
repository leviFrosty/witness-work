import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHarness, randomId, type Harness } from '../test/buddies'
import { bearer, openTestSession, requestJson } from '../test/accounts'
import {
  SpaceMember,
  fakeLink,
  fakeWrap,
  openLink,
  scopeId,
  spacesError,
  spacesRoutes,
  uuid,
} from '../test/spaces'
import { resetAccountStatusCache } from '../accounts/auth'
import { createAccountsRoutes } from '../accounts/route'
import { SPACES_LIVE_CLOSE } from './contracts'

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

const accounts = createAccountsRoutes()
const START = Date.UTC(2026, 10, 29, 12)
const HOUR = 60 * 60_000

let h: Harness

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  h = await createHarness()
  resetAccountStatusCache()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms)

const rotate = async (
  from: SpaceMember,
  to: SpaceMember,
  wrap: string = fakeWrap()
) =>
  from.send('member/rotate', {
    ...from.fields,
    newMemberId: to.memberId,
    newDhPub: to.dhPub,
    newTokenHash: await to.tokenHash(),
    newWrap: wrap,
  })

describe('POST /spaces/v1/member/rotate on real SharedSpace DO', () => {
  it('rotates owner credentials, evicts K1 across unrelated sessions, ends K1 guest links, closes invites, and kicks K1 sockets', async () => {
    const k1Owner = await SpaceMember.open(h.env)
    expect((await k1Owner.create(undefined, { mode: 'scoped' })).status).toBe(
      200
    )
    advance(1_000)
    const buddy = await k1Owner.other()
    await buddy.joinVia(k1Owner)

    const streetA = scopeId()
    const streetB = scopeId()
    const ownerLink = await openLink(k1Owner, [streetA])
    expect(ownerLink.response.status).toBe(200)

    // Hand streetB off to buddy, and let buddy create a guest link on streetB.
    expect(
      (
        await k1Owner.send('handoff/create', {
          ...k1Owner.fields,
          scopeId: streetB,
          target: buddy.memberId,
        })
      ).status
    ).toBe(200)
    const buddyLink = await openLink(buddy, [streetB])
    expect(buddyLink.response.status).toBe(200)

    // Open an unused invite before rotation.
    const openInvite = await k1Owner.invite()

    // Connect live WebSockets for both k1Owner and buddy.
    const ownerLive = await k1Owner.live()
    const buddyLive = await buddy.live()
    expect(ownerLive.status).toBe(101)
    expect(buddyLive.status).toBe(101)

    const k2Owner = await SpaceMember.open(h.env, k1Owner.spaceId)
    const k2Wrap = fakeWrap()
    advance(1_000)
    const rotated = await rotate(k1Owner, k2Owner, k2Wrap)
    expect(rotated.status).toBe(200)
    expect(rotated.body).toEqual({
      ok: true,
      seq: expect.any(Number),
      epoch: 1,
    })

    // Old owner's live socket was kicked with 4001 "gone"; buddy's stayed open and received "changed".
    expect(ownerLive.socket!.closedBy).toEqual(SPACES_LIVE_CLOSE.gone)
    expect(buddyLive.socket!.closedBy).toBeNull()
    expect(buddyLive.socket!.messages().at(-1)).toEqual({
      type: 'changed',
      seq: rotated.body.seq,
    })

    // New K2 owner has full access, owns the space, sees rekeyNeeded: true, open invites closed,
    // buddy's invitedBy updated to k2Owner, and owner's link ended with createdBy updated.
    const k2Sync = await k2Owner.sync()
    expect(k2Sync.status).toBe(200)
    expect(k2Sync.body).toMatchObject({
      ok: true,
      epoch: 1,
      wrap: k2Wrap,
      ownerId: k2Owner.memberId,
      rekeyNeeded: true,
      invites: [],
    })
    expect(k2Sync.body.members).toEqual([
      {
        memberId: k2Owner.memberId,
        dhPub: k2Owner.dhPub,
        joinedAt: START,
        scopes: null,
        invitedBy: null,
      },
      {
        memberId: buddy.memberId,
        dhPub: buddy.dhPub,
        joinedAt: START + 1_000,
        scopes: null,
        invitedBy: k2Owner.memberId,
      },
    ])
    const listedOwnerLink = k2Sync.body.links.find(
      (l: { linkId: string }) => l.linkId === ownerLink.linkId
    )
    expect(listedOwnerLink).toMatchObject({
      linkId: ownerLink.linkId,
      createdBy: k2Owner.memberId,
      endedAt: START + 2_000,
    })

    // Open invite from before rotation can no longer be claimed.
    const lateJoiner = await k1Owner.other()
    expect((await lateJoiner.join(openInvite)).status).toBe(404)

    // K2 owner can immediately rekey to epoch 2, wrapping only to k2Owner and buddy.
    const rekeyed = await k2Owner.send('rekey', {
      ...k2Owner.fields,
      epoch: 2,
      wraps: [
        { memberId: k2Owner.memberId, wrap: fakeWrap() },
        { memberId: buddy.memberId, wrap: fakeWrap() },
      ],
      link: fakeLink(),
    })
    expect(rekeyed.status).toBe(200)

    // Attacker holding K1 + spaceId + an UNRELATED WitnessWork account bearer token is rejected everywhere.
    const unrelatedSession = await openTestSession(accounts as never, h.env)
    const attackerPost = (op: string, body: unknown) =>
      requestJson(
        spacesRoutes as never,
        h.env,
        'POST',
        `/${op}`,
        body,
        bearer(unrelatedSession.accessToken)
      )

    expect(
      (await attackerPost('sync', { ...k1Owner.fields, since: 0 })).body
    ).toEqual(spacesError('gone'))
    expect(
      (
        await attackerPost('put', {
          ...k1Owner.fields,
          records: [
            {
              recordId: `s.${streetA}.${uuid()}`,
              epoch: 2,
              stamp: Date.now(),
              blob: fakeWrap(),
            },
          ],
        })
      ).body
    ).toEqual(spacesError('gone'))
    expect(
      (
        await attackerPost('rekey', {
          ...k1Owner.fields,
          epoch: 3,
          wraps: [
            { memberId: k2Owner.memberId, wrap: fakeWrap() },
            { memberId: buddy.memberId, wrap: fakeWrap() },
          ],
          link: fakeLink(),
        })
      ).body
    ).toEqual(spacesError('gone'))
    expect(
      (
        await attackerPost('member/remove', {
          ...k1Owner.fields,
          removeId: buddy.memberId,
        })
      ).body
    ).toEqual(spacesError('gone'))
    expect((await attackerPost('delete', k1Owner.fields)).body).toEqual(
      spacesError('gone')
    )
    expect((await k1Owner.live()).status).toBe(410)

    // Owner's K1-derived guest link is ended (410 gone reason: 'ended') for both sync and put.
    const guestSync = await ownerLink.guest.sync()
    expect(guestSync.status).toBe(410)
    expect(guestSync.body).toMatchObject({ code: 'gone', reason: 'ended' })
    const guestPut = await ownerLink.guest.put([
      { recordId: `s.${streetA}.${uuid()}`, epoch: 2 },
    ])
    expect(guestPut.status).toBe(410)
    expect(guestPut.body).toMatchObject({ code: 'gone', reason: 'ended' })

    // Buddy's guest link (not created by k1Owner) remains active!
    expect((await buddyLink.guest.sync()).status).toBe(200)

    // Old tokenHash and old memberId are gone from SQLite tables.
    const storage = h.spaces.storage(k1Owner.spaceId)
    const dump = JSON.stringify(
      storage
        .tables()
        .map((table) => storage.query(`SELECT * FROM ${table}`))
    )
    expect(dump).not.toContain(await k1Owner.tokenHash())
    expect(dump).not.toContain(k1Owner.dhPub)
  })

  it('rotates a non-owner holder in a scoped space preserving holder, scopes, invite_author, and onward invited_by', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create(undefined, { mode: 'scoped' })).status).toBe(200)
    const street = scopeId()

    advance(1_000)
    const holderK1 = await owner.other()
    const handoffInvite = await owner.invite(
      {},
      {
        scopes: [street],
        handoff: true,
      }
    )
    expect((await holderK1.join(handoffInvite)).status).toBe(200)

    advance(1_000)
    const helper = await owner.other()
    const helperInvite = await holderK1.invite({}, { scopes: [street] })
    expect((await helper.join(helperInvite)).status).toBe(200)
    expect(
      (await holderK1.put([{ recordId: `i.${helperInvite.inviteId}` }])).status
    ).toBe(200)

    const holderLink = await openLink(holderK1, [street])
    expect(holderLink.response.status).toBe(200)

    const holderK2 = await SpaceMember.open(h.env, owner.spaceId)
    advance(1_000)
    expect((await rotate(holderK1, holderK2)).status).toBe(200)

    // Holder K2 still holds the street, can still write to it, can still update i.<helperInvite>,
    // and can still remove the helper they invited!
    const synced = await owner.sync()
    expect(synced.body.rekeyNeeded).toBe(true)
    expect(synced.body.holders).toEqual([
      {
        scopeId: street,
        memberId: holderK2.memberId,
        inviteId: null,
        since: START + 1_000,
      },
    ])
    expect(
      synced.body.members.find(
        (m: { memberId: string }) => m.memberId === helper.memberId
      )
    ).toMatchObject({ invitedBy: holderK2.memberId, scopes: [street] })

    // Holder K2 can write street records and rewrite their own invite record.
    expect(
      (
        await holderK2.put([
          { recordId: `s.${street}.${uuid()}` },
          { recordId: `i.${helperInvite.inviteId}` },
        ])
      ).status
    ).toBe(200)

    // Holder K1's guest link is ended, and K1 cannot authenticate anymore.
    expect((await holderLink.guest.sync()).status).toBe(410)
    expect((await holderK1.sync()).status).toBe(410)

    // Holder K1's old tokenHash is also purged from the used invite row.
    const storage = h.spaces.storage(owner.spaceId)
    const dump = JSON.stringify(
      storage.query('SELECT * FROM invite')
    )
    expect(dump).not.toContain(await holderK1.tokenHash())
  })

  it('allows suspended accounts to rotate their key', async () => {
    const k1 = await SpaceMember.open(h.env)
    expect((await k1.create()).status).toBe(200)
    await h
      .accountsDb!.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?")
      .bind(k1.session.accountId)
      .run()
    resetAccountStatusCache()

    const k2 = await SpaceMember.open(h.env, k1.spaceId, k1.session)
    const res = await rotate(k1, k2)
    expect(res.status).toBe(200)
    expect((await k2.sync()).status).toBe(200)
  })

  it('enforces validation, auth, conflict, and kill-switch rules', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    const buddy = await owner.other()
    await buddy.joinVia(owner)
    const next = await SpaceMember.open(h.env, owner.spaceId)

    // Wrong token -> forbidden
    expect(
      (
        await owner.send('member/rotate', {
          ...owner.fields,
          token: buddy.token,
          newMemberId: next.memberId,
          newDhPub: next.dhPub,
          newTokenHash: await next.tokenHash(),
          newWrap: fakeWrap(),
        })
      ).body
    ).toEqual(spacesError('forbidden'))

    // newMemberId doesn't commit to newDhPub -> bad_request
    expect(
      (
        await owner.send('member/rotate', {
          ...owner.fields,
          newMemberId: randomId(),
          newDhPub: next.dhPub,
          newTokenHash: await next.tokenHash(),
          newWrap: fakeWrap(),
        })
      ).body
    ).toEqual(spacesError('bad_request'))

    // Self-rotation (same memberId) -> bad_request
    expect((await rotate(owner, owner)).body).toEqual(
      spacesError('bad_request')
    )

    // Existing memberId -> conflict
    expect((await rotate(owner, buddy)).body).toEqual(spacesError('conflict'))

    // Non-member -> gone
    expect((await rotate(next, owner)).body).toEqual(spacesError('gone'))

    // Kill switch off -> disabled
    await h.kv.put('spaces:enabled', 'false')
    expect((await rotate(owner, next)).body).toMatchObject(
      spacesError('disabled')
    )
    await h.kv.put('spaces:enabled', 'true')

    // Deleted space -> gone with reason: 'deleted'
    expect((await owner.send('delete', owner.fields)).status).toBe(200)
    const onDeleted = await rotate(owner, next)
    expect(onDeleted.status).toBe(410)
    expect(onDeleted.body).toMatchObject({ code: 'gone', reason: 'deleted' })
    void HOUR
  })
})
