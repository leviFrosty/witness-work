import { describe, expect, it, vi } from 'vitest'
import { toB64u } from '@/features/buddies/lib/bytes'
import type {
  BuddiesTerritoriesDeps,
  TerritoryInviteSend,
} from '@/features/buddies/lib/engine'
import { RelayError } from '@/features/buddies/lib/relay'
import { incomingCarInviteKey } from '@/features/buddies/lib/state'
import {
  pair,
  random,
  setup,
} from '@/features/buddies/lib/testing/engineHarness'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const id = () => toB64u(random(16))

function territoriesStub(onBuddyGone?: (inboxId: string) => void) {
  const deps: BuddiesTerritoriesDeps = {
    memberships: () => ({ territories: {}, leftTerritories: {} }),
    mergeMemberships: () => {},
    openInvitesTo: () => [],
    replyApplies: () => true,
    isOnCar: () => false,
    inviteOpen: () => true,
    onEvent: () => {},
    ...(onBuddyGone ? { onBuddyGone } : {}),
  }
  return deps
}

describe('buddies engine regressions', () => {
  it('rejects cached identity callers after retireInbox without issuing relay requests', async () => {
    const env = setup()
    const mom = env.user('Mom')
    await mom.engine.ensureInbox()

    mom.engine.retireInbox(mom.inboxId)
    const from = env.fake.requests.length
    await expect(mom.engine.ensureInbox()).rejects.toEqual(
      new RelayError('cancelled', 0)
    )
    await expect(mom.engine.sync()).rejects.toEqual(
      new RelayError('cancelled', 0)
    )
    expect(env.fake.requests.length).toBe(from)
  })

  it('rejects cached identity callers while leaveThisDevice is awaiting unregisterDevice', async () => {
    const env = setup()
    const mom = env.user('Mom')
    await mom.engine.ensureInbox()
    mom.store.setState({ deviceId: 'dev-1' })

    let releaseUnregister!: () => void
    let startedUnregister!: () => void
    const unregisterStarted = new Promise<void>((resolve) => {
      startedUnregister = resolve
    })
    const unregisterPaused = new Promise<void>((resolve) => {
      releaseUnregister = resolve
    })
    env.setAfterOp(async (op) => {
      if (op !== 'device/unregister') return
      startedUnregister()
      await unregisterPaused
    })

    const leaving = mom.engine.leaveThisDevice()
    await unregisterStarted

    await expect(mom.engine.ensureInbox()).rejects.toEqual(
      new RelayError('cancelled', 0)
    )

    releaseUnregister()
    await leaving
  })

  it('deduplicates concurrent confirmClaim calls for the same invite without duplicating the buddy', async () => {
    const env = setup()
    const onPaired = vi.fn()
    const mom = env.user('Mom', undefined, undefined, { onPaired })
    const anna = env.user('Anna')

    const link = await mom.engine.createInvite()
    await anna.engine.acceptInvite(link)
    await mom.engine.sync()
    const [claim] = mom.store.getState().incomingClaims

    await Promise.all([
      mom.engine.confirmClaim(claim.inviteId),
      mom.engine.confirmClaim(claim.inviteId),
    ])

    expect(mom.store.getState().buddies).toHaveLength(1)
    expect(mom.store.getState().buddies[0].inboxId).toBe(anna.inboxId)
    expect(mom.store.getState().incomingClaims).toEqual([])
    expect(onPaired).toHaveBeenCalledTimes(1)
  })

  it('does not duplicate a buddy when another device confirms and merges the buddy while confirmClaim is in flight', async () => {
    const env = setup()
    const onPaired = vi.fn()
    const mom = env.user('Mom', undefined, undefined, { onPaired })
    const anna = env.user('Anna')

    const link = await mom.engine.createInvite()
    await anna.engine.acceptInvite(link)
    await mom.engine.sync()
    const [claim] = mom.store.getState().incomingClaims

    env.setAfterOp(async (op) => {
      if (op !== 'event/put') return
      env.setAfterOp(null)
      mom.store.setState((current) => ({
        buddies: [
          ...current.buddies,
          {
            inboxId: claim.inboxId,
            name: claim.name,
            dhPub: claim.dhPub,
            inviteSecret: claim.secret,
            status: 'active',
            pairedAt: env.now(),
            colorIndex: 0,
          },
        ],
      }))
    })

    await mom.engine.confirmClaim(claim.inviteId)

    expect(mom.store.getState().buddies).toHaveLength(1)
    expect(mom.store.getState().buddies[0].inboxId).toBe(anna.inboxId)
    expect(mom.store.getState().incomingClaims).toEqual([])
    expect(onPaired).not.toHaveBeenCalled()
  })

  it('records deps.now() as removedAt and notifies once when a write finds a buddy gone', async () => {
    const env = setup()
    const notSent: { reason: string; names: string[] }[] = []
    const gone: string[] = []
    const anna = env.user('Anna', undefined, undefined, {
      onSharesNotSent: (notice) => notSent.push(notice),
      territories: territoriesStub((inboxId) => gone.push(inboxId)),
    })
    const joe = env.user('Joe')

    await pair(anna, joe)
    const pairedAt = anna.store.getState().buddies[0].pairedAt

    env.advance(HOUR)
    const goneAt = env.now()
    expect(goneAt).toBeGreaterThan(pairedAt)

    anna.setShares([
      {
        key: 'plan:1',
        type: 'plan',
        details: {
          title: 'Saturday',
          d: '2026-09-26',
          s: 540,
          m: 120,
        },
        endsAt: goneAt + 2 * HOUR,
        expiresAt: goneAt + DAY,
        recipients: [joe.inboxId],
      },
    ])

    await joe.engine.removeBuddy(anna.inboxId)
    await anna.engine.publishShares()

    expect(anna.store.getState().buddies).toEqual([])
    expect(anna.store.getState().removedBuddies[joe.inboxId]).toBe(goneAt)
    expect(notSent).toEqual([{ reason: 'gone', names: ['Joe'] }])
    expect(gone).toEqual([joe.inboxId])
  })

  it('removes territoryInvite notifications when carInviteSecrets drops an unjoinable territory invite', async () => {
    const env = setup()
    const anna = env.user('Anna', undefined, undefined, {
      territories: territoriesStub(),
    })
    const joe = env.user('Joe', undefined, undefined, {
      territories: territoriesStub(),
    })
    await pair(anna, joe)

    const invite: TerritoryInviteSend = {
      spaceId: id(),
      inviteId: id(),
      joinSecret: toB64u(random(32)),
      epoch: 1,
      key: toB64u(random(32)),
      title: '12 · North Hill',
      streets: [],
      handoff: false,
      people: 1,
      expiresAt: env.now() + 7 * DAY,
    }
    const key = incomingCarInviteKey(anna.inboxId, invite.inviteId)

    await anna.engine.sendTerritoryInvite(joe.inboxId, invite)
    await joe.engine.sync()

    expect(joe.store.getState().carInvites[key]?.status).toBe('pending')
    expect(
      joe.store
        .getState()
        .notifications.filter((n) => n.kind === 'territoryInvite')
    ).toHaveLength(1)

    joe.inviteSecrets.clear()
    await expect(joe.engine.carInviteSecrets(key)).resolves.toBeNull()

    expect(joe.store.getState().carInvites[key]).toBeUndefined()
    expect(
      joe.store
        .getState()
        .notifications.filter((n) => n.kind === 'territoryInvite')
    ).toEqual([])
  })
})
