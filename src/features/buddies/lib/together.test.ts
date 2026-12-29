import { isOpenFollowUpInvitation } from '@/features/buddies/lib/linkedPlans'
import { awaitsAnswer, type IncomingShare } from '@/features/buddies/lib/state'
import { buddyShortcutSummary } from '@/features/buddies/lib/buddyShortcutSummary'
import { attendanceSummary } from '@/lib/buddyAttendanceText'
import { describe, expect, it, vi } from 'vitest'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import type { DayPlan } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import { followUpShareKey, planShareKey } from '@/features/buddies/lib/shares'
import {
  buildTogether,
  isTogether,
  buildTogetherWithBuddies,
} from '@/features/buddies/lib/together'

vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: enUS } = await import('@/locales/en-US.json')
  const i18n = new I18n({ 'en-us': enUS })
  i18n.locale = 'en-us'
  return { default: i18n }
})

const today = new Date(2026, 9, 5, 9)

const dayPlan = (id: string, date: string, extra?: Partial<DayPlan>) =>
  ({
    id,
    date: normalizeDateForStorage(date),
    minutes: 60,
    ...extra,
  }) as DayPlan

const incoming = (
  shareId: string,
  d: string,
  status: IncomingShare['status'],
  from = 'maria'
): IncomingShare => ({
  from,
  shareId,
  type: 'plan',
  rev: 1,
  details: { d, s: 540, m: 120 },
  expiresAt: Number.MAX_SAFE_INTEGER,
  receivedAt: 0,
  status,
})

const followUpVisit = (id: string, date: Date, buddies: string[]) =>
  ({
    id,
    contact: { id: 'c1' },
    date,
    isBibleStudy: false,
    followUp: { date, notifyMe: false, buddies },
  }) as Visit

const build = (input: Partial<Parameters<typeof buildTogether>[0]>) =>
  buildTogether({
    inboxId: 'maria',
    incomingShares: {},
    dayPlans: [],
    visits: [],
    contacts: [],
    replyFor: () => undefined,
    today,
    ...input,
  })

describe('buildTogether', () => {
  it('closes the notification and Follow-up detail at the visit time or expiry', () => {
    const share = {
      ...incoming('end', '2026-10-05', 'pending'),
      type: 'followUp' as const,
    }
    const now = today.getTime()
    const entry = {
      id: 'id',
      kind: 'shareInvite' as const,
      shareKey: 'key',
      name: 'Maria',
      at: 0,
      read: false,
    }
    const state = { incomingClaims: [], incomingShares: { key: share } }
    expect(isOpenFollowUpInvitation(share, now - 1)).toBe(true)
    expect(awaitsAnswer(entry, state, now - 1)).toBe(true)
    expect(isOpenFollowUpInvitation(share, now)).toBe(false)
    expect(awaitsAnswer(entry, state, now)).toBe(false)
    share.expiresAt = now - 1
    expect(isOpenFollowUpInvitation(share, now - 1)).toBe(false)
    expect(awaitsAnswer(entry, state, now - 1)).toBe(false)
  })

  it('drops expired and finished events while keeping open quick replies', () => {
    const ended = {
      ...incoming('end', '2026-10-05', 'pending'),
      details: { d: '2026-10-05', s: 480, m: 60 },
    }
    const { needsAnswer, together } = build({
      incomingShares: {
        end: ended,
        expired: {
          ...incoming('x', '2026-10-06', 'pending'),
          expiresAt: today.getTime(),
        },
        followUp: {
          ...ended,
          type: 'followUp',
          details: { d: '2026-10-05', s: 540 },
        },
        answered: { ...ended, status: 'going' },
        open: incoming('open', '2026-10-05', 'pending'),
        anytime: { ...ended, details: { d: '2026-10-05' } },
      },
      dayPlans: [
        dayPlan('over', '2026-10-05', {
          buddies: ['maria'],
          startTimeInMinutes: 480,
        }),
      ],
      visits: [followUpVisit('v', today, ['maria'])],
    })
    expect(needsAnswer.map((item) => item.key)).toEqual([
      'in:anytime',
      'in:open',
    ])
    expect(together).toEqual([])
  })

  it('splits unanswered invitations from answered ones', () => {
    const { needsAnswer, together } = build({
      incomingShares: {
        'maria|a': incoming('a', '2026-10-08', 'pending'),
        'maria|b': incoming('b', '2026-10-07', 'declined'),
        'maria|c': incoming('c', '2026-10-09', 'cancelled'),
        'anna|d': incoming('d', '2026-10-09', 'pending', 'anna'),
        'maria|e': incoming('e', '2026-10-01', 'pending'),
      },
    })
    expect(needsAnswer.map((item) => item.key)).toEqual(['in:maria|a'])
    expect(together.map((item) => item.key)).toEqual(['in:maria|b'])
  })

  it('hides ended and expired invitations from Home and buddy detail', () => {
    const share = incoming('a', '2026-10-05', 'pending')
    const result = build({
      today: new Date(2026, 9, 5, 11),
      incomingShares: {
        'maria|a': share,
        'maria|b': incoming('b', '2026-10-05', 'declined'),
        'maria|c': { ...incoming('c', '2026-10-06', 'pending'), expiresAt: 1 },
        'maria|d': incoming('d', '2026-10-06', 'pending'),
      },
    })
    expect(result.needsAnswer.map((item) => item.key)).toEqual(['in:maria|d'])
    expect(result.together).toEqual([])
  })

  it('counts an invitation answered on another device as going', () => {
    const { needsAnswer, together } = build({
      incomingShares: { 'maria|a': incoming('a', '2026-10-08', 'pending') },
      dayPlans: [
        dayPlan('linked', '2026-10-08', {
          buddyShare: { from: 'maria', shareId: 'a' },
        }),
      ],
    })
    expect(needsAnswer).toEqual([])
    expect(together[0]).toMatchObject({ status: 'going', planId: 'linked' })
  })

  it("lists this User's upcoming invitations to the buddy, soonest first", () => {
    const followUpDate = new Date(2026, 9, 6, 10)
    const { together } = build({
      dayPlans: [
        dayPlan('later', '2026-10-10', { buddies: ['maria'] }),
        dayPlan('past', '2026-10-01', { buddies: ['maria'] }),
        dayPlan('other', '2026-10-07', { buddies: ['anna'] }),
        dayPlan('soon', '2026-10-05', {
          buddies: ['maria'],
          startTimeInMinutes: 600,
        }),
      ],
      visits: [
        followUpVisit('v1', followUpDate, ['maria']),
        followUpVisit('v2', new Date(2026, 9, 1), ['maria']),
      ],
      contacts: [{ id: 'c1', name: 'John Smith' }],
      replyFor: (key) =>
        key === planShareKey('later')
          ? { status: 'going', rev: 1, at: 0 }
          : key === followUpShareKey('v1')
            ? { status: 'declined', rev: 1, at: 0 }
            : undefined,
    })
    expect(
      together.map((item) => [
        item.key,
        item.direction === 'outgoing' && item.attendees[0].status,
        item.direction,
      ])
    ).toEqual([
      ['plan:soon', 'invited', 'outgoing'],
      ['followUp:v1', 'declined', 'outgoing'],
      ['plan:later', 'going', 'outgoing'],
    ])
    expect(together[1].details.firstName).toBe('John')
  })
})

describe('buildTogetherWithBuddies', () => {
  it("merges every buddy's, soonest first, each with its buddy", () => {
    const { needsAnswer, together } = buildTogetherWithBuddies({
      buddies: [{ inboxId: 'maria' }, { inboxId: 'anna' }],
      incomingShares: {
        'maria|a': incoming('a', '2026-10-09', 'pending'),
        'anna|b': incoming('b', '2026-10-07', 'pending', 'anna'),
        'anna|c': incoming('c', '2026-10-06', 'declined', 'anna'),
        'ben|d': incoming('d', '2026-10-06', 'pending', 'ben'),
      },
      dayPlans: [dayPlan('mine', '2026-10-08', { buddies: ['maria'] })],
      visits: [],
      contacts: [],
      replyFor: (inboxId, key) =>
        inboxId === 'maria' && key === planShareKey('mine')
          ? { status: 'going', rev: 1, at: 0 }
          : undefined,
      today,
    })
    expect(
      needsAnswer.map((item) => [
        item.key,
        item.direction === 'incoming' && item.inboxId,
      ])
    ).toEqual([
      ['in:anna|b', 'anna'],
      ['in:maria|a', 'maria'],
    ])
    expect(together).toMatchObject([
      { key: 'in:anna|c', inboxId: 'anna', status: 'declined' },
      { key: 'plan:mine', attendees: [{ inboxId: 'maria', status: 'going' }] },
    ])
  })

  it('shows a Plan shared with several buddies once, awaiting all replies', () => {
    const { together } = buildTogetherWithBuddies({
      buddies: [{ inboxId: 'maria' }, { inboxId: 'anna' }],
      incomingShares: {},
      dayPlans: [dayPlan('mine', '2026-10-08', { buddies: ['anna', 'maria'] })],
      visits: [],
      contacts: [],
      replyFor: () => undefined,
      today,
    })
    expect(together).toMatchObject([
      {
        key: 'plan:mine',
        attendees: [
          { inboxId: 'anna', status: 'invited' },
          { inboxId: 'maria', status: 'invited' },
        ],
      },
    ])
    expect(together.find(isTogether)).toBeUndefined()
    expect(buddyShortcutSummary(0, 0, together)).toBe('Awaiting reply')
    expect(buddyShortcutSummary(0, 1, together)).toBe('Needs your answer')
  })

  it('retains a failed invitation after removing a buddy, only on the group list', () => {
    const event = {
      dayPlans: [dayPlan('mine', '2026-10-08', {})],
      unsentShares: {
        'plan:mine': { ben: { name: 'Ben', reason: 'gone' as const, at: 0 } },
      },
    }
    expect(build(event).together).toEqual([])
    expect(
      buildTogetherWithBuddies({
        ...event,
        buddies: [],
        incomingShares: {},
        visits: [],
        contacts: [],
        today,
        replyFor: () => undefined,
      }).together
    ).toMatchObject([{ attendees: [{ formerName: 'Ben', status: 'unsent' }] }])
  })

  it('summarizes every reply even when the first buddy declined, ignoring failed sends', () => {
    const ids = ['anna', 'ben', 'cara', 'tom']
    const { together } = buildTogetherWithBuddies({
      buddies: ids.map((inboxId) => ({ inboxId })),
      incomingShares: {},
      dayPlans: [dayPlan('mine', '2026-10-08', { buddies: ids })],
      visits: [followUpVisit('v', new Date(2026, 9, 7, 10), ['anna', 'cara'])],
      contacts: [],
      replyFor: (id) =>
        id === 'tom'
          ? undefined
          : { status: id === 'anna' ? 'declined' : 'going', rev: 1, at: 0 },
      unsentShares: {
        'plan:mine': { cara: { name: 'Cara', reason: 'gone', at: 0 } },
        'followUp:v': { cara: { name: 'Cara', reason: 'gone', at: 0 } },
      },
      today,
    })
    expect(together.map(isTogether)).toEqual([false, true])
    expect(buddyShortcutSummary(0, 0, together)).toMatch(/^Next together /)
    expect(buddyShortcutSummary(0, 0, together.slice(0, 1))).toBe(
      'Invitation not sent'
    )
    expect(together.find(isTogether)?.key).toBe('plan:mine')
    const plan = together[1]
    expect(
      plan.direction === 'outgoing' && attendanceSummary(plan.attendees)
    ).toBe('1 going · 1 awaiting reply · 1 declined · 1 not sent')
  })
})
