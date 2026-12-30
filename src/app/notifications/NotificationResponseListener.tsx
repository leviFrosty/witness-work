import { useEffect, useReducer, useRef, useState } from 'react'
import * as Notifications from 'expo-notifications'
import { navigationRef } from '@/features/contacts/lib/linking'
import { useConflictReview } from '@/features/buddies/hooks/useAnswerShare'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import {
  openBadgePush,
  openBadgeReactionPush,
  syncBuddyNotifications,
} from '@/features/buddies/hooks/useBuddyNotifications'
import {
  BADGE_PUSH_KIND,
  BADGE_REACTION_PUSH_KIND,
} from '@/features/buddies/lib/engine'
import {
  markSeen,
  requestNotificationsTray,
} from '@/features/notifications/stores/notificationsTray'
import { useIsTakingOver, useTakeoverHold } from '@/hooks/useTakeoverTurn'
import useAppActive from '@/hooks/useAppActive'
import { useAppLockSession } from '@/stores/appLock'
import { useTakeover } from '@/stores/takeover'
import { isStorageLocked } from '@/stores/mmkv'
import { toast } from '@/stores/toasts'
import i18n from '@/lib/locales'
import { selectedAction, type NotificationAction } from './actionCategories'
import {
  answerInvitation,
  performReminderAction,
} from './performNotificationAction'
import { analytics } from '@/lib/analytics'
import {
  buddiesPushData,
  reminderData,
  type BuddiesPushData,
  type ReminderData,
} from '@/lib/notificationData'
import { reminderOccurrences } from '@/lib/reminderSchedule'
import { reminderSources } from './reminderSources'
import { usePreferences } from '@/stores/preferences'
import { openReminderTarget } from '@/app/notifications/reminderTargets'
import { reminderTrayId } from './reminderValidity'
import { takeHandedOffNotificationResponse } from '@/app/launch/reloadHandoff'

type Pending =
  | {
      type: 'action'
      identifier: string
      action: NotificationAction
      reminder: ReminderData | null
      push: BuddiesPushData | null
      anchor: unknown
      coldStart: boolean
    }
  | { type: 'reminder'; reminder: ReminderData }
  | {
      type: 'buddies'
      push: BuddiesPushData

      synced: Promise<void>
    }

const RETRY_MS = 300
const MAX_RETRIES = 20

const BADGE_SYNC_WAIT_MS = 5000

const handled = new Set<string>()

const opensBuddiesTab = (kind: string) =>
  kind === 'invite.claimed' || kind === 'pair.confirmed' || !kind

const opensBadgePush = (push: BuddiesPushData) =>
  (push.kind === BADGE_PUSH_KIND || push.kind === BADGE_REACTION_PUSH_KIND) &&
  push.seq !== undefined

function badgePushTarget(
  push: BuddiesPushData
): { id: string; open: () => void } | null {
  if (push.kind === BADGE_REACTION_PUSH_KIND) {
    const reaction = openBadgeReactionPush(push.seq)
    return (
      reaction && {
        id: reaction.id,
        open: () =>
          navigationRef.navigate('BadgeView', {
            badgeKey: reaction.badgeKey,
            owner: 'me',
          }),
      }
    )
  }
  const badge = openBadgePush(push.seq)
  return (
    badge && {
      id: badge.id,
      open: () => navigationRef.navigate('Buddy', { inboxId: badge.inboxId }),
    }
  )
}

function openTray() {
  navigationRef.navigate('Root', { screen: 'Home' } as never, { pop: true })
  requestNotificationsTray()
}

function settledWithin(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

function markReminderSeen(target: ReminderData) {
  const ids = reminderOccurrences(reminderSources())
    .filter(
      (r) =>
        r.kind === target.kind &&
        r.targetId === target.id &&
        r.day === target.day
    )
    .map(reminderTrayId)
  markSeen(ids)
}

export default function NotificationResponseListener() {
  const { reviewConflicts, conflictSheet } = useConflictReview()
  const buddiesEnabled = useBuddiesEnabled()
  const onboarded = usePreferences((s) => s.onboardingComplete)
  const active = useAppActive()
  const locked = useAppLockSession((s) => s.locked)
  const blocked = useTakeover((s) => s.arbiter.holds.includes('updateRequired'))
  const takingOver = useIsTakingOver()
  const [queue, dispatch] = useReducer(
    (items: Pending[], item: Pending | null) =>
      item ? [...items, item] : items.slice(1),
    []
  )
  const pending = queue[0]
  const started = useRef<{
    item: Pending
    result: ReturnType<typeof performReminderAction>
  } | null>(null)
  const [retry, setRetry] = useState(0)
  useTakeoverHold('navigation', !!pending)

  useEffect(() => {
    const accept = (
      response: Notifications.NotificationResponse,
      coldStart: boolean
    ) => {
      const action = selectedAction(response)
      if (
        !action &&
        response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER
      )
        return
      const { notification } = response
      const key = `${notification.request.identifier}:${notification.date}`
      Notifications.clearLastNotificationResponse()
      if (handled.has(key)) return
      handled.add(key)
      if (handled.size > 128) handled.delete(handled.values().next().value!)
      const reminder = reminderData(notification)
      const push = reminder ? null : buddiesPushData(notification)
      if (action) {
        dispatch({
          type: 'action',
          identifier: notification.request.identifier,
          action,
          reminder,
          push,
          anchor: notification.request.content.data?.actionAnchor,
          coldStart,
        })
      } else if (reminder) {
        analytics.capture('notification_opened', {
          source: 'local',
          kind: reminder.kind,
          cold_start: coldStart,
        })
        dispatch({ type: 'reminder', reminder })
      } else if (push) {
        analytics.capture('notification_opened', {
          source: 'push',
          kind: 'buddies',
          cold_start: coldStart,
        })

        const synced = syncBuddyNotifications('open', push.seq)
        dispatch({ type: 'buddies', push, synced })
      }
      setRetry(0)
    }

    const initial =
      Notifications.getLastNotificationResponse() ??
      takeHandedOffNotificationResponse()
    if (initial) accept(initial, true)
    const subscription = Notifications.addNotificationResponseReceivedListener(
      (response) => accept(response, false)
    )
    return () => subscription.remove()
  }, [])

  useEffect(() => {
    if (!pending) return

    if (!onboarded || takingOver || locked || !active || blocked) return

    const waiting =
      !navigationRef.isReady() ||
      (retry < MAX_RETRIES &&
        ((pending.type === 'buddies' &&
          (opensBuddiesTab(pending.push.kind) ||
            opensBadgePush(pending.push))) ||
          (pending.type === 'action' && pending.push)) &&
        !buddiesEnabled)
    if (waiting) {
      const timer = setTimeout(() => setRetry((count) => count + 1), RETRY_MS)
      return () => clearTimeout(timer)
    }
    if (pending.type === 'action') {
      const { action, reminder, push, anchor, coldStart } = pending
      let cancelled = false
      const execute = async () => {
        if (isStorageLocked()) return 'stale'
        if (started.current?.item === pending) return started.current.result
        if (reminder) {
          const result = performReminderAction(action, reminder, anchor)
          started.current = { item: pending, result }
          return result
        }
        if (
          !push ||
          !buddiesEnabled ||
          !push.seq ||
          !push.eventId ||
          (action !== 'going' && action !== 'declined')
        )
          return 'stale'
        await settledWithin(
          syncBuddyNotifications('open', push.seq),
          BADGE_SYNC_WAIT_MS
        )
        if (
          cancelled ||
          useAppLockSession.getState().locked ||
          isStorageLocked()
        )
          return 'stale'
        const result = answerInvitation(push, action, reviewConflicts)
        started.current = { item: pending, result }
        return result
      }
      void execute()
        .catch(() => 'failed' as const)
        .then((outcome) => {
          if (cancelled) return
          started.current = null
          void Notifications.dismissNotificationAsync(pending.identifier).catch(
            () => {}
          )
          analytics.capture('notification_action', {
            action,
            outcome,
            cold_start: coldStart,
          })
          if (outcome === 'stale') openTray()
          else if (outcome === 'failed')
            toast.error(i18n.t('notificationActionFailed'))
          else if (reminder) markReminderSeen(reminder)
          else openTray()
          dispatch(null)
        })
      return () => {
        cancelled = true
      }
    }
    if (
      pending.type === 'buddies' &&
      opensBadgePush(pending.push) &&
      buddiesEnabled
    ) {
      let cancelled = false
      const { push, synced } = pending
      void (async () => {
        let target = badgePushTarget(push)
        if (!target) {
          await settledWithin(synced, BADGE_SYNC_WAIT_MS)
          if (cancelled) return
          target = badgePushTarget(push)
        }
        if (cancelled) return
        if (target) {
          markSeen([target.id])
          target.open()
        } else openTray()
        dispatch(null)
      })()
      return () => {
        cancelled = true
      }
    }
    let routed: boolean
    if (pending.type === 'reminder') {
      routed = openReminderTarget(pending.reminder)
      if (routed) markReminderSeen(pending.reminder)
    } else if (opensBuddiesTab(pending.push.kind) && buddiesEnabled) {
      navigationRef.navigate('Buddies')
      routed = true
    } else routed = false

    if (!routed) openTray()

    dispatch(null)
  }, [
    pending,
    retry,
    buddiesEnabled,
    onboarded,
    takingOver,
    active,
    locked,
    blocked,
    reviewConflicts,
  ])

  return locked || blocked ? null : conflictSheet
}
