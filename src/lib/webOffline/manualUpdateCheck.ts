import { isConnectivityError } from '@/lib/http/networkError'
import { isKnownOffline } from '@/lib/http/online'
import i18n from '@/lib/locales'
import { effectiveAppUpdateStatus, useAppUpdate } from '@/stores/appUpdate'
import { toast } from '@/stores/toasts'

export type WebUpdateCheckOutcome =
  | 'applied'
  | 'available'
  | 'up_to_date'
  | 'unavailable'
  | 'offline'
  | 'failed'
  | 'busy'

export const WEB_UPDATE_TOAST_KEY = 'app-update'

const CHECKING_TOAST_MS = 30_000

export type WebUpdateRunner = {
  accept: () => void
  checkForWaiting: () => Promise<boolean>
  offerWaiting: () => void
}

export function createWebUpdateAction(getRunner: () => WebUpdateRunner | null) {
  let checking = false

  return async function checkOrApplyWebUpdate(): Promise<WebUpdateCheckOutcome> {
    const runner = getRunner()
    if (effectiveAppUpdateStatus(useAppUpdate.getState()) === 'ready') {
      if (runner) runner.accept()
      else window.location.reload()
      return 'applied'
    }
    if (checking) return 'busy'
    if (isKnownOffline()) {
      toast.info(i18n.t('common_offlineTitle'), {
        key: WEB_UPDATE_TOAST_KEY,
        message: i18n.t('update_offline'),
      })
      return 'offline'
    }
    if (!runner) {
      toast.info(i18n.t('updatesUnavailableWeb'), {
        key: WEB_UPDATE_TOAST_KEY,
      })
      return 'unavailable'
    }

    checking = true
    useAppUpdate.setState({ status: 'checking' })
    toast.info(i18n.t('update_checking'), {
      key: WEB_UPDATE_TOAST_KEY,
      durationMs: CHECKING_TOAST_MS,
    })

    try {
      const hasWaiting = await runner.checkForWaiting()
      if (hasWaiting) {
        useAppUpdate.setState({ status: 'ready', bundleId: 'web' })
        toast.dismissKey(WEB_UPDATE_TOAST_KEY)
        runner.offerWaiting()
        return 'available'
      }
      useAppUpdate.setState({ status: 'idle' })
      toast.info(i18n.t('noUpdateAvailable'), { key: WEB_UPDATE_TOAST_KEY })
      return 'up_to_date'
    } catch (error) {
      const stillReady = useAppUpdate.getState().bundleId !== null
      useAppUpdate.setState({ status: stillReady ? 'ready' : 'idle' })
      if (isConnectivityError(error)) {
        toast.info(i18n.t('common_offlineTitle'), {
          key: WEB_UPDATE_TOAST_KEY,
          message: i18n.t('update_offline'),
        })
        return 'offline'
      }
      toast.error(i18n.t('update_error'), { key: WEB_UPDATE_TOAST_KEY })
      return 'failed'
    } finally {
      checking = false
    }
  }
}
