import { describe, expect, it, vi } from 'vitest'
import i18n from '@/lib/locales'
import { pickGreeting, type GreetingContext } from './greeting'

vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))

const context: GreetingContext = {
  now: new Date(2026, 9, 7, 9),
  name: '',
  streak: null,
  goalReached: false,
  loggedToday: false,
  plannedToday: false,
}

const greetings = (overrides: Partial<GreetingContext>) =>
  Array.from({ length: 14 }, (_, i) =>
    pickGreeting({ ...context, now: new Date(2026, 9, 7 + i, 9), ...overrides })
  )

describe('Home greeting', () => {
  it('keeps a welcome stable through minute ticks', () => {
    expect(pickGreeting(context)).toEqual(
      pickGreeting({ ...context, now: new Date(2026, 9, 7, 11, 59) })
    )
  })

  it('welcomes the new service year on September 1', () => {
    expect(
      pickGreeting({ ...context, now: new Date(2026, 8, 1, 17) }).key
    ).toBe('greetingServiceYear')
  })

  it('uses the profile name when available and skips unnamed interpolations', () => {
    expect(greetings({ name: 'Ana María' })).toContainEqual({
      key: 'greetingMorningName',
      params: { name: 'Ana María' },
    })
    expect(greetings({}).every((g) => g.params === undefined)).toBe(true)
  })

  it.each([
    ['plans', 'greetingPlanStreak'],
    ['months', 'greetingMonthStreak'],
  ] as const)('rotates %s streaks with other welcomes', (kind, key) => {
    const notes = greetings({ streak: { kind, count: 12 } })
    expect(notes).toContainEqual({ key, params: { count: 12 } })
    expect(i18n.t(key, { count: 12 })).toContain('12')
    expect(notes.some((g) => !g.params)).toBe(true)
    expect(greetings({ streak: { kind, count: 2 } })).toEqual(greetings({}))
  })

  it('lets every afternoon welcome come through even with a long streak', () => {
    const notes = Array.from(
      { length: 28 },
      (_, day) =>
        pickGreeting({
          ...context,
          name: 'Ana',
          now: new Date(2026, 9, day + 1, 13),
          streak: { kind: 'plans', count: 14 },
        }).key
    )
    expect(notes).toEqual(
      expect.arrayContaining([
        'greetingGoodAfternoon',
        'greetingHeyThere',
        'greetingDayGoingWell',
      ])
    )
  })

  it('moves from plans to logged activity to celebrating the goal', () => {
    const planned = { ...context, plannedToday: true }
    expect(pickGreeting(planned).key).toMatch(/^greetingPlan/)
    const logged = { ...planned, loggedToday: true }
    expect(pickGreeting(logged)).toEqual(
      pickGreeting({ ...logged, plannedToday: false })
    )
    expect(pickGreeting(logged)).not.toEqual(pickGreeting(planned))
    expect(pickGreeting({ ...logged, goalReached: true })).toEqual(
      pickGreeting({ ...context, goalReached: true })
    )
  })

  it('does not ask about getting ready for service at night', () => {
    const evening = { ...context, now: new Date(2026, 9, 7, 20) }
    expect(pickGreeting({ ...evening, plannedToday: true })).toEqual(
      pickGreeting(evening)
    )
  })
})
