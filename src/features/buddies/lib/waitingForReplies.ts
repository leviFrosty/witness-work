import type { Buddy, BuddiesState, OutgoingJoinRequest } from './state'
import type { BuddyTimeOfDay } from './schemas'
import type { TogetherItem } from './together'
import { TIME_OF_DAY_START } from './card'

type WaitingItem = {
  people: Buddy[]
  d: string
  s?: number
  t?: BuddyTimeOfDay
  m?: number
} & (
  | { kind: 'ask'; request: OutgoingJoinRequest }
  | {
      kind: 'invitation'
      item: Extract<TogetherItem, { direction: 'outgoing' }>
    }
)

export function waitingForReplies({
  buddies,
  askedToJoin,
  together,
  now,
  hideVisits,
}: Pick<BuddiesState, 'buddies' | 'askedToJoin'> & {
  now: number
  together: TogetherItem[]
  hideVisits: boolean
}): WaitingItem[] {
  const active = new Map(
    buddies.filter((b) => b.status === 'active').map((b) => [b.inboxId, b])
  )
  const rows: WaitingItem[] = []
  for (const request of Object.values(askedToJoin)) {
    const buddy = active.get(request.to)
    if (!buddy || request.withdrawn || request.expiresAt <= now) continue
    const { d, s, t, m } = request
    rows.push({ kind: 'ask', request, people: [buddy], d, s, t, m })
  }
  for (const item of together) {
    if (
      item.direction !== 'outgoing' ||
      (item.type === 'followUp' && hideVisits)
    )
      continue
    const { d, s, m } = item.details
    const people = item.attendees.flatMap(({ inboxId, status }) => {
      const buddy = active.get(inboxId)
      return buddy && status === 'invited' ? [buddy] : []
    })
    if (people.length) rows.push({ kind: 'invitation', item, people, d, s, m })
  }
  const start = ({ s, t }: WaitingItem) =>
    s ?? (t ? TIME_OF_DAY_START[t] : 1440)
  return rows.sort((a, b) => a.d.localeCompare(b.d) || start(a) - start(b))
}

export function groupWaitingDates(rows: WaitingItem[], expanded?: string) {
  const seriesId = (row: WaitingItem) =>
    row.kind === 'invitation' ? row.item.recurringPlanId : undefined
  const series = new Map<string, WaitingItem[]>()
  for (const row of rows) {
    const id = seriesId(row)
    if (id) {
      const dates = series.get(id) ?? []
      dates.push(row)
      series.set(id, dates)
    }
  }
  return rows.flatMap((row) => {
    const id = seriesId(row)
    const dates = id ? series.get(id) : undefined
    if (!dates || dates.length < 2) return [{ row, id: undefined, count: 1 }]
    if (dates[0] !== row) return []
    const header = { row, id, count: dates.length }
    return expanded === id
      ? [
          header,
          ...dates.map((date) => ({ row: date, id: undefined, count: 1 })),
        ]
      : [header]
  })
}
