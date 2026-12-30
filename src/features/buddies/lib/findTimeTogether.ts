import moment from 'moment'
import { atMinutesOfDay } from '@/lib/normalizeDate'
import type { RootStackParamList } from '@/types/rootStack'
import type { BuddyCardDay } from '@/features/buddies/lib/schemas'

type Plans = BuddyCardDay['p']
export type PlanTime = { s: number; m: number }

function mergedExactTimes(plans: Plans): PlanTime[] {
  const times: PlanTime[] = []
  for (const { s, m } of plans
    .filter((plan): plan is PlanTime => plan.s !== undefined && plan.m > 0)
    .sort((a, b) => a.s - b.s)) {
    const last = times.at(-1)
    if (last && s < last.s + last.m) {
      last.m = Math.max(last.m, s + m - last.s)
    } else {
      times.push({ s, m })
    }
  }
  return times
}

function sharedPlanTimes(mine: Plans, others: Plans[]): PlanTime[] {
  if (!others.length) return []
  let common = mergedExactTimes(mine)
  for (const plans of others) {
    if (!common.length) break
    const theirs = mergedExactTimes(plans)
    const overlaps: PlanTime[] = []
    for (const a of common) {
      for (const b of theirs) {
        const start = Math.max(a.s, b.s)
        const end = Math.min(a.s + a.m, b.s + b.m)
        if (end > start) overlaps.push({ s: start, m: end - start })
      }
    }
    common = overlaps
  }
  return common
}

const timeKey = ({ s, m }: PlanTime) => `${s}-${m}`

export function comparePlanTimes(mine: Plans, others: Plans[]) {
  const overlaps = sharedPlanTimes(mine, others)
  const options = new Map<string, PlanTime>()
  for (const { s, m } of [...overlaps, ...others.flat(), ...mine]) {
    if (s !== undefined) options.set(timeKey({ s, m }), { s, m })
  }
  return { overlaps, times: Array.from(options.values()) }
}

export function togetherPlanDraft(
  date: Date,
  buddies: string[],
  time?: PlanTime
): RootStackParamList['PlanDay'] {
  const day = moment(date).startOf('day')
  return {
    date: day.clone().hour(12).toISOString(),
    prefill: {
      buddies,
      ...(time
        ? {
            startTime: atMinutesOfDay(day, time.s).toISOString(),
            minutes: time.m,
          }
        : { anytime: true }),
    },
  }
}

export type DragPart = 'start' | 'move' | 'end'
export const DAY_MINUTES = 1440
export const SNAP = 15

export function adjustTime(
  initial: PlanTime,
  part: DragPart,
  delta: number,
  step = SNAP
): PlanTime {
  const offset = Math.round(delta / step) * step
  const start = initial.s
  const end = start + initial.m
  if (part === 'start') {
    const s = Math.max(
      0,
      Math.min(end - Math.min(initial.m, SNAP), start + offset)
    )
    return { s, m: end - s }
  }
  if (part === 'end')
    return {
      s: start,
      m: Math.max(
        Math.min(initial.m, SNAP),
        Math.min(DAY_MINUTES - start, initial.m + offset)
      ),
    }
  return {
    s: Math.max(0, Math.min(DAY_MINUTES - initial.m, start + offset)),
    m: initial.m,
  }
}

export function covers(plans: Plans, time: PlanTime) {
  return mergedExactTimes(plans).some(
    (p) => p.s <= time.s && p.s + p.m >= time.s + time.m
  )
}

export function scheduleDays(
  today: string,
  horizon: number,
  calendars: BuddyCardDay[][],
  minute: number
) {
  const byDay = calendars.map(
    (calendar) => new Map(calendar.map((entry) => [entry.d, entry.p]))
  )
  const date = moment(today, 'YYYY-MM-DD')
  return Array.from({ length: horizon }, (_, index) => {
    const day = date.clone().add(index, 'days')
    const key = day.format('YYYY-MM-DD')
    const plans = byDay.map((entries) => entries.get(key) ?? [])
    const { overlaps, times } = comparePlanTimes(plans[0], plans.slice(1))
    const from = index === 0 ? Math.ceil(minute / SNAP) * SNAP : 0
    const current = (t: PlanTime) =>
      t.s < DAY_MINUTES && t.m > 0 && Math.min(DAY_MINUTES, t.s + t.m) > from
    const match = overlaps.find(current)
    const first = match ?? times.filter(current).sort((a, b) => a.s - b.s)[0]
    const s = first
      ? Math.max(from, first.s)
      : Math.min(Math.max(from, 540), DAY_MINUTES - SNAP)
    const m = first
      ? Math.min(first.s + first.m, DAY_MINUTES) - s
      : Math.min(60, DAY_MINUTES - s)
    return {
      key,
      day,
      plans,
      overlaps,
      match,
      proposal: { s, m },
      hasTimeLeft: from < DAY_MINUTES,
      hasBuddyPlan: plans
        .slice(1)
        .some((row) =>
          row.some((p) => p.s === undefined || current({ s: p.s, m: p.m }))
        ),
    }
  })
}
export type ScheduleDay = ReturnType<typeof scheduleDays>[number]
export function suggestedDay(days: ScheduleDay[]) {
  return (
    days.find((d) => d.match) ??
    days.find((d) => d.hasTimeLeft && d.hasBuddyPlan) ??
    days.find((d) => d.hasTimeLeft) ??
    days[0]
  )
}

export function layoutSchedule(plans: Plans[]) {
  const events = plans
    .flatMap((row, person) =>
      row.flatMap(({ s, m }) =>
        s === undefined
          ? []
          : [
              {
                person,
                s,
                m: Math.min(m, DAY_MINUTES - s),
                column: 0,
                columns: 1,
              },
            ]
      )
    )
    .sort((a, b) => a.s - b.s || b.m - a.m)
  let groupStart = 0
  let groupEnd = 0
  const ends: number[] = []
  const finish = (end: number) => {
    for (let i = groupStart; i < end; i++) events[i].columns = ends.length
  }
  events.forEach((event, i) => {
    if (event.s >= groupEnd) {
      finish(i)
      groupStart = i
      ends.length = 0
    }
    const slot = ends.findIndex((end) => end <= event.s)
    event.column = slot === -1 ? ends.length : slot
    ends[event.column] = event.s + event.m
    groupEnd = Math.max(groupEnd, event.s + event.m)
  })
  finish(events.length)
  return events
}
