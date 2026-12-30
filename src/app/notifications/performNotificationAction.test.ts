import { beforeEach, afterEach, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  navigate: vi.fn(),
  directions: vi.fn(),
  start: vi.fn(),
  check: vi.fn(),
  dismiss: vi.fn(),
  reply: vi.fn(),
  seen: vi.fn(),
  prefs: {} as Record<string, unknown>,
  records: {} as Record<string, unknown>,
  buddies: {} as Record<string, unknown>,
  visits: [] as unknown[],
  entries: [] as unknown[],
  saved: new Map<string, string>(),
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US' }],
  getCalendars: () => [],
}))
vi.mock('expo-notifications', () => ({}))
vi.mock('@/lib/platformCapabilities', () => ({ hasCapability: () => true }))
vi.mock('@/lib/sharedSpaces/client', () => ({ SPACE_LIMITS: {} }))
vi.mock('@/lib/currentServiceStreak', () => ({
  currentServiceStreak: () => undefined,
}))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/lib/address', () => ({ navigateTo: runtime.directions }))
vi.mock('@/features/contacts/lib/linking', () => ({
  navigationRef: { navigate: runtime.navigate, isReady: () => true },
}))
vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: { replyToShare: runtime.reply },
}))
vi.mock('@/lib/labs', () => ({ isLabOn: () => true }))
vi.mock('@/lib/userAction', () => ({ noteUserAction: vi.fn() }))
vi.mock('@/lib/analytics', () => ({ analytics: { capture: vi.fn() } }))
vi.mock('@/features/buddies/stores/buddiesStore', () => ({
  useBuddies: { getState: () => runtime.buddies },
}))
vi.mock('@/features/buddies/stores/buddiesSession', () => ({
  useBuddiesSession: { getState: () => ({ relayDisabled: false }) },
}))
vi.mock('@/features/notifications/stores/notificationsTray', () => ({
  markSeen: runtime.seen,
  dismissNotifications: runtime.dismiss,
}))
vi.mock('@/features/routine/lib/checkHabit', () => ({
  toggleHabit: runtime.check,
}))
vi.mock('@/features/service-reports/hooks/useStopWatch', () => ({
  startIdleTimer: runtime.start,
}))
vi.mock('../../../modules/stopwatch-bridge', () => ({
  isAvailable: () => true,
}))
vi.mock('@/stores/mmkv', () => ({
  mmkvStorage: {
    getString: (key: string) => runtime.saved.get(key),
    set: (key: string, value: string) => runtime.saved.set(key, value),
  },
}))
vi.mock('@/stores/toasts', () => ({ toast: { success: vi.fn() } }))
vi.mock('@/stores/contactsStore', () => ({
  default: {
    getState: () => ({ contacts: [{ id: 'c', address: { street: 'Main' } }] }),
  },
}))
vi.mock('@/stores/conversationStore', () => ({
  default: { getState: () => ({ conversations: runtime.visits }) },
}))
vi.mock('@/stores/serviceReport', () => ({
  default: { getState: () => runtime.records },
  useServiceReport: { getState: () => runtime.records },
}))
vi.mock('@/stores/routine', () => ({
  default: { getState: () => ({ routineEntries: runtime.entries }) },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: { getState: () => runtime.prefs },
  DEFAULT_PLAN_NOTIFICATION_OFFSET: { amount: 30, unit: 'minutes' },
  DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET: { amount: 30, unit: 'minutes' },
}))

import {
  performReminderAction as run,
  answerInvitation,
} from './performNotificationAction'
import { reminderOccurrences } from '@/lib/reminderSchedule'
import { reminderSources } from './reminderSources'
import { reconcileSnoozes } from './snoozes'
import { reminderCategory } from './actionCategories'
import { usePreferences } from '@/stores/preferences'

const now = new Date(2026, 4, 6, 9, 40).getTime()
const day = '2026-05-06'
const anchor = new Date(2026, 4, 6, 10).getTime()
const plan = {
  id: 'p',
  date: new Date(Date.UTC(2026, 4, 6, 12)),
  startTimeInMinutes: 600,
  minutes: 120,
  notifyMe: true,
  note: 'private',
}
const target = { kind: 'plan', id: 'p' } as const
const scheduled = () => {
  const sources = reminderSources()
  return reconcileSnoozes(reminderOccurrences(sources), sources, true)
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.clearAllMocks()
  runtime.saved.clear()
  runtime.records = { dayPlans: [plan], recurringPlans: [], serviceReports: {} }
  runtime.visits = []
  runtime.prefs = {
    role: 'regularPioneer',
    logsHours: false,
    defaultNavigationMapProvider: 'waze',
  }
  runtime.entries = []
})
afterEach(() => {
  vi.useRealTimers()
})

it('queues one separate reminder, omits private text and cancels it when the Plan changes', async () => {
  expect(await run('remind', target, anchor)).toBe('queued')
  await run('remind', target, anchor)
  expect(scheduled()).toMatchObject([
    { date: new Date(now + 900000), anchor: new Date(anchor) },
  ])
  expect([...runtime.saved.values()].join()).not.toContain('private')
  expect(plan.startTimeInMinutes).toBe(600)
  runtime.records.dayPlans = [{ ...plan, startTimeInMinutes: 610 }]
  expect(scheduled()).toEqual([])
  expect(await run('start', target, anchor)).toBe('stale')
  expect(runtime.start).not.toHaveBeenCalled()
})

it('offers and starts an idle timer only when the publisher tracks hours', async () => {
  const [r] = reminderOccurrences(reminderSources())
  expect(reminderCategory(r, usePreferences.getState(), [])).toBe('wwPlan')
  runtime.start.mockResolvedValue({ isRunning: true })
  expect(await run('start', target, anchor)).toBe('completed')
  expect(runtime.navigate).toHaveBeenCalledWith('Plan Details', {
    dayPlanId: 'p',
  })
  runtime.prefs.role = 'publisher'
  expect(reminderCategory(r, usePreferences.getState(), [])).toBe('wwPlanLater')
  expect(await run('start', target, anchor)).toBe('stale')
  expect(runtime.start).toHaveBeenCalledOnce()
})

it('opens the existing visit form or preferred maps and rechecks protection at tap time', async () => {
  const visit = { kind: 'visit', id: 'v', contactId: 'c' } as const
  runtime.visits = [
    {
      id: 'v',
      contact: { id: 'c' },
      followUp: { date: new Date(anchor), notifyMe: true },
    },
  ]
  await run('reschedule', visit, anchor)
  expect(runtime.navigate).toHaveBeenCalledWith('RescheduleVisit', {
    visitId: 'v',
    contactId: 'c',
  })
  await run('navigate', visit, anchor)
  expect(runtime.directions).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'c' }),
    'waze'
  )
  runtime.prefs.dataProtectionMode = true
  await run('navigate', visit, anchor)
  expect(runtime.directions).toHaveBeenCalledOnce()
  expect(runtime.navigate).toHaveBeenLastCalledWith('Visit Details', {
    visitId: 'v',
  })
})

it('only checks an open named habit today, never guessing from a group', async () => {
  Object.assign(runtime.prefs, {
    routineEnabled: true,
    routineReminders: true,
    routineReminderTime: 540,
    routineHabits: ['bibleReading', 'personalStudy'],
    personalStudyGoal: { kind: 'times', times: 5 },
  })
  const group = {
    kind: 'routine' as const,
    id: day,
    day,
    habits: ['bibleReading' as const, 'personalStudy' as const],
  }
  const at = new Date(2026, 4, 6, 9).getTime()
  await run('choose', group, at)
  expect(runtime.navigate).toHaveBeenCalledWith('Routine')
  expect(runtime.check).not.toHaveBeenCalled()
  const single = { ...group, habits: ['bibleReading' as const] }
  await run('later', single, at)
  expect(scheduled()[0].habits).toEqual(['bibleReading'])
  await run('complete', single, at)
  expect(runtime.check).toHaveBeenCalledWith({
    day,
    today: day,
    done: false,
    habit: 'bibleReading',
  })
  runtime.prefs.routineHabits = ['personalStudy']
  expect(await run('complete', single, at)).toBe('stale')
  expect(scheduled()).toEqual([])
  expect(runtime.check).toHaveBeenCalledOnce()
})

it('reviews only a due month and cancels tomorrow once it is submitted', async () => {
  Object.assign(runtime.prefs, {
    monthReportReminders: true,
    monthReportReminderTime: 510,
    submittedReportMonths: [],
  })
  runtime.records.serviceReports = { 2026: { 3: [{ hours: 2 }] } }
  const month = { kind: 'monthReport', id: '2026-04' } as const
  const at = new Date(2026, 4, 1, 8, 30).getTime()
  await run('review', month, at)
  expect(runtime.navigate).toHaveBeenCalledWith('ServiceReportView', {
    month: 3,
    year: 2026,
  })
  await run('tomorrow', month, at)
  expect(scheduled()[0].date).toEqual(new Date(2026, 4, 7, 8, 30))
  runtime.prefs.submittedReportMonths = [month.id]
  expect(scheduled()).toEqual([])
  expect(await run('review', month, at)).toBe('stale')
})

it('prefills time without saving it and dismisses only the matching tray item', async () => {
  runtime.prefs.unloggedDayReminders = true
  runtime.records.dayPlans = [
    { ...plan, date: new Date(Date.UTC(2026, 4, 5, 12)) },
  ]
  const unlogged = { kind: 'unloggedDay', id: '2026-05-05' } as const
  const at = new Date(2026, 4, 5, 12).getTime()
  await run('log', unlogged, at)
  expect(runtime.navigate).toHaveBeenCalledWith(
    'Add Time',
    expect.objectContaining({ hours: 2, minutes: 0 })
  )
  await run('dismiss', unlogged, at)
  expect(runtime.dismiss).toHaveBeenCalledWith([
    'reminder:unloggedDay:2026-05-05:' + new Date(2026, 4, 5, 20).getTime(),
  ])
  expect(runtime.records.serviceReports).toEqual({})
})

function pendingInvitation() {
  const push = { kind: 'plan.invite', seq: 42, eventId: 'event' }
  const share = {
    type: 'plan',
    shareId: 'invite',
    rev: 1,
    from: 'b',
    details: { d: day, s: 600, m: 120 },
    expiresAt: anchor + 8000000,
    status: 'pending',
    alertSeqs: [42],
    unsentReplyRev: 1,
  }
  runtime.buddies = {
    registeredInboxId: 'a',
    notificationsEnabled: true,
    buddies: [{ inboxId: 'b', status: 'active' }],
    incomingShares: { key: share },
    notifications: [
      { id: 'event', from: 'b', seq: 42, kind: 'shareInvite', shareKey: 'key' },
    ],
  }
  return { share, push }
}

it('reviews a notification conflict before committing and leaves cancellation unanswered', async () => {
  const { push } = pendingInvitation()
  const review = vi
    .fn()
    .mockResolvedValueOnce('cancel')
    .mockResolvedValueOnce('keep_both')
  expect(await answerInvitation(push, 'going', review)).toBe('opened')
  expect(review).toHaveBeenCalledWith(
    expect.objectContaining({
      conflicts: [expect.objectContaining({ kind: 'private' })],
    })
  )
  expect(runtime.reply).not.toHaveBeenCalled()
  expect(runtime.seen).not.toHaveBeenCalled()
  expect(await answerInvitation(push, 'going', review)).toBe('queued')
  expect(runtime.reply).toHaveBeenCalledExactlyOnceWith(
    'key',
    'going',
    expect.anything()
  )
  expect(runtime.seen).toHaveBeenCalledWith(['event'])
})

it('requires the precise pending invitation and uses the offline outbox', async () => {
  const { push, share } = pendingInvitation()
  const review = vi.fn()
  expect(
    await answerInvitation({ ...push, eventId: 'another' }, 'going', review)
  ).toBe('stale')
  expect(await answerInvitation(push, 'declined', review)).toBe('queued')
  expect(runtime.reply).toHaveBeenCalledWith('key', 'declined', {
    holdMs: 15000,
  })
  share.alertSeqs.push(43)
  expect(await answerInvitation(push, 'going', review)).toBe('stale')
  share.alertSeqs.pop()
  share.status = 'going'
  expect(await answerInvitation(push, 'declined', review)).toBe('stale')
  expect(review).not.toHaveBeenCalled()
  expect(runtime.reply).toHaveBeenCalledOnce()
})
