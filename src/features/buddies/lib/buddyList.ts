import { attendanceStatus } from '@/lib/buddyAttendance'
import { planShareKey } from '@/features/buddies/lib/shares'
import moment from 'moment'
import { compareText } from '@/lib/collation'
import { formatStartTime } from '@/lib/dates'
import { dayPhrase } from '@/lib/dayPhrases'
import i18n from '@/lib/locales'
import { localDayKey, storedDayKey } from '@/lib/normalizeDate'
import { appLanguage } from '@/lib/numbers'
import { foldArabicForSearch } from '@/lib/searchNormalize'
import type { DayPlan } from '@/types/timeEntry'
import { TIME_OF_DAY_START, timeOfDayFor } from '@/features/buddies/lib/card'
import { effectiveShareStatus } from '@/features/buddies/lib/linkedPlans'
import type { BuddyTimeOfDay } from '@/features/buddies/lib/schemas'
import {
  type Buddy,
  type BuddiesState,
  incomingShareKey,
  type ReceivedReply,
} from '@/features/buddies/lib/state'

const searchName = (value: string) =>
  foldArabicForSearch(value)
    .toLocaleLowerCase(appLanguage())
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()

export function activeBuddiesForList(buddies: readonly Buddy[], query = '') {
  const search = searchName(query)
  return buddies
    .filter(
      (buddy) =>
        buddy.status === 'active' &&
        (!search ||
          searchName(buddy.name).includes(search) ||
          (buddy.nickname && searchName(buddy.nickname).includes(search)))
    )
    .sort((left, right) =>
      compareText(left.nickname ?? left.name, right.nickname ?? right.name, {
        sensitivity: 'base',
        numeric: true,
      })
    )
}

export function unusedInvitesForList(
  invites: BuddiesState['outgoingInvites'],
  claims: readonly Pick<BuddiesState['incomingClaims'][number], 'inviteId'>[]
) {
  const claimed = new Set(claims.map((claim) => claim.inviteId))
  return invites.filter((invite) => !claimed.has(invite.inviteId))
}

type PlanTime = { d: string; s?: number; t?: BuddyTimeOfDay }

const periodLabel = {
  m: 'buddies_timeOfDayMorning',
  a: 'buddies_timeOfDayAfternoon',
  e: 'buddies_timeOfDayEvening',
} as const

const order = (plan: PlanTime) =>
  plan.s ?? (plan.t ? TIME_OF_DAY_START[plan.t] : 24 * 60)

function formatWhen(plan: PlanTime, now: number) {
  const day = dayPhrase(moment(plan.d, 'YYYY-MM-DD').toDate(), now)
  if (plan.s !== undefined)
    return i18n.t('dayPhrase_atTime', { day, time: formatStartTime(plan.s) })
  return plan.t ? `${day} · ${i18n.t(periodLabel[plan.t])}` : day
}

export function buildBuddyPlanSummaries({
  buddies,
  cards,
  incomingShares,
  dayPlans,
  repliesFor,
  unsentShares,
  now,
}: Pick<BuddiesState, 'cards' | 'incomingShares'> & {
  buddies: readonly Buddy[]
  dayPlans: readonly DayPlan[]
  unsentShares?: BuddiesState['unsentShares']
  repliesFor: (planId: string) => Record<string, ReceivedReply> | undefined
  now: number
}): Map<string, string> {
  const summaries = new Map<string, string>()
  const active = new Set(
    buddies
      .filter((buddy) => buddy.status === 'active')
      .map((buddy) => buddy.inboxId)
  )
  if (!active.size) return summaries

  const current = new Date(now)
  const today = localDayKey(current)
  const minute = current.getHours() * 60 + current.getMinutes()
  const period = TIME_OF_DAY_START[timeOfDayFor(minute)]
  const upcoming = (plan: PlanTime) => {
    if (plan.d !== today) return plan.d > today
    if (plan.s !== undefined) return plan.s > minute
    return !plan.t || TIME_OF_DAY_START[plan.t] >= period
  }
  const soonest = new Map<string, PlanTime>()
  const consider = (inboxId: string, plan: PlanTime) => {
    const previous = soonest.get(inboxId)
    if (
      !previous ||
      plan.d < previous.d ||
      (plan.d === previous.d && order(plan) < order(previous))
    )
      soonest.set(inboxId, plan)
  }

  const linked = new Map<string, DayPlan>()
  for (const plan of dayPlans) {
    if (plan.buddyShare) {
      const { from, shareId } = plan.buddyShare
      const key = incomingShareKey(from, shareId)
      if (incomingShares[key]?.status === 'pending') linked.set(key, plan)
      continue
    }
    if (!plan.buddies?.length) continue
    const time = {
      d: storedDayKey(plan.date),
      s: plan.anytime ? undefined : plan.startTimeInMinutes,
    }
    if (!upcoming(time)) continue
    const replies = repliesFor(plan.id)
    const unsent = unsentShares?.[planShareKey(plan.id)]
    for (const inboxId of plan.buddies) {
      if (
        active.has(inboxId) &&
        attendanceStatus(replies?.[inboxId], unsent?.[inboxId]) === 'going'
      )
        consider(inboxId, time)
    }
  }

  for (const [key, share] of Object.entries(incomingShares)) {
    if (
      share.type !== 'plan' ||
      !active.has(share.from) ||
      share.expiresAt <= now ||
      !upcoming(share.details)
    )
      continue
    const plan = linked.get(key)
    if (effectiveShareStatus(share, plan ? [plan] : []) === 'going')
      consider(share.from, { d: share.details.d, s: share.details.s })
  }

  for (const inboxId of active) {
    const together = soonest.get(inboxId)
    if (together) {
      summaries.set(
        inboxId,
        i18n.t('buddies_listTogether', { when: formatWhen(together, now) })
      )
      continue
    }
    for (const day of cards[inboxId]?.days ?? []) {
      const earliest = soonest.get(inboxId)
      if (day.d < today || (earliest && day.d > earliest.d)) continue
      for (const plan of day.p) {
        const time = { d: day.d, s: plan.s, t: plan.t }
        if (upcoming(time)) consider(inboxId, time)
      }
    }
    const next = soonest.get(inboxId)
    if (next)
      summaries.set(
        inboxId,
        i18n.t('buddies_listNextPlan', { when: formatWhen(next, now) })
      )
  }
  return summaries
}
