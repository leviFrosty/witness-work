import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  ready: false,
  active: true,
  locked: false,
  storageLocked: false,
  dismiss: vi.fn(async () => {}),
  perform: vi.fn(async () => 'completed'),
  reviewConflicts: vi.fn(),
  answer: vi.fn(async () => 'queued'),
  initial: null as unknown,
  listener: undefined as undefined | ((response: unknown) => void),
  navigate: vi.fn(),
  openReminderTarget: vi.fn(() => true),
  requestTray: vi.fn(),
  markSeen: vi.fn(),
  sync: vi.fn(async () => {}),
  openBadgePush: vi.fn(
    (_seq: number | undefined): { id: string; inboxId: string } | null => null
  ),
  capture: vi.fn(),
  buddiesEnabled: true,
  onboarded: true,
}))

vi.mock('@/hooks/useAppActive', () => ({ default: () => runtime.active }))
vi.mock('@/stores/appLock', () => ({
  useAppLockSession: Object.assign(() => runtime.locked, {
    getState: () => ({ locked: runtime.locked }),
  }),
}))
vi.mock('@/stores/routine', () => ({
  default: { getState: () => ({ routineEntries: [] }) },
}))
vi.mock('@/stores/mmkv', () => ({
  isStorageLocked: () => runtime.storageLocked,
}))
vi.mock('@/stores/toasts', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('../../../modules/stopwatch-bridge', () => ({
  isAvailable: () => true,
}))
vi.mock('./performNotificationAction', () => ({
  performReminderAction: runtime.perform,
  answerInvitation: runtime.answer,
}))
vi.mock('expo-notifications', () => ({
  DEFAULT_ACTION_IDENTIFIER: 'default',
  getLastNotificationResponse: () => runtime.initial,
  clearLastNotificationResponse: vi.fn(),
  dismissNotificationAsync: runtime.dismiss,
  addNotificationResponseReceivedListener: (
    listener: (response: unknown) => void
  ) => {
    runtime.listener = listener
    return { remove: vi.fn() }
  },
}))
vi.mock('@/features/contacts/lib/linking', () => ({
  navigationRef: {
    isReady: () => runtime.ready,
    navigate: runtime.navigate,
  },
}))
vi.mock('@/features/buddies/hooks/useAnswerShare', () => ({
  useConflictReview: () => ({
    reviewConflicts: runtime.reviewConflicts,
    conflictSheet: null,
  }),
}))
vi.mock('@/features/buddies/hooks/useBuddiesEnabled', () => ({
  default: () => runtime.buddiesEnabled,
}))
vi.mock('@/features/buddies/hooks/useBuddyNotifications', () => ({
  syncBuddyNotifications: runtime.sync,
  openBadgePush: runtime.openBadgePush,
  openBadgeReactionPush: vi.fn(() => null),
}))
vi.mock('@/features/notifications/stores/notificationsTray', () => ({
  markSeen: runtime.markSeen,
  requestNotificationsTray: runtime.requestTray,
}))
vi.mock('@/lib/analytics', () => ({ analytics: { capture: runtime.capture } }))
vi.mock('@/stores/contactsStore', () => ({
  default: { getState: () => ({ contacts: [] }) },
}))
vi.mock('@/stores/conversationStore', () => ({
  default: { getState: () => ({ conversations: [] }) },
}))
vi.mock('@/stores/serviceReport', () => ({
  default: { getState: () => ({ dayPlans: [] }) },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: Object.assign(
    (select: (state: { onboardingComplete: boolean }) => unknown) =>
      select({ onboardingComplete: runtime.onboarded }),
    { getState: () => ({}) }
  ),
  DEFAULT_PLAN_NOTIFICATION_OFFSET: { amount: 30, unit: 'minutes' },
  DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET: { amount: 30, unit: 'minutes' },
}))
vi.mock('@/app/notifications/reminderTargets', () => ({
  openReminderTarget: runtime.openReminderTarget,
}))
vi.mock('@/app/launch/reloadHandoff', () => ({
  takeHandedOffNotificationResponse: () => null,
}))

import NotificationResponseListener from './NotificationResponseListener'
import { resetTakeovers, useTakeover } from '@/stores/takeover'

const response = (
  identifier: string,
  data: unknown,
  trigger: unknown = null
) => ({
  actionIdentifier: 'default',
  notification: {
    date: 1,
    request: { identifier, content: { data }, trigger },
  },
})

let renderer: ReactTestRenderer | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  runtime.active = true
  runtime.storageLocked = false
  runtime.locked = false
  runtime.ready = false
  runtime.initial = null
  runtime.buddiesEnabled = true
  runtime.onboarded = true
  resetTakeovers()
  runtime.openReminderTarget.mockReturnValue(true)
  runtime.openBadgePush.mockReturnValue(null)
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

it('routes the tap that launched the app once navigation is ready', async () => {
  runtime.initial = response('launch', {
    reminder: { kind: 'visit', id: 'v', contactId: 'c' },
  })
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  expect(runtime.openReminderTarget).not.toHaveBeenCalled()
  runtime.ready = true
  await act(async () => {
    vi.advanceTimersByTime(300)
  })
  expect(runtime.openReminderTarget).toHaveBeenCalledWith({
    kind: 'visit',
    id: 'v',
    contactId: 'c',
  })
  expect(runtime.capture).toHaveBeenCalledWith('notification_opened', {
    source: 'local',
    kind: 'visit',
    cold_start: true,
  })
})

it('does not replay an already-routed launch tap on remount', async () => {
  runtime.ready = true
  runtime.initial = response('replayed', {
    reminder: { kind: 'plan', id: 'p' },
  })
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  act(() => renderer?.unmount())
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  expect(runtime.openReminderTarget).toHaveBeenCalledTimes(1)
})

const badgePush = (seq: number) =>
  response(`badge-${seq}`, undefined, {
    type: 'push',
    payload: { ww: { kind: 'badge.new', seq } },
  })

it('opens the buddy a badge push is about once its event has synced', async () => {
  runtime.ready = true
  let finishSync = () => {}
  runtime.sync.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finishSync = resolve
    })
  )
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  await act(async () => {
    runtime.listener?.(badgePush(7))
  })
  expect(runtime.navigate).not.toHaveBeenCalled()
  runtime.openBadgePush.mockReturnValue({ id: 'event', inboxId: 'anna' })
  await act(async () => {
    finishSync()
  })
  expect(runtime.openBadgePush).toHaveBeenLastCalledWith(7)
  expect(runtime.navigate).toHaveBeenCalledWith('Buddy', { inboxId: 'anna' })
  expect(runtime.markSeen).toHaveBeenCalledWith(['event'])
  expect(runtime.requestTray).not.toHaveBeenCalled()
})

it('opens the tray at once for a badge push without an event sequence', async () => {
  runtime.ready = true
  runtime.sync.mockReturnValueOnce(new Promise<void>(() => {}))
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  await act(async () => {
    runtime.listener?.(
      response('badge-no-seq', undefined, {
        type: 'push',
        payload: { ww: { kind: 'badge.new' } },
      })
    )
  })
  expect(runtime.openBadgePush).not.toHaveBeenCalled()
  expect(runtime.requestTray).toHaveBeenCalled()
})

it('falls back to the tray when a badge push finds nothing to open', async () => {
  runtime.ready = true
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  await act(async () => {
    runtime.listener?.(badgePush(8))
  })
  expect(runtime.navigate).toHaveBeenCalledWith(
    'Root',
    { screen: 'Home' },

    { pop: true }
  )
  expect(runtime.requestTray).toHaveBeenCalled()
})

describe('waits for what is taking over the screen (ADR 0021)', () => {
  it('routes a tap only after the update reveal closes', async () => {
    runtime.ready = true
    const reveal = useTakeover.getState().seed('update-reveal')
    await act(async () => {
      renderer = create(<NotificationResponseListener />)
    })
    await act(async () => {
      runtime.listener?.(
        response('during-reveal', { reminder: { kind: 'plan', id: 'p' } })
      )
    })
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(runtime.openReminderTarget).not.toHaveBeenCalled()

    expect(useTakeover.getState().arbiter.holds).toContain('navigation')
    await act(async () => {
      useTakeover.getState().release(reveal)
    })
    expect(runtime.openReminderTarget).toHaveBeenCalledWith({
      kind: 'plan',
      id: 'p',
    })
    expect(useTakeover.getState().arbiter.holds).not.toContain('navigation')
  })

  it('waits for onboarding to finish', async () => {
    runtime.ready = true
    runtime.onboarded = false
    runtime.initial = response('during-onboarding', {
      reminder: { kind: 'visit', id: 'v', contactId: 'c' },
    })
    await act(async () => {
      renderer = create(<NotificationResponseListener />)
    })
    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(runtime.openReminderTarget).not.toHaveBeenCalled()
    runtime.onboarded = true
    await act(async () => {
      renderer?.update(<NotificationResponseListener />)
    })
    expect(runtime.openReminderTarget).toHaveBeenCalledTimes(1)
  })
})

const planAction = (id: string) => {
  const tap = response(id, {
    reminder: { kind: 'plan', id: 'p' },
    actionAnchor: 123,
  })
  tap.actionIdentifier = 'ww_start'
  Object.assign(tap.notification.request.content, {
    categoryIdentifier: 'wwPlan',
  })
  return tap
}

it('waits for foreground and unlock on a cold start and consumes the action once', async () => {
  runtime.ready = true
  runtime.active = false
  runtime.locked = true
  runtime.initial = planAction('cold-action')
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  runtime.active = true
  await act(async () => {
    renderer?.update(<NotificationResponseListener />)
  })
  expect(runtime.perform).not.toHaveBeenCalled()
  runtime.locked = false
  await act(async () => {
    renderer?.update(<NotificationResponseListener />)
  })
  await act(async () => {
    runtime.listener?.(runtime.initial)
  })
  expect(runtime.dismiss).toHaveBeenCalledExactlyOnceWith('cold-action')
  expect(runtime.perform).toHaveBeenCalledExactlyOnceWith(
    'start',
    { kind: 'plan', id: 'p' },
    123
  )
  expect(runtime.openReminderTarget).not.toHaveBeenCalled()
  expect(runtime.capture).toHaveBeenCalledWith('notification_action', {
    action: 'start',
    outcome: 'completed',
    cold_start: true,
  })
})

it('rejects mismatched buttons and avoids running actions while storage is locked', async () => {
  runtime.ready = true
  runtime.storageLocked = true
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  await act(async () => {
    runtime.listener?.(planAction('storage-locked'))
  })
  runtime.storageLocked = false
  await act(async () => {
    runtime.listener?.({
      ...planAction('wrong-button'),
      actionIdentifier: 'ww_going',
    })
  })
  expect(runtime.perform).not.toHaveBeenCalled()
  expect(runtime.answer).not.toHaveBeenCalled()
  expect(runtime.requestTray).toHaveBeenCalledOnce()
})

it('does not answer after a relock during sync, then rechecks after unlock', async () => {
  runtime.ready = true
  const push = { kind: 'plan.invite', seq: 9, eventId: 'event' }
  const tap = response('buddy-action', undefined, {
    type: 'push',
    payload: { ww: push },
  })
  tap.actionIdentifier = 'ww_going'
  Object.assign(tap.notification.request.content, {
    categoryIdentifier: 'wwInvitation',
  })
  let finish = () => {}
  runtime.sync.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    })
  )
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  await act(async () => {
    runtime.listener?.(tap)
  })
  runtime.locked = true
  await act(async () => {
    renderer?.update(<NotificationResponseListener />)
  })
  await act(async () => {
    finish()
  })
  expect(runtime.answer).not.toHaveBeenCalled()
  runtime.locked = false
  await act(async () => {
    renderer?.update(<NotificationResponseListener />)
  })
  expect(runtime.answer).toHaveBeenCalledExactlyOnceWith(
    push,
    'going',
    runtime.reviewConflicts
  )
})

it('serializes separate actions and never repeats a dispatched operation across a foreground transition', async () => {
  runtime.ready = true
  let finish = () => {}
  runtime.perform.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = () => resolve('completed')
    })
  )
  await act(async () => {
    renderer = create(<NotificationResponseListener />)
  })
  await act(async () => {
    runtime.listener?.(planAction('a'))
    runtime.listener?.(planAction('b'))
  })
  runtime.active = false
  await act(async () => {
    renderer?.update(<NotificationResponseListener />)
  })
  runtime.active = true
  await act(async () => {
    renderer?.update(<NotificationResponseListener />)
  })
  expect(runtime.perform).toHaveBeenCalledOnce()
  await act(async () => {
    finish()
  })
  expect(runtime.perform).toHaveBeenCalledTimes(2)
})
