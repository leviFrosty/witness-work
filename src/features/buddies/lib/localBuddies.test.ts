import { describe, expect, it, vi } from 'vitest'
import moment from 'moment'
import { open } from '@/features/buddies/lib/crypto'
import { aad, deriveIdentity } from '@/features/buddies/lib/keys'
import { rosterSchema } from '@/features/buddies/lib/schemas'
import { planShareKey } from '@/features/buddies/lib/shares'
import {
  type Buddy,
  type IncomingShare,
  incomingShareKey,
} from '@/features/buddies/lib/state'
import { pair, setup } from '@/features/buddies/lib/testing/engineHarness'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

const decode = (bytes: Uint8Array) =>
  JSON.parse(new TextDecoder().decode(bytes))

const PLACEHOLDER_DH_PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const PLACEHOLDER_INVITE_SECRET = 'AAAAAAAAAAAAAAAAAAAAAA'

function makeLocalBuddy(
  inboxId: string,
  name: string,
  colorIndex: number
): Buddy {
  return {
    inboxId,
    name,
    dhPub: PLACEHOLDER_DH_PUB,
    inviteSecret: PLACEHOLDER_INVITE_SECRET,
    status: 'active',
    pairedAt: 1_700_000_000_000,
    colorIndex,
    badges: [{ c: 'monthsShared', l: 3 }],
    local: true,
  }
}

describe('local mock buddies isolation in buddies engine', () => {
  it('keeps local buddies across real relay syncs and never uploads them to the relay roster', async () => {
    const env = setup()
    const mom = env.user('Mom')
    const anna = env.user('Anna')
    await pair(mom, anna)

    const hannah = makeLocalBuddy('dev-buddy-hannah', 'Hannah Morales', 1)
    const caleb = makeLocalBuddy('dev-buddy-caleb', 'Caleb Osei', 2)
    mom.store.setState((state) => ({
      buddies: [...state.buddies, hannah, caleb],
    }))

    await mom.engine.sync()
    await mom.engine.publishCards({ edited: true })

    const ids = mom.store.getState().buddies.map((b) => b.inboxId)
    expect(ids).toContain(anna.inboxId)
    expect(ids).toContain(hannah.inboxId)
    expect(ids).toContain(caleb.inboxId)
    expect(ids).toHaveLength(3)

    const blob = env.fake.inboxes.get(mom.inboxId)!.roster!.blob
    const roster = rosterSchema.parse(
      decode(
        open(deriveIdentity(mom.seed).rosterKey, blob, aad.roster(mom.inboxId))
      )
    )
    expect(roster.buddies.map((b) => b.inboxId)).toEqual([anna.inboxId])

    const kinds = await mom.engine.joinRequestPushKinds()
    expect(kinds).toHaveLength(1)

    for (const req of env.fake.requests) {
      expect(JSON.stringify(req)).not.toContain('dev-buddy-')
    }
  })

  it('handles askToJoin, replyToShare, preferences, badge reactions, and removeBuddy offline with zero relay requests', async () => {
    const env = setup()
    const me = env.user('Levi', undefined, undefined, {
      planningEnabled: () => true,
    })
    me.setEnabled(false)
    const now = env.now()
    const futureDay = moment(now).add(4, 'days').format('YYYY-MM-DD')
    const hannah = makeLocalBuddy('dev-buddy-hannah', 'Hannah Morales', 0)
    const mateo = makeLocalBuddy('dev-buddy-mateo', 'Mateo Silva', 1)
    const shareId = 'dev-buddy-share-pending'
    const shareKey = incomingShareKey(hannah.inboxId, shareId)
    const incomingShare: IncomingShare = {
      from: hannah.inboxId,
      shareId,
      type: 'plan',
      rev: 1,
      details: { d: futureDay, s: 9 * 60 + 30, m: 120, title: 'Morning group' },
      suggestFor: now - 1000,
      expiresAt: now + 6 * 24 * 60 * 60 * 1000,
      receivedAt: now - 1000,
      status: 'pending',
    }
    me.store.setState({
      onboardingComplete: true,
      buddies: [hannah, mateo],
      incomingShares: { [shareKey]: incomingShare },
    })

    const before = env.fake.requests.length

    await me.engine.askToJoin(
      hannah.inboxId,
      futureDay,
      { s: 14 * 60, m: 120 },
      now + 5 * 24 * 60 * 60 * 1000
    )
    const [req] = Object.values(me.store.getState().askedToJoin)
    expect(req).toBeDefined()
    expect(req.sentRev).toBe(req.rev)
    await me.engine.withdrawJoinRequest(req.id)
    expect(me.store.getState().askedToJoin[req.id].withdrawn).toBe(true)

    await me.engine.replyToShare(shareKey, 'going')
    expect(me.store.getState().incomingShares[shareKey].status).toBe('going')
    expect(
      me.store.getState().incomingShares[shareKey].unsentReplyRev
    ).toBeUndefined()

    const result = await me.engine.suggestPlanTime(
      shareKey,
      incomingShare.suggestFor!,
      { d: futureDay, s: 11 * 60 }
    )
    expect(result).toBe('sent')

    await me.engine.reactToBadge(
      hannah.inboxId,
      { c: 'monthsShared', l: 3 },
      'fire'
    )
    expect(
      me.store.getState().sentBadgeReactions[hannah.inboxId]?.['monthsShared.3']
        ?.e
    ).toBe('fire')

    await me.engine.setNickname(hannah.inboxId, 'Han')
    await me.engine.setColor(hannah.inboxId, '#ff5500')
    await me.engine.setBuddySetting(mateo.inboxId, 'showOnCalendar', true)
    const updatedHannah = me.store
      .getState()
      .buddies.find((b) => b.inboxId === hannah.inboxId)
    expect(updatedHannah?.nickname).toBe('Han')
    expect(updatedHannah?.color).toBe('#ff5500')

    await me.engine.removeBuddy(mateo.inboxId)
    expect(
      me.store.getState().buddies.some((b) => b.inboxId === mateo.inboxId)
    ).toBe(false)
    expect(me.store.getState().removedBuddies[mateo.inboxId]).toBeUndefined()

    expect(env.fake.requests.length).toBe(before)
  })

  it('publishes outgoing shares to local buddies without failing or dropping them', async () => {
    const env = setup()
    const now = env.now()
    const hannah = makeLocalBuddy('dev-buddy-hannah', 'Hannah Morales', 0)
    const me = env.user('Levi', undefined, undefined, {
      getShares: () => [
        {
          key: planShareKey('local-test-plan'),
          type: 'plan',
          details: { d: '2026-06-15', s: 540, m: 120, title: 'Test' },
          recipients: [hannah.inboxId],
          endsAt: now + 7 * 24 * 60 * 60 * 1000,
          expiresAt: now + 8 * 24 * 60 * 60 * 1000,
        },
      ],
    })
    await me.engine.ensureInbox()
    me.store.setState({ buddies: [hannah] })

    const before = env.fake.requests.length
    await me.engine.publishShares()

    expect(
      me.store.getState().buddies.some((b) => b.inboxId === hannah.inboxId)
    ).toBe(true)
    expect(
      me.store.getState().outgoingShares[planShareKey('local-test-plan')]?.sent[
        hannah.inboxId
      ]
    ).toBeDefined()
    expect(env.fake.requests.length).toBe(before)
  })
})
