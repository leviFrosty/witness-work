import type { TranslationKey } from '@/lib/locales'
import { STREAK_MIN, type StreakKind } from '@/lib/serviceStreak'

export type GreetingContext = {
  now: Date
  name: string
  streak: { kind: StreakKind; count: number } | null
  loggedToday: boolean
  plannedToday: boolean
  goalReached: boolean
}

export type Greeting = {
  key: TranslationKey
  params?: { name: string } | { count: number }
}

type Period =
  | 'lateNight'
  | 'earlyMorning'
  | 'morning'
  | 'afternoon'
  | 'evening'
  | 'night'

const BY_PERIOD: Record<Period, TranslationKey[]> = {
  lateNight: ['greetingNightOwl', 'greetingStillUp', 'greetingMidnightOil'],
  earlyMorning: [
    'greetingUpEarly',
    'greetingRiseAndShine',
    'greetingEarlyBird',
  ],
  morning: [
    'greetingGoodMorning',
    'greetingFreshStart',
    'greetingMorningGoingWell',
  ],
  afternoon: [
    'greetingGoodAfternoon',
    'greetingHeyThere',
    'greetingDayGoingWell',
  ],
  evening: [
    'greetingGoodEvening',
    'greetingHadGoodDay',
    'greetingEveningWelcome',
  ],
  night: ['greetingWindingDown', 'greetingGoodEvening', 'greetingNightOwl'],
}

const GOAL_REACHED: TranslationKey[] = [
  'greetingGoalReached',
  'greetingGoalNicelyDone',
  'greetingGoalWayToGo',
]
const NAMED: Record<Period, TranslationKey> = {
  lateNight: 'greetingNightOwlName',
  earlyMorning: 'greetingEarlyBirdName',
  morning: 'greetingMorningName',
  afternoon: 'greetingAfternoonName',
  evening: 'greetingEveningName',
  night: 'greetingNightName',
}

const LOGGED: TranslationKey[] = [
  'greetingLoggedToday',
  'greetingLoggedThanks',
  'greetingBusyBee',
  'greetingStreakGoingStrong',
  'greetingStreakOnARoll',
  'greetingStreakLookAtYouGo',
]

const PLANNED: TranslationKey[] = [
  'greetingPlanToday',
  'greetingPlanReady',
  'greetingPlanHope',
]

const periodOf = (hour: number): Period => {
  if (hour < 5) return 'lateNight'
  if (hour < 7) return 'earlyMorning'
  if (hour < 12) return 'morning'
  if (hour < 17) return 'afternoon'
  if (hour < 21) return 'evening'
  return 'night'
}

const calendarKey = (now: Date, period: Period): TranslationKey | null => {
  const isDayStart = period === 'earlyMorning' || period === 'morning'
  if (isDayStart && now.getDate() === 1) return 'greetingNewMonth'
  switch (now.getDay()) {
    case 0:
      return isDayStart ? 'greetingHappySunday' : null
    case 1:
      return isDayStart ? 'greetingHappyMonday' : null
    case 5:
      return period === 'afternoon' || period === 'evening'
        ? 'greetingHappyFriday'
        : null
    case 6:
      return isDayStart ? 'greetingHappySaturday' : null
    default:
      return null
  }
}

export function pickGreeting({
  now,
  name,
  streak,
  goalReached,
  loggedToday,
  plannedToday,
}: GreetingContext): Greeting {
  const period = periodOf(now.getHours())
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 864e5
  const slot = day + Object.keys(BY_PERIOD).indexOf(period)
  const pick = (keys: TranslationKey[]) => ({ key: keys[slot % keys.length] })

  if (goalReached) {
    if (name && slot % 4 === 0)
      return { key: 'greetingGoalName', params: { name } }
    return pick(GOAL_REACHED)
  }
  if (now.getMonth() === 8 && now.getDate() === 1)
    return { key: 'greetingServiceYear' }

  if (loggedToday) return pick(LOGGED)
  if (
    plannedToday &&
    (period === 'earlyMorning' ||
      period === 'morning' ||
      period === 'afternoon')
  )
    return pick(PLANNED)

  if (streak && streak.count >= STREAK_MIN && slot % 4 === 1)
    return {
      key:
        streak.kind === 'plans' ? 'greetingPlanStreak' : 'greetingMonthStreak',
      params: { count: streak.count },
    }
  if (name && slot % 2 === 0) return { key: NAMED[period], params: { name } }

  const calendar = calendarKey(now, period)
  return calendar ? { key: calendar } : pick(BY_PERIOD[period])
}
