import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import Purchases from 'react-native-purchases'
import { MMKV } from 'react-native-mmkv'
import { resetLocalData } from '@/app/dev-harness/resetLocalData'
import { eraseAllHouseholderData } from '@/app/data-protection/deleteAllHouseholderData'
import { flushWidgetSnapshot } from '@/app/widgets/widgetSync'
import { flushWatchSnapshot } from '@/app/watch/watchSync'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { unfinishedKeyChange } from '@/lib/accountKey'
import { analytics } from '@/lib/analytics'
import { setAnalyticsEventsAllowed } from '@/lib/analyticsPolicy'
import { HttpError } from '@/lib/http/request'
import { logger } from '@/lib/logger'
import {
  accountSessions,
  clearLocalServerAccountState,
  deleteServerAccount,
  peekAccountKey,
  webAccount,
} from '@/lib/serverAccount'
import { useBackupState } from '@/lib/serverAccount/backupStore'
import { withStepUp } from '@/lib/confirmSensitive'
import { StepUpNotConfirmedError } from '@/lib/sensitiveCheck'
import { syncTransport } from '@/lib/syncTransport'
import { clearAllWebData } from '@/lib/webStorage/boot'
import { usePreferences } from '@/stores/preferences'

export type DeleteAccountOutcome =
  | { ok: true }
  | {
      ok: false
      reason: 'cancelled' | 'key_change_unfinished' | 'server_failed'
    }

export async function deleteAccountAndAllData(): Promise<DeleteAccountOutcome> {
  if (await unfinishedKeyChange().catch(() => false)) {
    return { ok: false, reason: 'key_change_unfinished' }
  }

  const accountKey = await peekAccountKey()
  if (accountKey) {
    try {
      await withStepUp('delete_data', () => deleteServerAccount(accountKey))
    } catch (error) {
      if (error instanceof StepUpNotConfirmedError) {
        return { ok: false, reason: 'cancelled' }
      }
      const alreadyGone =
        error instanceof HttpError && error.serverCode === 'unknown_account'
      if (!alreadyGone) {
        logger.warn('[account] server account deletion failed', error)
        return { ok: false, reason: 'server_failed' }
      }
    }
  }

  const sessionBeforeLeave = accountSessions.snapshot()?.sessionId ?? null
  try {
    await buddiesEngine.leaveSharedSpacesForDeletion()
  } catch (error) {
    logger.warn('[account] leaving shared spaces during deletion failed', error)
  }
  const sessionAfterLeave = accountSessions.snapshot()?.sessionId ?? null
  if (
    accountKey &&
    sessionAfterLeave !== null &&
    sessionAfterLeave !== sessionBeforeLeave
  ) {
    await deleteServerAccount(accountKey).catch((error) => {
      logger.warn('[account] deleting reopened server account failed', error)
    })
  }

  const transport = syncTransport()
  if (transport.isAvailable()) {
    await transport.deleteAll().catch(() => undefined)
    await transport.deleteAllBinaries().catch(() => undefined)
  }

  if (Platform.OS !== 'web') {
    await Notifications.cancelAllScheduledNotificationsAsync().catch(
      () => undefined
    )
  }

  setAnalyticsEventsAllowed(false)
  analytics.reset()

  if (Platform.OS !== 'web') {
    try {
      const isAnonymous = await Purchases.isAnonymous()
      if (!isAnonymous) await Purchases.logOut()
    } catch {}
  }

  eraseAllHouseholderData()
  resetLocalData()
  useBackupState.setState({ slots: null, slotsAccountId: null, enabled: false })

  for (const id of ['analytics-frequency', 'stopwatch']) {
    try {
      new MMKV({ id }).clearAll()
    } catch {}
  }

  await clearLocalServerAccountState()

  await flushWidgetSnapshot('account-deleted').catch(() => undefined)
  flushWatchSnapshot('account-deleted')

  if (Platform.OS === 'web') {
    if (webAccount) {
      await webAccount.wipeAfterDeletion()
      return { ok: true }
    }
    await clearAllWebData().catch(() => undefined)
    if (typeof globalThis.location?.reload === 'function') {
      globalThis.location.reload()
    }
    return { ok: true }
  }

  usePreferences.getState().set({ onboardingComplete: false })
  return { ok: true }
}
