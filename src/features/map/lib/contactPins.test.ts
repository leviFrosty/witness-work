import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: enUS } = await import('@/locales/en-US.json')
  const i18n = new I18n({ 'en-us': enUS })
  i18n.locale = 'en-us'
  return { default: i18n }
})
import moment from 'moment'
import type { ConversationIndex } from '@/lib/conversationIndex'
import type { CustomFieldDefinition } from '@/types/customField'
import {
  contactCardLine,
  contactPinFacts,
  contactUrgency,
  followUpState,
  resolveCardDetail,
} from '@/features/map/lib/contactPins'

const NOW = moment('2026-10-21T10:00:00').valueOf()
const at = (iso: string) => moment(iso).valueOf()

const index = (parts: Partial<ConversationIndex> = {}): ConversationIndex => ({
  mostRecentConvMs: new Map(),
  mostRecentConvByContact: new Map(),
  mostRecentStudyMs: new Map(),
  studyContactIds: new Set(),
  studiedThisMonthIds: new Set(),
  nextFollowUpMs: new Map(),
  missedFollowUpMs: new Map(),
  followUpsChangeAtMs: null,
  nowMs: NOW,
  stalenessFor: () => 'never',
  stalenessRankFor: () => 0,
  ...parts,
})

describe('resolveCardDetail', () => {
  const defs: CustomFieldDefinition[] = [
    { id: 'lang', label: 'Language', order: 0, createdAt: 0, updatedAt: 0 },
    {
      id: 'old',
      label: 'Old',
      order: 1,
      archived: true,
      createdAt: 0,
      updatedAt: 0,
    },
  ]
  it('keeps known details and live fields, else the default', () => {
    expect(resolveCardDetail('lastVisit', defs)).toBe('lastVisit')
    expect(resolveCardDetail('field:lang', defs)).toBe('field:lang')
    expect(resolveCardDetail('field:old', defs)).toBe('nextVisit')
    expect(resolveCardDetail('field:gone', defs)).toBe('nextVisit')
    expect(resolveCardDetail('fromTheFuture', defs)).toBe('nextVisit')
    expect(resolveCardDetail(undefined, defs)).toBe('nextVisit')
  })
})

describe('urgency, badges and due', () => {
  const visits = index({
    missedFollowUpMs: new Map([['overdue', at('2026-10-18T10:00')]]),
    nextFollowUpMs: new Map([
      ['today', at('2026-10-21T15:00')],
      ['soon', at('2026-10-25T15:00')],
      ['later', at('2026-11-20T15:00')],
    ]),
    mostRecentConvMs: new Map([
      ['stale', at('2026-06-01T10:00')],
      ['recent', at('2026-10-20T10:00')],
    ]),
  })
  const contacts = [
    { id: 'recent' },
    { id: 'never' },
    { id: 'favorite', isFavorite: true },
    { id: 'later' },
    { id: 'soon' },
    { id: 'stale' },
    { id: 'today' },
    { id: 'overdue' },
  ]

  it('ranks overdue, then due this week, then favorites, then stalest', () => {
    const order = [...contacts]
      .sort(
        (a, b) =>
          contactUrgency(a, visits, NOW) - contactUrgency(b, visits, NOW)
      )
      .map((c) => c.id)
    expect(order).toEqual([
      'overdue',
      'today',
      'soon',
      'favorite',
      'stale',
      'never',
      'later',
      'recent',
    ])
  })

  it('badges overdue, today and favorites', () => {
    expect(contactPinFacts({ id: 'overdue' }, visits, NOW).badge).toBe(
      'overdue'
    )
    expect(
      contactPinFacts({ id: 'today', isFavorite: true }, visits, NOW).badge
    ).toBe('today')
    expect(
      contactPinFacts({ id: 'x', isFavorite: true }, visits, NOW).badge
    ).toBe('favorite')
    expect(contactPinFacts({ id: 'soon' }, visits, NOW).badge).toBeUndefined()
  })

  it("keeps an earlier day's follow-up off today just after midnight", () => {
    const afterMidnight = at('2026-10-21T00:30')

    const lastNight = index({
      nextFollowUpMs: new Map([['late', at('2026-10-20T23:30')]]),
    })
    expect(followUpState('late', lastNight, afterMidnight)?.kind).toBe('soon')
    expect(
      contactCardLine({ id: 'late' }, lastNight, 'nextVisit', afterMidnight)
    ).toEqual({ text: 'Tue 11:30 PM', tone: 'due' })
    expect(
      contactPinFacts({ id: 'late' }, lastNight, afterMidnight).badge
    ).toBeUndefined()
  })

  it('works out the same facts in one pass', () => {
    const expectedBadges: Record<string, 'overdue' | 'today' | 'favorite'> = {
      overdue: 'overdue',
      today: 'today',
      favorite: 'favorite',
    }
    for (const contact of contacts) {
      expect(contactPinFacts(contact, visits, NOW)).toEqual({
        followUp: followUpState(contact.id, visits, NOW),
        urgency: contactUrgency(contact, visits, NOW),
        badge: expectedBadges[contact.id],
      })
    }
  })
})
