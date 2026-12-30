import { groupWaitingDates, waitingForReplies } from './waitingForReplies'
import { describe, expect, it, vi } from 'vitest'
import { formatStartTime } from '@/lib/dates'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import { appLanguage, setNumberConventions } from '@/lib/numbers'
import {
  activeBuddiesForList,
  buildBuddyPlanSummaries,
  unusedInvitesForList,
} from '@/features/buddies/lib/buddyList'
import type {
  Buddy,
  IncomingShare,
  ReceivedCard,
} from '@/features/buddies/lib/state'

vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: enUS } = await import('@/locales/en-US.json')
  const i18n = new I18n({ 'en-us': enUS })
  i18n.locale = 'en-us'
  return { default: i18n }
})

const buddy = (inboxId: string, fields: Partial<Buddy> = {}): Buddy => ({
  inboxId,
  name: inboxId,
  status: 'active',
  pairedAt: 0,
  colorIndex: 0,
  dhPub: '',
  inviteSecret: '',
  ...fields,
})

it('shows an accepted link in requests only, leaving unused links pending', () => {
  const unused = { inviteId: 'open', secret: '', createdAt: 0, expiresAt: 1 }
  const claimed = { ...unused, inviteId: 'accepted' }
  expect(unusedInvitesForList([unused, claimed], [claimed])).toEqual([unused])
  expect(unusedInvitesForList([claimed], [claimed])).toEqual([])
})

describe('activeBuddiesForList', () => {
  const grace = buddy('grace', { name: 'Zoë García', nickname: 'Gráce' })
  const waiting = buddy('Grace', { status: 'awaitingConfirm' })
  const maria = buddy('María')
  const buddies = [maria, waiting, grace]

  it('sorts by displayed name without reordering the store or including requests', () => {
    expect(activeBuddiesForList(buddies, '  ')).toEqual([grace, maria])
    expect(buddies).toEqual([maria, waiting, grace])
  })

  it('searches nicknames and original names independent of accents and case', () => {
    expect(activeBuddiesForList(buddies, ' graCE ')).toEqual([grace])
    expect(activeBuddiesForList(buddies, 'ZOE  garc')).toEqual([grace])
    expect(activeBuddiesForList(buddies, 'ri\u0301a')).toEqual([maria])
    expect(activeBuddiesForList(buddies, 'unknown')).toEqual([])
  })

  it('uses the app language for case folding and collation', () => {
    const language = appLanguage()
    try {
      setNumberConventions({ language: 'tr' })
      const isik = buddy('Işık')
      expect(activeBuddiesForList([isik], 'ışık')).toEqual([isik])
      setNumberConventions({ language: 'sv' })
      const asa = buddy('Åsa')
      expect(activeBuddiesForList([asa, grace])).toEqual([grace, asa])
    } finally {
      setNumberConventions({ language })
    }
  })
})

const now = new Date(2026, 9, 5, 13).getTime()
const today = '2026-10-05'
const tomorrow = '2026-10-06'
const card = (...days: ReceivedCard['days']): ReceivedCard => ({
  name: '',
  updatedAt: now,
  receivedAt: now,
  days,
})
const invitation = (fields: Partial<IncomingShare> = {}): IncomingShare => ({
  from: 'maria',
  shareId: 'invite',
  type: 'plan',
  status: 'going',
  details: { d: tomorrow, s: 540, title: 'Private', note: 'Private' },
  receivedAt: now,
  expiresAt: now + 86_400_000,
  rev: 1,
  ...fields,
})

const summaries = (
  fields: Partial<Parameters<typeof buildBuddyPlanSummaries>[0]>
) =>
  buildBuddyPlanSummaries({
    buddies: [buddy('maria')],
    cards: {},
    incomingShares: {},
    dayPlans: [],
    repliesFor: () => undefined,
    now,
    ...fields,
  })

describe('buildBuddyPlanSummaries', () => {
  it('prefers the soonest confirmed plan over earlier shared availability', () => {
    const result = summaries({
      cards: { maria: card({ d: today, p: [{ m: 60 }] }) },
      incomingShares: {
        'maria|late': invitation({
          shareId: 'late',
          details: { d: tomorrow, s: 600 },
        }),
        'maria|invite': invitation(),
      },
    })
    expect(result.get('maria')).toBe(
      `Together tomorrow at ${formatStartTime(540)}`
    )
  })

  it('looks up replies once per upcoming plan and includes only current going invitees', () => {
    const repliesFor = vi.fn(() => ({
      maria: { status: 'going' as const, rev: 1, at: now },
      grace: { status: 'going' as const, rev: 1, at: now },
      anna: { status: 'declined' as const, rev: 1, at: now },
      removed: { status: 'going' as const, rev: 1, at: now },
    }))
    const plan = {
      id: 'joint',
      date: normalizeDateForStorage(today),
      minutes: 60,
      startTimeInMinutes: 900,
      buddies: ['maria', 'grace', 'anna', 'tom'],
    }
    const result = summaries({
      buddies: ['maria', 'grace', 'anna', 'tom', 'removed'].map((id) =>
        buddy(id)
      ),
      incomingShares: { 'maria|invite': invitation() },
      dayPlans: [plan, { ...plan, id: 'past', startTimeInMinutes: 600 }],
      repliesFor,
    })
    expect(repliesFor).toHaveBeenCalledExactlyOnceWith('joint')
    const together = `Together today at ${formatStartTime(900)}`
    expect(result).toEqual(
      new Map([
        ['maria', together],
        ['grace', together],
      ])
    )
  })

  it('does not claim a buddy is coming after an invitation update failed', () => {
    const result = summaries({
      dayPlans: [
        {
          id: 'joint',
          date: normalizeDateForStorage(tomorrow),
          minutes: 60,
          buddies: ['maria'],
        },
      ],
      repliesFor: () => ({ maria: { status: 'going', rev: 1, at: now } }),
      unsentShares: {
        'plan:joint': { maria: { reason: 'gone', name: 'Maria', at: now } },
      },
    })
    expect(result.has('maria')).toBe(false)
  })

  it('recognizes a linked acceptance on another device without inventing a time', () => {
    const result = summaries({
      incomingShares: {
        'maria|invite': invitation({
          status: 'pending',
          details: { d: today },
        }),
      },
      dayPlans: [
        {
          id: 'linked',
          date: normalizeDateForStorage(today),
          minutes: 60,
          buddyShare: { from: 'maria', shareId: 'invite' },
          anytime: true,
          startTimeInMinutes: 540,
        },
      ],
    })
    expect(result.get('maria')).toBe('Together today')
  })

  it('skips expired, started, unconfirmed and non-plan invitations', () => {
    const result = summaries({
      incomingShares: {
        expired: invitation({ expiresAt: now }),
        started: invitation({ details: { d: today, s: 780, m: 60 } }),
        pending: invitation({ status: 'pending' }),
        declined: invitation({ status: 'declined' }),
        cancelled: invitation({ status: 'cancelled' }),
        followUp: invitation({ type: 'followUp' }),
      },
    })
    expect(result.size).toBe(0)
  })

  it('shows only shared precision and skips past slots and inactive buddies', () => {
    const result = summaries({
      buddies: [
        buddy('maria'),
        buddy('anna'),
        buddy('tom'),
        buddy('empty'),
        buddy('waiting', { status: 'awaitingConfirm' }),
      ],
      cards: {
        maria: card(
          { d: tomorrow, p: [{ m: 60, s: 540 }] },
          {
            d: today,
            p: [
              { m: 60, s: 900 },
              { m: 30, s: 840 },
              { m: 60, s: 600 },
            ],
          }
        ),
        anna: card({
          d: today,
          p: [
            { m: 60, t: 'e' },
            { m: 30, t: 'm' },
            { m: 60, t: 'a' },
          ],
        }),
        tom: card({ d: tomorrow, p: [{ m: 120 }] }),
        empty: card({ d: '2026-10-04', p: [{ m: 60 }] }, { d: today, p: [] }),
        waiting: card({ d: today, p: [{ m: 60 }] }),
      },
      incomingShares: { waiting: invitation({ from: 'waiting' }) },
    })
    expect(result).toEqual(
      new Map([
        ['maria', `Next plan · today at ${formatStartTime(840)}`],
        ['anna', 'Next plan · today · Afternoon'],
        ['tom', 'Next plan · tomorrow'],
      ])
    )
  })
})

describe('outstanding replies', () => {
  it('groups waiting buddies by outing and excludes failed sends, answers, withdrawn asks and hidden visits', () => {
    const people = ['a', 'b', 'c', 'd', 'e'].map((id) => buddy(id))
    const request = {
      to: 'a',
      id: 'r',
      d: '2026-09-26',
      m: 60,
      expiresAt: 10,
      askedAt: 1,
      rev: 1,
      sentRev: 1,
      attempted: true,
      pushed: true,
    }
    const item = {
      direction: 'outgoing' as const,
      key: 'plan:week',
      type: 'plan' as const,
      recurringPlanId: 'weekly',
      details: { d: '2026-09-25', s: 600, m: 90 },
      attendees: [
        { inboxId: 'a', status: 'going' as const },
        { inboxId: 'b', status: 'declined' as const },
        { inboxId: 'c', status: 'unsent' as const },
        { inboxId: 'd', status: 'invited' as const },
        { inboxId: 'e', status: 'invited' as const },
      ],
    }
    const rows = waitingForReplies({
      buddies: people,
      now: 5,
      hideVisits: true,
      askedToJoin: {
        r: request,
        expired: { ...request, expiresAt: 5 },
        cancelled: { ...request, withdrawn: true },
      },
      together: [
        item,
        { ...item, key: 'followUp:v', type: 'followUp', visitId: 'v' },
      ],
    })
    const recurring = [rows[0], { ...rows[0], d: '2026-10-02' }, rows[1]]
    expect(groupWaitingDates(recurring).map((group) => group.count)).toEqual([
      2, 1,
    ])
    expect(
      groupWaitingDates(recurring, 'weekly').map((group) => group.row.d)
    ).toEqual(['2026-09-25', '2026-09-25', '2026-10-02', '2026-09-26'])
    expect(rows.map((r) => [r.kind, r.people.map((b) => b.inboxId)])).toEqual([
      ['invitation', ['d', 'e']],
      ['ask', ['a']],
    ])
  })
})
