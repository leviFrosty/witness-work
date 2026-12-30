import moment from 'moment'
import { atMinutesOfDay } from '@/lib/normalizeDate'
import { layoutTimeBlocks } from '@/lib/layoutTimeBlocks'
import {
  invitationSchedule,
  type InvitationConflict,
  type InvitationScheduleSource,
} from './invitationConflicts'
import type { IncomingShare } from './state'

const MINUTE = 60000

export function invitationPreview(
  share: IncomingShare,
  schedule: InvitationScheduleSource
) {
  const timed = share.details.s !== undefined
  const { slot, from, until, items, conflicts } = invitationSchedule(
    share,
    schedule,
    timed ? 60 : 0
  )
  const duration = (until - from) / MINUTE
  const height = Math.min(260, Math.max(182, duration))
  const scale = height / duration
  const ticks: number[] = []
  const first = moment(from).startOf('hour')
  if (first.valueOf() < from) first.add(1, 'hour')
  const step = Math.ceil(28 / (60 * scale))
  for (let tick = first.valueOf(); tick <= until; tick += step * 60 * MINUTE)
    ticks.push(tick)

  const list: InvitationConflict[] = []
  const blocks: {
    s: number
    m: number
    start: number
    end: number
    item?: InvitationConflict
  }[] = []
  if (timed)
    blocks.push({
      start: slot.from,
      end: slot.until,
      s: (slot.from - from) / MINUTE,
      m: (slot.until - slot.from) / MINUTE,
    })
  for (const item of items) {
    if (!timed || item.start === undefined || !item.minutes) {
      if (item.start !== undefined || conflicts.includes(item)) list.push(item)
      continue
    }
    const start = atMinutesOfDay(item.day, item.start).valueOf()
    const end = start + item.minutes * MINUTE
    const s = Math.max(0, (start - from) / MINUTE)
    const m = (Math.min(until, end) - Math.max(from, start)) / MINUTE
    if (m * scale < 20) list.push(item)
    blocks.push({ s, m, start, end, item })
  }
  return {
    from,
    height,
    scale,
    ticks,
    blocks: layoutTimeBlocks(blocks),
    list,
    conflicts,
  }
}
