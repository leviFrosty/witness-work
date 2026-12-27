import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHarness, randomId, type Harness } from '../test/buddies'
import { SpaceMember, joinSecret, scopeId, spacesError } from '../test/spaces'
import { resetAccountStatusCache } from '../accounts/auth'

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

const START = Date.UTC(2026, 10, 29, 12)
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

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

const suspend = async (member: SpaceMember) => {
  await h
    .accountsDb!.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?")
    .bind(member.session.accountId)
    .run()
  resetAccountStatusCache()
}

const createTransfer = (
  caller: SpaceMember,
  fields: {
    transferId?: string
    targetMemberId?: string
    inviteId?: string
    expiresAt?: number
  }
) =>
  caller.send('transfer/create', {
    ...caller.fields,
    transferId: fields.transferId ?? randomId(),
    ...(fields.targetMemberId !== undefined
      ? { targetMemberId: fields.targetMemberId }
      : {}),
    ...(fields.inviteId !== undefined ? { inviteId: fields.inviteId } : {}),
    expiresAt: fields.expiresAt ?? Date.now() + DAY,
  })

const cancelTransfer = (caller: SpaceMember, transferId?: string) =>
  caller.send('transfer/cancel', {
    ...caller.fields,
    ...(transferId !== undefined ? { transferId } : {}),
  })

const claimTransfer = (caller: SpaceMember, transferId: string) =>
  caller.send('transfer/claim', {
    ...caller.fields,
    transferId,
  })

describe('2-phase consented ownership transfer (/spaces/v1/transfer/*)', () => {
  it('transfers ownership to an existing member, keeps former owner as member, and lets new owner remove and rekey', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    advance(1_000)
    const buddy = await owner.other()
    await buddy.joinVia(owner)

    // Open live sockets for both members to verify `changed` broadcasts.
    const ownerLive = await owner.live()
    const buddyLive = await buddy.live()
    expect(ownerLive.status).toBe(101)
    expect(buddyLive.status).toBe(101)

    const transferId = randomId()
    const expiresAt = Date.now() + 2 * DAY
    advance(1_000)
    const createdAt = Date.now()

    const created = await createTransfer(owner, {
      transferId,
      targetMemberId: buddy.memberId,
      expiresAt,
    })
    expect(created.status).toBe(200)
    expect(created.body).toEqual({
      ok: true,
      seq: expect.any(Number),
      transfer: {
        transferId,
        fromOwnerId: owner.memberId,
        targetMemberId: buddy.memberId,
        inviteId: null,
        createdAt,
        expiresAt,
      },
    })
    const afterCreateSeq = created.body.seq

    // Both sockets heard `changed`.
    expect(ownerLive.socket!.messages().at(-1)).toEqual({
      type: 'changed',
      seq: afterCreateSeq,
    })
    expect(buddyLive.socket!.messages().at(-1)).toEqual({
      type: 'changed',
      seq: afterCreateSeq,
    })

    // Idempotent retry with same transferId and target does not bump seq.
    const retry = await createTransfer(owner, {
      transferId,
      targetMemberId: buddy.memberId,
      expiresAt,
    })
    expect(retry.status).toBe(200)
    expect(retry.body).toEqual(created.body)

    // Sync exposes `pendingTransfer` to both owner and target.
    for (const member of [owner, buddy]) {
      const synced = await member.sync()
      expect(synced.status).toBe(200)
      expect(synced.body.ownerId).toBe(owner.memberId)
      expect(synced.body.pendingTransfer).toEqual({
        transferId,
        fromOwnerId: owner.memberId,
        targetMemberId: buddy.memberId,
        inviteId: null,
        createdAt,
        expiresAt,
      })
    }

    // Target claims the transfer -> ownership swaps atomically, former owner stays a member.
    advance(1_000)
    const claimed = await claimTransfer(buddy, transferId)
    expect(claimed.status).toBe(200)
    expect(claimed.body).toEqual({
      ok: true,
      seq: afterCreateSeq + 1,
      ownerId: buddy.memberId,
    })
    expect(ownerLive.socket!.messages().at(-1)).toEqual({
      type: 'changed',
      seq: afterCreateSeq + 1,
    })
    expect(buddyLive.socket!.messages().at(-1)).toEqual({
      type: 'changed',
      seq: afterCreateSeq + 1,
    })

    // Sync now shows buddy as owner, no pendingTransfer, and former owner still a member.
    const syncedAfter = await buddy.sync()
    expect(syncedAfter.status).toBe(200)
    expect(syncedAfter.body.ownerId).toBe(buddy.memberId)
    expect('pendingTransfer' in syncedAfter.body).toBe(false)
    expect(
      syncedAfter.body.members.map((m: { memberId: string }) => m.memberId)
    ).toEqual([owner.memberId, buddy.memberId])

    // Former owner can still sync as a normal member, and cannot act as owner anymore.
    expect((await owner.sync()).status).toBe(200)
    expect((await owner.remove(buddy)).body).toEqual(spacesError('forbidden'))

    // New owner can remove the former owner and rekey!
    expect((await buddy.remove(owner)).status).toBe(200)
    expect((await owner.sync()).body).toEqual(spacesError('gone'))
    expect((await buddy.rekey(2, [buddy])).status).toBe(200)
    const finalSync = await buddy.sync()
    expect(finalSync.body.epoch).toBe(2)
    expect(finalSync.body.rekeyNeeded).toBe(false)
    expect(finalSync.body.ownerId).toBe(buddy.memberId)
  })

  it('lets the former owner choose to leave after ownership transfer', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    const buddy = await owner.other()
    await buddy.joinVia(owner)

    const transferId = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId,
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(200)
    expect((await claimTransfer(buddy, transferId)).status).toBe(200)

    // Former owner leaves cleanly; buddy remains owner.
    expect((await owner.leave()).status).toBe(200)
    const synced = await buddy.sync()
    expect(synced.body.ownerId).toBe(buddy.memberId)
    expect(synced.body.members).toHaveLength(1)
    expect(synced.body.rekeyNeeded).toBe(true)
  })

  it('transfers ownership to a non-member via inviteId atomically on join with claimTransfer: true', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)

    const invite = await owner.invite()
    expect(invite.response.status).toBe(200)

    const transferId = randomId()
    const created = await createTransfer(owner, {
      transferId,
      inviteId: invite.inviteId,
    })
    expect(created.status).toBe(200)
    expect(created.body.transfer).toMatchObject({
      transferId,
      fromOwnerId: owner.memberId,
      targetMemberId: null,
      inviteId: invite.inviteId,
    })

    const invitee = await owner.other()
    advance(1_000)
    const joined = await invitee.join(invite, { claimTransfer: true })
    expect(joined.status).toBe(200)
    expect(joined.body).toEqual({
      ok: true,
      seq: expect.any(Number),
      epoch: 1,
      joinedAt: Date.now(),
      ownerId: invitee.memberId,
    })

    // Idempotent retry of join with claimTransfer: true preserves ownerId.
    const joinedRetry = await invitee.join(invite, { claimTransfer: true })
    expect(joinedRetry.status).toBe(200)
    expect(joinedRetry.body).toEqual(joined.body)

    // Sync shows invitee as owner and no pendingTransfer.
    const synced = await invitee.sync()
    expect(synced.status).toBe(200)
    expect(synced.body.ownerId).toBe(invitee.memberId)
    expect('pendingTransfer' in synced.body).toBe(false)
    expect(synced.body.members).toHaveLength(2)
  })

  it('binds inviteId transfer to joinedMemberId when joining without claimTransfer, allowing subsequent claim', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)

    const invite = await owner.invite()
    const transferId = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId,
          inviteId: invite.inviteId,
        })
      ).status
    ).toBe(200)

    const invitee = await owner.other()
    const joined = await invitee.join(invite)
    expect(joined.status).toBe(200)
    expect('ownerId' in joined.body).toBe(false)

    // Pending transfer is now bound to invitee's memberId with inviteId cleared.
    const synced = await invitee.sync()
    expect(synced.body.ownerId).toBe(owner.memberId)
    expect(synced.body.pendingTransfer).toMatchObject({
      transferId,
      fromOwnerId: owner.memberId,
      targetMemberId: invitee.memberId,
      inviteId: null,
    })

    // Invitee can now explicitly claim ownership.
    const claimed = await claimTransfer(invitee, transferId)
    expect(claimed.status).toBe(200)
    expect(claimed.body.ownerId).toBe(invitee.memberId)
    expect((await invitee.sync()).body.ownerId).toBe(invitee.memberId)
  })

  it('refuses non-owner create, self-transfer, unknown targets/invites, and competing transfers', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    const buddy = await owner.other()
    await buddy.joinVia(owner)
    const guest = await owner.other()
    await guest.joinVia(owner)

    // Non-owner cannot transfer/create -> 403 forbidden
    const byBuddy = await createTransfer(buddy, {
      targetMemberId: guest.memberId,
    })
    expect(byBuddy.status).toBe(403)
    expect(byBuddy.body).toEqual(spacesError('forbidden'))

    // Owner cannot transfer to themselves -> 400 bad_request
    const toSelf = await createTransfer(owner, {
      targetMemberId: owner.memberId,
    })
    expect(toSelf.status).toBe(400)
    expect(toSelf.body).toEqual(spacesError('bad_request'))

    // Unknown targetMemberId -> 404 not_found
    const unknownMember = await createTransfer(owner, {
      targetMemberId: randomId(),
    })
    expect(unknownMember.status).toBe(404)
    expect(unknownMember.body).toEqual(spacesError('not_found'))

    // Unknown inviteId -> 404 not_found
    const unknownInvite = await createTransfer(owner, {
      inviteId: randomId(),
    })
    expect(unknownInvite.status).toBe(404)
    expect(unknownInvite.body).toEqual(spacesError('not_found'))

    // Create a valid transfer, then verify a competing transfer returns 409 conflict.
    const t1 = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId: t1,
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(200)

    const competingId = await createTransfer(owner, {
      transferId: randomId(),
      targetMemberId: buddy.memberId,
    })
    expect(competingId.status).toBe(409)
    expect(competingId.body).toEqual(spacesError('conflict'))

    const competingTarget = await createTransfer(owner, {
      transferId: t1,
      targetMemberId: guest.memberId,
    })
    expect(competingTarget.status).toBe(409)
    expect(competingTarget.body).toEqual(spacesError('conflict'))

    // Wrong transferId on claim -> 409 conflict; wrong member on claim -> 403 forbidden
    const wrongIdClaim = await claimTransfer(buddy, randomId())
    expect(wrongIdClaim.status).toBe(409)
    expect(wrongIdClaim.body).toEqual(spacesError('conflict'))

    const wrongMemberClaim = await claimTransfer(guest, t1)
    expect(wrongMemberClaim.status).toBe(403)
    expect(wrongMemberClaim.body).toEqual(spacesError('forbidden'))
  })

  it('allows owner or target to cancel a transfer, refuses third-party guest, and is idempotent when none pending', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    const buddy = await owner.other()
    await buddy.joinVia(owner)
    const guest = await owner.other()
    await guest.joinVia(owner)

    // Cancelling when none pending is idempotent (cancelled: false)
    const none = await cancelTransfer(owner)
    expect(none.status).toBe(200)
    expect(none.body).toEqual({ ok: true, seq: expect.any(Number), cancelled: false })

    // Create transfer to buddy
    const t1 = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId: t1,
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(200)

    // Third-party guest cannot cancel -> 403 forbidden
    const byGuest = await cancelTransfer(guest)
    expect(byGuest.status).toBe(403)
    expect(byGuest.body).toEqual(spacesError('forbidden'))

    // Mismatched transferId -> 409 conflict
    const mismatch = await cancelTransfer(owner, randomId())
    expect(mismatch.status).toBe(409)
    expect(mismatch.body).toEqual(spacesError('conflict'))

    // Target can decline/cancel
    const byTarget = await cancelTransfer(buddy, t1)
    expect(byTarget.status).toBe(200)
    expect(byTarget.body).toEqual({ ok: true, seq: expect.any(Number), cancelled: true })
    expect('pendingTransfer' in (await owner.sync()).body).toBe(false)

    // Retry by target is idempotent
    const retryTarget = await cancelTransfer(buddy, t1)
    expect(retryTarget.status).toBe(200)
    expect(retryTarget.body.cancelled).toBe(false)

    // Owner creates another transfer and cancels it themselves
    const t2 = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId: t2,
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(200)
    const byOwner = await cancelTransfer(owner)
    expect(byOwner.status).toBe(200)
    expect(byOwner.body.cancelled).toBe(true)
    expect('pendingTransfer' in (await buddy.sync()).body).toBe(false)
  })

  it('prunes expired transfers on sync and refuses claiming them with 404 not_found', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    const buddy = await owner.other()
    await buddy.joinVia(owner)

    const t1 = randomId()
    const expiresAt = Date.now() + HOUR
    expect(
      (
        await createTransfer(owner, {
          transferId: t1,
          targetMemberId: buddy.memberId,
          expiresAt,
        })
      ).status
    ).toBe(200)

    // Move past expiry
    advance(HOUR)

    // Claim fails with 404 not_found
    const claimed = await claimTransfer(buddy, t1)
    expect(claimed.status).toBe(404)
    expect(claimed.body).toEqual(spacesError('not_found'))

    // Sync omits pruned transfer
    const synced = await owner.sync()
    expect(synced.status).toBe(200)
    expect('pendingTransfer' in synced.body).toBe(false)

    // Owner can now open a fresh transfer
    const t2 = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId: t2,
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(200)
  })

  it('clears pending transfer when target leaves, target is removed, owner leaves, or invite is deleted', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    const buddy1 = await owner.other()
    await buddy1.joinVia(owner)
    const buddy2 = await owner.other()
    await buddy2.joinVia(owner)

    // 1. Target leaves -> pending transfer cleared
    expect(
      (
        await createTransfer(owner, {
          targetMemberId: buddy1.memberId,
        })
      ).status
    ).toBe(200)
    expect((await buddy1.leave()).status).toBe(200)
    expect('pendingTransfer' in (await owner.sync()).body).toBe(false)

    // 2. Target is removed -> pending transfer cleared
    expect(
      (
        await createTransfer(owner, {
          targetMemberId: buddy2.memberId,
        })
      ).status
    ).toBe(200)
    expect((await owner.remove(buddy2)).status).toBe(200)
    expect('pendingTransfer' in (await owner.sync()).body).toBe(false)

    // 3. Invite deleted -> invite-bound pending transfer cleared
    const invite = await owner.invite()
    expect(
      (
        await createTransfer(owner, {
          inviteId: invite.inviteId,
        })
      ).status
    ).toBe(200)
    expect((await owner.deleteInvite(invite.inviteId)).status).toBe(200)
    expect('pendingTransfer' in (await owner.sync()).body).toBe(false)

    // 4. Owner leaves -> pending transfer cleared
    const buddy3 = await owner.other()
    await buddy3.joinVia(owner)
    advance(1_000)
    const buddy4 = await owner.other()
    await buddy4.joinVia(owner)
    expect(
      (
        await createTransfer(owner, {
          targetMemberId: buddy4.memberId,
        })
      ).status
    ).toBe(200)
    expect((await owner.leave()).status).toBe(200)
    const synced = await buddy3.sync()
    expect(synced.body.ownerId).toBe(buddy3.memberId)
    expect('pendingTransfer' in synced.body).toBe(false)
  })

  it('enforces kill-switch and suspension rules (cancel stays open; create and claim are refused)', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create()).status).toBe(200)
    const buddy = await owner.other()
    await buddy.joinVia(owner)

    const t1 = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId: t1,
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(200)

    // Kill switch off: create and claim refused (503 disabled), cancel still works!
    await h.kv.put('spaces:enabled', 'false')
    expect(
      (
        await createTransfer(owner, {
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(503)
    expect((await claimTransfer(buddy, t1)).status).toBe(503)
    const cancelledOff = await cancelTransfer(owner, t1)
    expect(cancelledOff.status).toBe(200)
    expect(cancelledOff.body.cancelled).toBe(true)
    await h.kv.put('spaces:enabled', 'true')

    // Re-create transfer before testing suspension
    const t2 = randomId()
    expect(
      (
        await createTransfer(owner, {
          transferId: t2,
          targetMemberId: buddy.memberId,
        })
      ).status
    ).toBe(200)

    // Suspended buddy cannot claim (403 suspended), but CAN cancel/decline
    await suspend(buddy)
    const suspendedClaim = await claimTransfer(buddy, t2)
    expect(suspendedClaim.status).toBe(403)
    expect(suspendedClaim.body).toEqual(spacesError('suspended'))
    const suspendedCancel = await cancelTransfer(buddy, t2)
    expect(suspendedCancel.status).toBe(200)
    expect(suspendedCancel.body.cancelled).toBe(true)

    // Suspended owner cannot create (403 suspended)
    await suspend(owner)
    const suspendedCreate = await createTransfer(owner, {
      targetMemberId: buddy.memberId,
    })
    expect(suspendedCreate.status).toBe(403)
    expect(suspendedCreate.body).toEqual(spacesError('suspended'))
  })

  it('refuses ownership transfer ops and claimTransfer joins on scoped spaces', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create(undefined, { mode: 'scoped' })).status).toBe(200)
    const [S1, S2] = [scopeId(), scopeId()]

    const whole = await owner.other()
    await whole.joinVia(owner)
    const street = await owner.other()
    await street.joinVia(owner, { scopes: [S1] })
    const holder = await owner.other()
    await holder.joinVia(owner, { scopes: [S2], handoff: true })
    const openInvite = await owner.invite({}, { scopes: [S1] })
    expect(openInvite.response.status).toBe(200)

    const seqBefore = (await owner.sync()).body.seq

    for (const fields of [
      { targetMemberId: whole.memberId },
      { targetMemberId: street.memberId },
      { targetMemberId: holder.memberId },
      { inviteId: openInvite.inviteId },
    ]) {
      const res = await createTransfer(owner, fields)
      expect(res.status).toBe(400)
      expect(res.body).toEqual(spacesError('bad_request'))
    }

    for (const member of [owner, whole, street, holder]) {
      const createRes = await createTransfer(member, {
        targetMemberId: whole.memberId,
      })
      expect(createRes.status).toBe(400)
      expect(createRes.body).toEqual(spacesError('bad_request'))

      const cancelRes = await cancelTransfer(member)
      expect(cancelRes.status).toBe(400)
      expect(cancelRes.body).toEqual(spacesError('bad_request'))

      const claimRes = await claimTransfer(member, randomId())
      expect(claimRes.status).toBe(400)
      expect(claimRes.body).toEqual(spacesError('bad_request'))
    }

    const invitee = await owner.other()
    const wrong = await joinSecret()
    const wrongSecret = await invitee.join(
      { ...openInvite, joinSecret: wrong.joinSecret },
      { claimTransfer: true }
    )
    expect(wrongSecret.status).toBe(403)
    expect(wrongSecret.body).toEqual(spacesError('forbidden'))

    const badJoin = await invitee.join(openInvite, { claimTransfer: true })
    expect(badJoin.status).toBe(400)
    expect(badJoin.body).toEqual(spacesError('bad_request'))
    expect((await owner.sync()).body.seq).toBe(seqBefore)

    const normalJoin = await invitee.join(openInvite)
    expect(normalJoin.status).toBe(200)
    expect('ownerId' in normalJoin.body).toBe(false)

    const synced = await owner.sync()
    expect(synced.body.ownerId).toBe(owner.memberId)
    expect('pendingTransfer' in synced.body).toBe(false)
  })

  it('never executes or exposes a pre-existing pending_transfer row in a scoped space', async () => {
    const owner = await SpaceMember.open(h.env)
    expect((await owner.create(undefined, { mode: 'scoped' })).status).toBe(200)
    const [S1, S2] = [scopeId(), scopeId()]

    const street = await owner.other()
    await street.joinVia(owner, { scopes: [S1] })
    const holder = await owner.other()
    await holder.joinVia(owner, { scopes: [S2], handoff: true })

    const storage = h.spaces.storage(owner.spaceId)
    const memberTransferId = randomId()
    storage.query(
      `INSERT INTO pending_transfer (id, transfer_id, from_owner_id,
                                     target_member_id, invite_id,
                                     created_at, expires_at)
       VALUES (1, ?, ?, ?, NULL, ?, ?)`,
      memberTransferId,
      owner.memberId,
      holder.memberId,
      Date.now(),
      Date.now() + DAY
    )

    const syncedOwner = await owner.sync()
    expect(syncedOwner.body.ownerId).toBe(owner.memberId)
    expect('pendingTransfer' in syncedOwner.body).toBe(false)
    expect((await claimTransfer(holder, memberTransferId)).body).toEqual(
      spacesError('bad_request')
    )

    const invite = await owner.invite({}, { scopes: [S1] })
    expect(invite.response.status).toBe(200)
    storage.query('DELETE FROM pending_transfer WHERE id = 1')
    storage.query(
      `INSERT INTO pending_transfer (id, transfer_id, from_owner_id,
                                     target_member_id, invite_id,
                                     created_at, expires_at)
       VALUES (1, ?, ?, NULL, ?, ?, ?)`,
      randomId(),
      owner.memberId,
      invite.inviteId,
      Date.now(),
      Date.now() + DAY
    )

    const invitee = await owner.other()
    expect((await invitee.join(invite, { claimTransfer: true })).body).toEqual(
      spacesError('bad_request')
    )
    const joined = await invitee.join(invite)
    expect(joined.status).toBe(200)
    expect('ownerId' in joined.body).toBe(false)

    const after = await owner.sync()
    expect(after.body.ownerId).toBe(owner.memberId)
    expect('pendingTransfer' in after.body).toBe(false)
    expect(
      (
        await owner.send('member/scopes', {
          ...owner.fields,
          target: street.memberId,
          scopes: null,
        })
      ).status
    ).toBe(200)
    expect(
      (
        await owner.send('handoff/end', {
          ...owner.fields,
          scopeId: S2,
        })
      ).status
    ).toBe(200)
  })
})
