import * as Notifications from 'expo-notifications'
import i18n, { type TranslationKey } from '@/lib/locales'
import { tracksHours } from '@/lib/publisherCapabilities'
import { calendarMonthOf, roleForMonth } from '@/lib/roleHistory'
import { localDayKey } from '@/lib/dayKeys'
import { addressToString } from '@/lib/addressToString'
import type { LocalReminder } from '@/lib/reminderSchedule'
import type { Contact } from '@/types/contact'
import type { usePreferences } from '@/stores/preferences'
import * as Stopwatch from '../../../modules/stopwatch-bridge'

const labels = {
  start: 'timerStartAction',
  remind: 'notificationRemindLater',
  navigate: 'navigate',
  reschedule: 'reschedule',
  going: 'buddies_going',
  declined: 'buddies_cantMakeIt',
  log: 'notificationLogTime',
  dismiss: 'dismiss',
  complete: 'markComplete',
  choose: 'notificationChooseHabit',
  later: 'notificationLater',
  review: 'notificationReviewReport',
  tomorrow: 'notificationRemindTomorrow',
} satisfies Record<string, TranslationKey>

export type NotificationAction = keyof typeof labels

const categories = {
  wwPlan: ['start', 'remind'],
  wwPlanLater: ['remind'],
  wwVisit: ['navigate', 'reschedule'],
  wwVisitEdit: ['reschedule'],
  wwInvitation: ['going', 'declined'],
  wwUnlogged: ['log', 'dismiss'],
  wwHabit: ['complete', 'later'],
  wwRoutine: ['choose', 'later'],
  wwReport: ['review', 'tomorrow'],
} satisfies Record<string, NotificationAction[]>

export type ActionCategory = keyof typeof categories

export function selectedAction(response: Notifications.NotificationResponse) {
  const category = response.notification.request.content.categoryIdentifier
  if (!category || !Object.hasOwn(categories, category)) return
  return categories[category as ActionCategory].find(
    (action) => response.actionIdentifier === 'ww_' + action
  )
}

let registration: { key: string; ready: Promise<void> } | undefined

export async function registerActions() {
  const definitions = Object.entries(categories).map(([id, actions]) => ({
    id,
    buttons: actions.map((action) => ({
      identifier: 'ww_' + action,
      buttonTitle: i18n.t(labels[action]),
      options: { opensAppToForeground: true, isAuthenticationRequired: true },
    })),
  }))
  const key = JSON.stringify(definitions)
  if (registration?.key === key) return registration.ready
  const prior = registration?.ready
  const ready = (async () => {
    await prior?.catch(() => {})
    for (const { id, buttons } of definitions)
      await Notifications.setNotificationCategoryAsync(id, buttons)
  })()
  registration = { key, ready }
  try {
    await ready
  } catch (error) {
    if (registration?.ready === ready) registration = undefined
    throw error
  }
}

type Preferences = ReturnType<typeof usePreferences.getState>

export function canNavigate(contact: Contact | undefined, prefs: Preferences) {
  return (
    !!contact &&
    !prefs.dataProtectionMode &&
    (contact.userDraggedCoordinate
      ? !!contact.coordinate
      : !!addressToString(contact.address).trim())
  )
}

export function canStartTimer(
  plan: LocalReminder,
  prefs: Preferences,
  date: Date
) {
  return (
    localDayKey(plan.anchor) === localDayKey(date) &&
    tracksHours(
      roleForMonth(prefs.roleHistory, prefs.role, calendarMonthOf(date)),
      prefs.logsHours
    ) &&
    Stopwatch.isAvailable()
  )
}

export function reminderCategory(
  reminder: LocalReminder,
  prefs: Preferences,
  contacts: Contact[]
): ActionCategory | undefined {
  switch (reminder.kind) {
    case 'plan':
      return canStartTimer(reminder, prefs, reminder.date)
        ? 'wwPlan'
        : 'wwPlanLater'
    case 'visit':
      return canNavigate(
        contacts.find((c) => c.id === reminder.contactId),
        prefs
      )
        ? 'wwVisit'
        : 'wwVisitEdit'
    case 'unloggedDay':
      return 'wwUnlogged'
    case 'routine':
      return reminder.habits?.length === 1 ? 'wwHabit' : 'wwRoutine'
    case 'monthReport':
      return 'wwReport'
  }
}
