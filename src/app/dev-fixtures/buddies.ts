import moment from 'moment'
import { BUDDY_CARD_HORIZON_DAYS } from '@/features/buddies/lib/card'
import { linkedPlanId } from '@/features/buddies/lib/linkedPlans'
import { planShareKey } from '@/features/buddies/lib/shares'
import type {
  BuddyCardDay,
  BuddyPet,
  BuddyTenure,
} from '@/features/buddies/lib/schemas'
import {
  type Buddy,
  type BuddyNotification,
  type IncomingJoinRequest,
  type IncomingShare,
  incomingJoinRequestKey,
  incomingShareKey,
  type OutgoingShare,
  type ReceivedBadgeReaction,
  type ReceivedCard,
  type ReceivedReply,
} from '@/features/buddies/lib/state'
import type { SharedBadge } from '@/types/badges'
import type { DayPlan } from '@/types/timeEntry'

export const BUDDY_FIXTURE_ID_PREFIX = 'dev-buddy-'

const id = (suffix: string) => `${BUDDY_FIXTURE_ID_PREFIX}${suffix}`

export const BUDDY_FIXTURE_IDS = {
  hannah: id('hannah'),
  caleb: id('caleb'),
  naomi: id('naomi'),
  mateo: id('mateo'),
  grace: id('grace'),
} as const

export const BUDDY_FIXTURE_PLAN_IDS = {
  today: id('plan-today'),
  group: id('plan-group'),
  joinable: id('plan-joinable'),
} as const

const PLACEHOLDER_DH_PUB = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const PLACEHOLDER_INVITE_SECRET = 'AAAAAAAAAAAAAAAAAAAAAA'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

type CardPlan = BuddyCardDay['p'][number]

function buildWeeklyCardDays(
  today: moment.Moment,
  schedule: Partial<Record<number, CardPlan[]>>,
  overrides: Record<string, CardPlan[]> = {}
): BuddyCardDay[] {
  const days: BuddyCardDay[] = []
  for (let offset = 0; offset < BUDDY_CARD_HORIZON_DAYS; offset++) {
    const day = today.clone().add(offset, 'days')
    const key = day.format('YYYY-MM-DD')
    const plans = overrides[key] ?? schedule[day.day()] ?? []
    if (plans.length > 0) days.push({ d: key, p: plans })
  }
  return days
}

export type BuddiesFixtureInput = {
  now: moment.Moment | Date
  shareIdForKey?: (key: string) => string
}

export type BuddiesFixture = {
  buddies: Buddy[]
  cards: Record<string, ReceivedCard>
  incomingShares: Record<string, IncomingShare>
  outgoingShares: Record<string, OutgoingShare>
  shareReplies: Record<string, Record<string, ReceivedReply>>
  joinRequests: Record<string, IncomingJoinRequest>
  badgeReactions: Record<string, Record<string, ReceivedBadgeReaction>>
  notifications: BuddyNotification[]
  dayPlans: DayPlan[]
}

export function buildBuddiesFixture({
  now: nowInput,
  shareIdForKey,
}: BuddiesFixtureInput): BuddiesFixture {
  const nowMoment = moment(nowInput)
  const nowMs = nowMoment.valueOf()
  const today = nowMoment.clone().startOf('day')
  const dayKey = (offset: number) =>
    today.clone().add(offset, 'days').format('YYYY-MM-DD')
  const monthKey = (monthsAgo: number) =>
    today.clone().subtract(monthsAgo, 'months').format('YYYY-MM')
  const streakUntil = (daysAhead: number) =>
    today.clone().add(daysAhead, 'days').format('YYYY-MM-DD')

  const hannahPet: BuddyPet = {
    species: 'dog',
    coat: 'gold',
    name: 'Sunny',
    hat: 'sunhat',
    room: {
      time: 'live',
      season: 'live',
      wallColor: 'sage',
      wallPattern: 'leaves',
      floor: 'wood',
      bed: 'cushion',
      shelf: 'books',
      lamp: 'lantern',
      study: 'desk',
    },
  }

  const calebPet: BuddyPet = {
    species: 'cat',
    coat: 'orange',
    name: 'Miso',
    hat: 'beret',
    room: {
      time: 'live',
      season: 'live',
      wallColor: 'sky',
      wallPattern: 'clouds',
      floor: 'stone',
      bed: 'basket',
      shelf: 'tea',
      lamp: 'candle',
      study: 'bookstand',
    },
  }

  const naomiPet: BuddyPet = {
    species: 'lamb',
    coat: 'default',
    name: 'Clover',
    hat: 'flowers',
    room: {
      time: 'live',
      season: 'live',
      wallColor: 'cream',
      wallPattern: 'trellis',
      floor: 'grass',
      bed: 'flowerbed',
      shelf: 'pottery',
      lamp: 'clay',
      study: 'armchair',
    },
  }

  const gracePet: BuddyPet = {
    species: 'lion',
    coat: 'default',
    name: 'Aslan',
    hat: 'cap',
    room: {
      time: 'live',
      season: 'live',
      wallColor: 'sand',
      wallPattern: 'stripes',
      floor: 'tile',
      bed: 'rug',
      shelf: 'scrolls',
      lamp: 'stand',
      study: 'bookcase',
    },
  }

  const makeBuddy = (spec: {
    inboxId: string
    name: string
    nickname?: string
    emoji: string
    tenure?: BuddyTenure
    streakDays?: number
    pairedMonthsAgo: number
    colorIndex: number
    showOnCalendar: boolean
    badges: SharedBadge[]
    pet?: BuddyPet
  }): Buddy => ({
    inboxId: spec.inboxId,
    name: spec.name,
    ...(spec.nickname ? { nickname: spec.nickname } : {}),
    avatar: { t: 'emoji', v: spec.emoji },
    ...(spec.tenure ? { tenure: spec.tenure } : {}),
    ...(spec.streakDays
      ? { streak: { n: spec.streakDays, until: streakUntil(6) } }
      : {}),
    dhPub: PLACEHOLDER_DH_PUB,
    inviteSecret: PLACEHOLDER_INVITE_SECRET,
    status: 'active',
    pairedAt: today.clone().subtract(spec.pairedMonthsAgo, 'months').valueOf(),
    colorIndex: spec.colorIndex,
    overrides: { showOnCalendar: spec.showOnCalendar },
    badges: spec.badges,
    ...(spec.pet ? { pet: spec.pet } : {}),
    local: true,
  })

  const buddies: Buddy[] = [
    makeBuddy({
      inboxId: BUDDY_FIXTURE_IDS.hannah,
      name: 'Hannah Morales',
      emoji: '🌻',
      tenure: { kind: 'pioneer', since: monthKey(38) },
      streakDays: 18,
      pairedMonthsAgo: 14,
      colorIndex: 0,
      showOnCalendar: true,
      badges: [
        { c: 'monthsShared', l: 3 },
        { c: 'yearRound', l: 2 },
        { c: 'returnVisits', l: 2 },
        { c: 'together', l: 2 },
        { c: 'firstBibleStudy' },
        { c: 'firstBuddy' },
      ],
      pet: hannahPet,
    }),
    makeBuddy({
      inboxId: BUDDY_FIXTURE_IDS.caleb,
      name: 'Caleb Osei',
      nickname: 'Caleb',
      emoji: '🧭',
      tenure: { kind: 'regularAuxiliary', since: monthKey(11) },
      streakDays: 7,
      pairedMonthsAgo: 9,
      colorIndex: 1,
      showOnCalendar: true,
      badges: [
        { c: 'monthsShared', l: 2 },
        { c: 'prepared', l: 2 },
        { c: 'conversations', l: 2 },
        { c: 'firstBuddy' },
      ],
      pet: calebPet,
    }),
    makeBuddy({
      inboxId: BUDDY_FIXTURE_IDS.naomi,
      name: 'Naomi Tanaka',
      emoji: '🌿',
      tenure: { kind: 'specialPioneer', since: monthKey(64) },
      streakDays: 42,
      pairedMonthsAgo: 20,
      colorIndex: 2,
      showOnCalendar: true,
      badges: [
        { c: 'monthsShared', l: 4 },
        { c: 'yearRound', l: 3 },
        { c: 'keepingInTouch', l: 3 },
        { c: 'reportSent', l: 3 },
        { c: 'firstBibleStudy' },
        { c: 'firstBuddy' },
      ],
      pet: naomiPet,
    }),
    makeBuddy({
      inboxId: BUDDY_FIXTURE_IDS.mateo,
      name: 'Mateo Silva',
      emoji: '⛵',
      streakDays: 3,
      pairedMonthsAgo: 5,
      colorIndex: 3,
      showOnCalendar: true,
      badges: [
        { c: 'monthsShared', l: 1 },
        { c: 'conversations', l: 1 },
        { c: 'firstBuddy' },
      ],
    }),
    makeBuddy({
      inboxId: BUDDY_FIXTURE_IDS.grace,
      name: 'Grace Mensah',
      emoji: '✨',
      tenure: { kind: 'circuitOverseer', since: monthKey(48) },
      pairedMonthsAgo: 18,
      colorIndex: 4,
      showOnCalendar: false,
      badges: [
        { c: 'monthsShared', l: 3 },
        { c: 'yearRound', l: 2 },
        { c: 'together', l: 1 },
        { c: 'firstBuddy' },
      ],
      pet: gracePet,
    }),
  ]

  const todayStr = dayKey(0)
  const tomorrowStr = dayKey(1)
  const plus2Str = dayKey(2)
  const plus3Str = dayKey(3)
  const plus4Str = dayKey(4)
  const plus5Str = dayKey(5)

  const cards: Record<string, ReceivedCard> = {
    [BUDDY_FIXTURE_IDS.hannah]: {
      name: 'Hannah Morales',
      updatedAt: nowMs - 25 * 60 * 1000,
      receivedAt: nowMs - 25 * 60 * 1000,
      days: buildWeeklyCardDays(
        today,
        {
          2: [{ s: 9 * 60 + 30, m: 120 }],
          4: [{ s: 9 * 60, m: 120 }],
          6: [{ s: 9 * 60, m: 180 }],
          0: [{ s: 14 * 60, m: 90 }],
        },
        {
          [todayStr]: [{ s: 9 * 60 + 30, m: 120 }],
          [tomorrowStr]: [
            { s: 9 * 60, m: 120 },
            { s: 13 * 60 + 30, m: 90 },
          ],
          [plus3Str]: [{ s: 9 * 60 + 30, m: 120 }],
        }
      ),
    },
    [BUDDY_FIXTURE_IDS.caleb]: {
      name: 'Caleb Osei',
      updatedAt: nowMs - 2 * HOUR_MS,
      receivedAt: nowMs - 2 * HOUR_MS,
      days: buildWeeklyCardDays(
        today,
        {
          1: [{ s: 10 * 60, m: 120 }],
          3: [{ s: 10 * 60, m: 120 }],
          5: [{ s: 14 * 60, m: 120 }],
          6: [{ s: 9 * 60 + 30, m: 150 }],
          0: [{ s: 13 * 60, m: 90 }],
        },
        {
          [todayStr]: [{ s: 14 * 60, m: 120 }],
        }
      ),
    },
    [BUDDY_FIXTURE_IDS.naomi]: {
      name: 'Naomi Tanaka',
      updatedAt: nowMs - 4 * HOUR_MS,
      receivedAt: nowMs - 4 * HOUR_MS,
      days: buildWeeklyCardDays(
        today,
        {
          1: [{ t: 'm', m: 120 }],
          3: [{ t: 'a', m: 120 }],
          4: [{ t: 'e', m: 90 }],
          5: [{ t: 'm', m: 150 }],
          6: [{ t: 'm', m: 180 }],
        },
        {
          [todayStr]: [{ t: 'm', m: 120 }],
        }
      ),
    },
    [BUDDY_FIXTURE_IDS.mateo]: {
      name: 'Mateo Silva',
      updatedAt: nowMs - 6 * HOUR_MS,
      receivedAt: nowMs - 6 * HOUR_MS,
      days: buildWeeklyCardDays(today, {
        2: [{ m: 120 }],
        4: [{ m: 90 }],
        6: [{ m: 120 }],
        0: [{ m: 90 }],
      }),
    },
    [BUDDY_FIXTURE_IDS.grace]: {
      name: 'Grace Mensah',
      updatedAt: nowMs - 3 * HOUR_MS,
      receivedAt: nowMs - 3 * HOUR_MS,
      days: buildWeeklyCardDays(today, {
        1: [{ s: 9 * 60, m: 120 }],
        3: [{ s: 9 * 60, m: 150 }],
        5: [{ s: 9 * 60 + 30, m: 120 }],
        6: [{ s: 9 * 60, m: 150 }],
      }),
    },
  }

  const pendingPlanShareId = id('share-plan-pending')
  const goingPlanShareId = id('share-plan-going')
  const pendingFollowUpShareId = id('share-followup-pending')
  const goingFollowUpShareId = id('share-followup-going')

  const pendingPlanKey = incomingShareKey(
    BUDDY_FIXTURE_IDS.hannah,
    pendingPlanShareId
  )
  const goingPlanKey = incomingShareKey(
    BUDDY_FIXTURE_IDS.hannah,
    goingPlanShareId
  )
  const pendingFollowUpKey = incomingShareKey(
    BUDDY_FIXTURE_IDS.caleb,
    pendingFollowUpShareId
  )
  const goingFollowUpKey = incomingShareKey(
    BUDDY_FIXTURE_IDS.naomi,
    goingFollowUpShareId
  )

  const pendingPlanReceivedAt = nowMs - 40 * 60 * 1000
  const incomingShares: Record<string, IncomingShare> = {
    [pendingPlanKey]: {
      from: BUDDY_FIXTURE_IDS.hannah,
      shareId: pendingPlanShareId,
      type: 'plan',
      rev: 1,
      details: {
        d: plus3Str,
        s: 9 * 60 + 30,
        m: 120,
        title: 'Neighborhood door-to-door',
        location: {
          name: 'Cedar Park',
          address: '420 Cedar Ave, San Francisco, CA',
          latitude: 37.7795,
          longitude: -122.4194,
        },
        note: 'Meeting by the south entrance bench.',
      },
      suggestFor: pendingPlanReceivedAt,
      expiresAt: today.clone().add(5, 'days').valueOf(),
      receivedAt: pendingPlanReceivedAt,
      status: 'pending',
      people: [
        {
          t: id('guest-caleb'),
          n: 'Caleb Osei',
          a: { t: 'emoji', v: '🧭' },
        },
      ],
    },
    [goingPlanKey]: {
      from: BUDDY_FIXTURE_IDS.hannah,
      shareId: goingPlanShareId,
      type: 'plan',
      rev: 1,
      details: {
        d: tomorrowStr,
        s: 9 * 60,
        m: 120,
        title: 'Morning ministry with Hannah',
        location: {
          name: 'Maple Ave',
          address: '150 Maple Ave, San Francisco, CA',
          latitude: 37.7852,
          longitude: -122.4561,
        },
      },
      expiresAt: today.clone().add(3, 'days').valueOf(),
      receivedAt: nowMs - DAY_MS,
      status: 'going',
    },
    [pendingFollowUpKey]: {
      from: BUDDY_FIXTURE_IDS.caleb,
      shareId: pendingFollowUpShareId,
      type: 'followUp',
      rev: 1,
      details: {
        d: plus4Str,
        s: 11 * 60,
        firstName: 'David',
        topic: 'Continue lesson 5 on hope',
        location: {
          name: 'Mission St',
          address: '812 Mission St, San Francisco, CA',
          latitude: 37.7824,
          longitude: -122.4046,
        },
      },
      expiresAt: today.clone().add(6, 'days').valueOf(),
      receivedAt: nowMs - 2 * HOUR_MS,
      status: 'pending',
    },
    [goingFollowUpKey]: {
      from: BUDDY_FIXTURE_IDS.naomi,
      shareId: goingFollowUpShareId,
      type: 'followUp',
      rev: 1,
      details: {
        d: plus2Str,
        s: 14 * 60,
        firstName: 'Sofia',
        topic: 'Read Isaiah 65 together',
      },
      expiresAt: today.clone().add(4, 'days').valueOf(),
      receivedAt: nowMs - 8 * HOUR_MS,
      status: 'going',
    },
  }

  const linkedGoingPlan: DayPlan = {
    id: linkedPlanId({
      from: BUDDY_FIXTURE_IDS.hannah,
      shareId: goingPlanShareId,
    }),
    date: today.clone().add(1, 'days').hour(12).toDate(),
    startTimeInMinutes: 9 * 60,
    minutes: 120,
    title: 'Morning ministry with Hannah',
    location: {
      name: 'Maple Ave',
      address: '150 Maple Ave, San Francisco, CA',
      latitude: 37.7852,
      longitude: -122.4561,
    },
    buddyShare: {
      from: BUDDY_FIXTURE_IDS.hannah,
      shareId: goingPlanShareId,
      rev: 1,
    },
  }

  const todayPlan: DayPlan = {
    id: BUDDY_FIXTURE_PLAN_IDS.today,
    date: today.clone().hour(12).toDate(),
    startTimeInMinutes: 10 * 60,
    minutes: 120,
    title: 'Cart witnessing',
    buddies: [BUDDY_FIXTURE_IDS.hannah],
  }

  const groupPlan: DayPlan = {
    id: BUDDY_FIXTURE_PLAN_IDS.group,
    date: today.clone().add(2, 'days').hour(12).toDate(),
    startTimeInMinutes: 9 * 60 + 30,
    minutes: 120,
    title: 'Plaza cart witnessing',
    buddies: [BUDDY_FIXTURE_IDS.hannah, BUDDY_FIXTURE_IDS.caleb],
  }

  const joinablePlan: DayPlan = {
    id: BUDDY_FIXTURE_PLAN_IDS.joinable,
    date: today.clone().add(5, 'days').hour(12).toDate(),
    startTimeInMinutes: 10 * 60,
    minutes: 120,
    title: 'Morning group',
  }

  const resolveShareId = (planId: string, fallback: string) => {
    const key = planShareKey(planId)
    return shareIdForKey?.(key) || fallback
  }

  const todayPlanKey = planShareKey(todayPlan.id)
  const todayPlanShareId = resolveShareId(
    todayPlan.id,
    id('outgoing-share-today')
  )
  const groupPlanKey = planShareKey(groupPlan.id)
  const groupPlanShareId = resolveShareId(
    groupPlan.id,
    id('outgoing-share-group')
  )

  const outgoingShares: Record<string, OutgoingShare> = {
    [todayPlanKey]: {
      shareId: todayPlanShareId,
      type: 'plan',
      endsAt: today.clone().add(1, 'days').valueOf(),
      expiresAt: today.clone().add(2, 'days').valueOf(),
      sent: { [BUDDY_FIXTURE_IDS.hannah]: 'local' },
    },
    [groupPlanKey]: {
      shareId: groupPlanShareId,
      type: 'plan',
      endsAt: today.clone().add(3, 'days').valueOf(),
      expiresAt: today.clone().add(4, 'days').valueOf(),
      sent: {
        [BUDDY_FIXTURE_IDS.hannah]: 'local',
        [BUDDY_FIXTURE_IDS.caleb]: 'local',
      },
    },
  }

  const shareReplies: Record<string, Record<string, ReceivedReply>> = {
    [todayPlanShareId]: {
      [BUDDY_FIXTURE_IDS.hannah]: {
        status: 'going',
        rev: 1,
        at: nowMs - 5 * HOUR_MS,
        listed: true,
      },
    },
    [groupPlanShareId]: {
      [BUDDY_FIXTURE_IDS.hannah]: {
        status: 'going',
        rev: 1,
        at: nowMs - 3 * HOUR_MS,
        listed: true,
      },
    },
  }

  const joinRequestId = id('join-req-caleb')
  const joinRequestKey = incomingJoinRequestKey(
    BUDDY_FIXTURE_IDS.caleb,
    joinRequestId
  )
  const joinRequests: Record<string, IncomingJoinRequest> = {
    [joinRequestKey]: {
      from: BUDDY_FIXTURE_IDS.caleb,
      id: joinRequestId,
      rev: 1,
      d: plus5Str,
      s: 10 * 60,
      m: 120,
      expiresAt: today.clone().add(5, 'days').hour(10).valueOf(),
      receivedAt: nowMs - 90 * 60 * 1000,
    },
  }

  const badgeReactions: Record<
    string,
    Record<string, ReceivedBadgeReaction>
  > = {
    'monthsShared.1': {
      [BUDDY_FIXTURE_IDS.naomi]: {
        e: 'party',
        at: nowMs - 4 * HOUR_MS,
        rev: 1,
      },
    },
  }

  const notifications: BuddyNotification[] = [
    {
      id: id('notif-plan-invite'),
      kind: 'shareInvite',
      at: pendingPlanReceivedAt,
      read: false,
      from: BUDDY_FIXTURE_IDS.hannah,
      name: 'Hannah Morales',
      shareKey: pendingPlanKey,
      shareType: 'plan',
    },
    {
      id: id('notif-join-request'),
      kind: 'joinRequest',
      at: nowMs - 90 * 60 * 1000,
      read: false,
      from: BUDDY_FIXTURE_IDS.caleb,
      name: 'Caleb Osei',
      shareKey: joinRequestKey,
    },
    {
      id: id('notif-followup-invite'),
      kind: 'shareInvite',
      at: nowMs - 2 * HOUR_MS,
      read: false,
      from: BUDDY_FIXTURE_IDS.caleb,
      name: 'Caleb Osei',
      shareKey: pendingFollowUpKey,
      shareType: 'followUp',
    },
    {
      id: id('notif-share-reply'),
      kind: 'shareReply',
      at: nowMs - 3 * HOUR_MS,
      read: false,
      from: BUDDY_FIXTURE_IDS.hannah,
      name: 'Hannah Morales',
      shareKey: groupPlanShareId,
      shareType: 'plan',
      reply: 'going',
    },
    {
      id: id('notif-badge-reaction'),
      kind: 'badgeReaction',
      at: nowMs - 4 * HOUR_MS,
      read: false,
      from: BUDDY_FIXTURE_IDS.naomi,
      name: 'Naomi Tanaka',
      badges: [{ c: 'monthsShared', l: 1 }],
      reaction: 'party',
    },
    {
      id: id('notif-badge'),
      kind: 'badge',
      at: nowMs - 5 * HOUR_MS,
      read: false,
      from: BUDDY_FIXTURE_IDS.naomi,
      name: 'Naomi Tanaka',
      badges: [{ c: 'yearRound', l: 3 }],
    },
  ]

  return {
    buddies,
    cards,
    incomingShares,
    outgoingShares,
    shareReplies,
    joinRequests,
    badgeReactions,
    notifications,
    dayPlans: [linkedGoingPlan, todayPlan, groupPlan, joinablePlan],
  }
}
