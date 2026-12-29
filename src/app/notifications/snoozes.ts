import { planStillRelevant } from './reminderValidity'
import { localDayKey } from '@/lib/dayKeys'
import { mmkvStorage } from '@/stores/mmkv'
import type { LocalReminder } from '@/lib/reminderSchedule'
import type { ReminderData } from '@/lib/notificationData'
import { currentReminder, type Sources } from './reminderSources'

type Snooze = { target: ReminderData; anchor: number; at: number }
const key = 'reminderSnoozes'
const listeners = new Set<() => void>()

export function onSnooze(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function load(): Snooze[] {
  try {
    const saved = JSON.parse(mmkvStorage.getString(key) ?? '[]')
    return Array.isArray(saved)
      ? saved.filter((item) => item?.target && Number.isFinite(item.at))
      : []
  } catch {
    return []
  }
}

export function snoozeReminder(
  reminder: LocalReminder,
  sources: Sources
): boolean {
  const { kind, targetId: id, anchor, habits, day } = reminder
  const at = new Date(sources.now + 15 * 60000)
  if (kind === 'monthReport' && sources.monthReport) {
    at.setTime(sources.now)
    at.setDate(at.getDate() + 1)
    at.setHours(0, sources.monthReport.remindAt, 0, 0)
    if (at.getDate() === 1) return false
  } else if (kind === 'routine') {
    if (localDayKey(at) !== day) return false
  } else if (kind !== 'plan' || !planStillRelevant(reminder, at.getTime()))
    return false

  const others = load().filter(
    (s) => s.target.kind !== kind || s.target.id !== id || s.target.day !== day
  )
  const next: Snooze = {
    target: { kind, id, day, habits },
    anchor: anchor.getTime(),
    at: at.getTime(),
  }
  mmkvStorage.set(key, JSON.stringify([...others, next]))
  listeners.forEach((listener) => listener())
  return true
}

export function reconcileSnoozes(
  occurrences: LocalReminder[],
  sources: Sources,
  enabled: boolean
) {
  const saved = load()
  const kept: Snooze[] = []
  const reminders: LocalReminder[] = []
  for (const item of saved) {
    if (!enabled || item.at <= sources.now) continue
    const current = currentReminder(
      item.target,
      item.anchor,
      sources,
      occurrences
    )
    if (!current) continue
    kept.push(item)
    reminders.push({
      ...current,
      id: current.id + '-later',
      date: new Date(item.at),
    })
  }
  if (kept.length !== saved.length) mmkvStorage.set(key, JSON.stringify(kept))
  return reminders
}
