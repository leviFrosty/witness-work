import { expect, it } from 'vitest'
import { buddyTogetherMonths } from '@/features/buddies/lib/badgeEvidence'
import type { BuddiesState } from '@/features/buddies/lib/state'

it('counts only current Going replies as badge evidence', () => {
  const now = new Date(2026, 9, 7, 12)
  const share = {
    shareId: 's',
    type: 'plan' as const,
    expiresAt: now.getTime() + 1000,
    sent: {},
  }
  const going = { status: 'going' as const, rev: 1, at: now.getTime() }
  const compute = (
    unsentShares: BuddiesState['unsentShares'],
    invited: string[]
  ) =>
    buddyTogetherMonths({
      now,
      visits: [],
      dayPlans: [{ id: 'p', date: now, minutes: 60, buddies: invited }],
      state: {
        unsentShares,
        outgoingShares: { 'plan:p': share },
        incomingShares: {},
        shareReplies: { s: { anna: going } },
      },
    })
  expect(compute({}, ['ben'])).toEqual([])
  expect(
    compute({ 'plan:p': { anna: { reason: 'gone', name: 'Anna', at: 0 } } }, [
      'anna',
    ])
  ).toEqual([])
  expect(compute({}, ['anna'])).toEqual(['2026-10'])
})
