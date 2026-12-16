import { syncNow, correctedSyncTimestamp } from '@/lib/syncClock'

export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000

const TIMESTAMP_KEYS = new Set([
  'updatedAt',
  'deletedAt',
  'writtenAt',
  'readdedAt',
  'detailsRetainUntil',
])

const TIMESTAMP_MAP_KEYS = new Set([
  'updatedAt',
  'preferenceUpdatedAt',
  'profileUpdatedAt',
])

export function translateSyncTimestamps<T>(
  value: T,
  offset = 0,
  ceiling = syncNow() + CLOCK_SKEW_TOLERANCE_MS
): T {
  const stamp = (v: number) =>
    v <= 1
      ? v
      : Math.max(1, Math.min(correctedSyncTimestamp(v) + offset, ceiling))

  const adjustTimestampMap = (
    map: Record<string, unknown>
  ): Record<string, unknown> => {
    let copy: Record<string, unknown> | null = null
    for (const k in map) {
      if (!Object.prototype.hasOwnProperty.call(map, k)) continue
      const raw = map[k] as number
      const next = stamp(raw)
      if (next !== raw) {
        if (!copy) copy = { ...map }
        copy[k] = next
      }
    }
    return copy ?? map
  }

  const adjust = (item: unknown, key = ''): unknown => {
    if (item === null || item === undefined) return item
    const type = typeof item
    if (type === 'number') {
      if (!TIMESTAMP_KEYS.has(key)) return item
      return key === 'detailsRetainUntil'
        ? (item as number) + offset
        : stamp(item as number)
    }
    if (type !== 'object') return item
    if (Array.isArray(item)) {
      let copy: unknown[] | null = null
      for (let i = 0; i < item.length; i++) {
        const entry = item[i]
        const next = adjust(entry)
        if (next !== entry) {
          if (!copy) copy = item.slice()
          copy[i] = next
        }
      }
      return copy ?? item
    }
    if (item instanceof Date) return item
    const obj = item as Record<string, unknown>
    let copy: Record<string, unknown> | null = null
    for (const name in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, name)) continue
      const entry = obj[name]
      const next =
        TIMESTAMP_MAP_KEYS.has(name) && entry && typeof entry === 'object'
          ? adjustTimestampMap(entry as Record<string, unknown>)
          : adjust(entry, name)
      if (next !== entry) {
        if (!copy) copy = { ...obj }
        copy[name] = next
      }
    }
    return copy ?? item
  }
  return adjust(value) as T
}

export function alignPayloadClock<
  T extends { writtenAt: number; calibratedClock?: boolean },
>(payload: T, modifiedAt: number): T {
  const anchor = Math.min(modifiedAt, syncNow())
  const delta = anchor - payload.writtenAt
  const offset =
    !payload.calibratedClock &&
    Number.isFinite(anchor) &&
    Math.abs(delta) > CLOCK_SKEW_TOLERANCE_MS
      ? delta
      : 0
  return translateSyncTimestamps(payload, offset)
}
