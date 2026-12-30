export const DAY_MINUTES = 24 * 60

export const minutesOfDay = (date: Date) =>
  date.getHours() * 60 + date.getMinutes()

export function layoutTimeBlocks<T extends { s: number; m: number }>(
  blocks: T[]
) {
  const events = blocks
    .map((block) => ({ ...block, column: 0, columns: 1 }))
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
