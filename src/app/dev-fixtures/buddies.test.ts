import { describe, expect, it } from 'vitest'
import moment from 'moment'
import {
  BUDDY_FIXTURE_IDS,
  BUDDY_FIXTURE_PLAN_IDS,
  buildBuddiesFixture,
} from '@/app/dev-fixtures/buddies'
import { buildBuddyDayMarkers } from '@/features/buddies/lib/calendarMarkers'
import { scheduleDays } from '@/features/buddies/lib/findTimeTogether'
import { findJoinRequestPlan } from '@/features/buddies/lib/joinRequests'
import { planShareKey } from '@/features/buddies/lib/shares'
import {
  initialBuddiesState,
  shareRepliesForKey,
  withoutExpired,
} from '@/features/buddies/lib/state'

const NOW = new Date('2026-06-10T08:00:00.000Z')

describe('buildBuddiesFixture', () => {
  it('builds 5 local buddies with diverse calendars, shares, pets, badges, and notifications', () => {
    const fixture = buildBuddiesFixture({ now: NOW })

    expect(fixture.buddies).toHaveLength(5)
    expect(fixture.buddies.every((b) => b.local === true)).toBe(true)
    expect(fixture.buddies.every((b) => b.status === 'active')).toBe(true)

    for (const buddy of fixture.buddies) {
      const card = fixture.cards[buddy.inboxId]
      expect(card).toBeDefined()
      expect(card.days.length).toBeGreaterThanOrEqual(20)
    }

    const hannahSlot = fixture.cards[BUDDY_FIXTURE_IDS.hannah].days[0].p[0]
    expect(hannahSlot.s).toBeTypeOf('number')

    const naomiSlot = fixture.cards[BUDDY_FIXTURE_IDS.naomi].days[0].p[0]
    expect(naomiSlot.s).toBeUndefined()
    expect(naomiSlot.t).toBeDefined()

    const mateoSlot = fixture.cards[BUDDY_FIXTURE_IDS.mateo].days[0].p[0]
    expect(mateoSlot.s).toBeUndefined()
    expect(mateoSlot.t).toBeUndefined()
  })

  it('survives withoutExpired without losing any shares, join requests, or notifications', () => {
    const fixture = buildBuddiesFixture({ now: NOW })
    const state = {
      ...initialBuddiesState,
      buddies: fixture.buddies,
      cards: fixture.cards,
      incomingShares: fixture.incomingShares,
      outgoingShares: fixture.outgoingShares,
      shareReplies: fixture.shareReplies,
      joinRequests: fixture.joinRequests,
      badgeReactions: fixture.badgeReactions,
      notifications: fixture.notifications,
    }

    const kept = withoutExpired(state, NOW.getTime())
    expect(Object.keys(kept.incomingShares)).toHaveLength(
      Object.keys(fixture.incomingShares).length
    )
    expect(Object.keys(kept.joinRequests)).toHaveLength(
      Object.keys(fixture.joinRequests).length
    )
    expect(kept.notifications).toHaveLength(fixture.notifications.length)
  })

  it('produces calendar markers, Find Time Together overlaps, and a matching join request plan', () => {
    const fixture = buildBuddiesFixture({ now: NOW })
    const today = moment(NOW).format('YYYY-MM-DD')
    const replyState = {
      registeredInboxId: null,
      outgoingShares: fixture.outgoingShares,
      shareReplies: fixture.shareReplies,
    }

    const markers = buildBuddyDayMarkers({
      buddies: fixture.buddies,
      sharing: initialBuddiesState.sharing,
      cards: fixture.cards,
      dayPlans: fixture.dayPlans,
      repliesFor: (plan) =>
        shareRepliesForKey(replyState, planShareKey(plan.id), () => ''),
      incomingShares: Object.values(fixture.incomingShares),
      now: NOW.getTime(),
      today,
    })

    expect(markers[today]?.withBuddies.map((b) => b.inboxId)).toContain(
      BUDDY_FIXTURE_IDS.hannah
    )
    for (const marker of Object.values(markers)) {
      expect(marker.goingOut.map((b) => b.inboxId)).not.toContain(
        BUDDY_FIXTURE_IDS.grace
      )
    }

    const days = scheduleDays(
      today,
      14,
      [
        fixture.cards[BUDDY_FIXTURE_IDS.hannah].days,
        fixture.cards[BUDDY_FIXTURE_IDS.caleb].days,
      ],
      8 * 60
    )
    expect(days.some((d) => d.overlaps.length > 0)).toBe(true)

    const [request] = Object.values(fixture.joinRequests)
    const matched = findJoinRequestPlan(request, fixture.dayPlans, [])
    expect(matched?.source).toBe('day')
    expect(matched?.plan.id).toBe(BUDDY_FIXTURE_PLAN_IDS.joinable)
  })
})
