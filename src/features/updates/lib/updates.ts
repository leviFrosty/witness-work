import { AppState, Platform, type AppStateStatus } from 'react-native'
import {
  checkHotUpdate,
  hasPreparedUpdate,
  hotUpdater,
  launchRead,
  otaEnabled,
  preparedUpdateId,
  reloadApp,
} from '@/lib/hotUpdater'
import { analytics } from '@/lib/analytics'
import {
  effectiveAppUpdateStatus,
  registerAppUpdateAction,
  useAppUpdate,
} from '@/stores/appUpdate'
import { toast } from '@/stores/toasts'
import i18n, { type TranslationKey } from '@/lib/locales'
import { errorTracking } from '@/lib/errorTracking'
import { isConnectivityError } from '@/lib/http/networkError'
import { isKnownOffline } from '@/lib/http/online'
import { onPullToRefresh } from '@/lib/pullToRefresh'

export type UpdateCheckOutcome =
  | 'applied'
  | 'available'
  | 'up_to_date'
  | 'unavailable'
  | 'offline'
  | 'failed'
  | 'busy'

export const UPDATE_TOAST_KEY = 'app-update'

const LAUNCH_READ_TIMEOUT_MS = 10_000
const STARTUP_DELAY_MS = 3_000
const CHECK_INTERVAL_MS = 6 * 60 * 60_000
const PULL_REFRESH_COOLDOWN_MS = 5 * 60_000
const READY_TOAST_MS = 20_000
const CHECKING_TOAST_MS = 30_000
const DOWNLOADING_TOAST_MS = 60_000

let checking = false
let downloadingSelected = false
let pendingUpdate: Awaited<ReturnType<typeof checkHotUpdate>> = null
let backgroundCheck: Promise<void> | undefined
let lastBackgroundCheckAt = 0
let reportedBackgroundFailure = false
let checksStarted = false

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

async function notePreparedUpdate() {
  const bundleId = await preparedUpdateId()
  useAppUpdate.setState({
    bundleId,
    status: bundleId !== null ? 'ready' : 'idle',
  })
}

function showReadyToast() {
  toast.success(i18n.t('pendingUpdateCard_title'), {
    key: UPDATE_TOAST_KEY,
    message: i18n.t('pendingUpdateCard_body'),
    durationMs: READY_TOAST_MS,
    action: {
      label: i18n.t('pendingUpdateCard_cta'),
      onPress: () => void applyPendingUpdate(),
    },
  })
}

function showOfflineToast() {
  toast.info(i18n.t('common_offlineTitle'), {
    key: UPDATE_TOAST_KEY,
    message: i18n.t('update_offline'),
  })
}

export function checkForUpdateInBackground(): Promise<void> {
  if (backgroundCheck) return backgroundCheck
  if (!otaEnabled || checking || downloadingSelected || isKnownOffline())
    return Promise.resolve()
  lastBackgroundCheckAt = Date.now()
  backgroundCheck = (async () => {
    try {
      const update = await checkHotUpdate()
      if (update && !(await update.updateBundle()))
        throw new Error('Could not download the update in the background')
      await notePreparedUpdate()
    } catch (error) {
      if (isConnectivityError(error) || reportedBackgroundFailure) return
      reportedBackgroundFailure = true
      errorTracking.captureException(error)
    } finally {
      backgroundCheck = undefined
    }
  })()
  return backgroundCheck
}

export function startUpdateChecks() {
  if (Platform.OS !== 'web') registerAppUpdateAction(checkOrApplyUpdate)
  if (!otaEnabled || checksStarted) return
  checksStarted = true
  onPullToRefresh(() => {
    if (Date.now() - lastBackgroundCheckAt >= PULL_REFRESH_COOLDOWN_MS)
      void checkForUpdateInBackground()
  })

  const checkIfDue = () => {
    if (Date.now() - lastBackgroundCheckAt >= CHECK_INTERVAL_MS)
      void checkForUpdateInBackground()
  }
  const followAppState = (state: AppStateStatus) => {
    if (state !== 'active') return
    checkIfDue()
  }

  void Promise.race([launchRead, wait(LAUNCH_READ_TIMEOUT_MS)])
    .then(() => wait(STARTUP_DELAY_MS))
    .then(() => {
      AppState.addEventListener('change', followAppState)
      followAppState(AppState.currentState)
    })
}

export async function downloadSelectedUpdate(): Promise<boolean> {
  downloadingSelected = true
  try {
    await backgroundCheck
    const update = pendingUpdate ?? (await checkHotUpdate())
    pendingUpdate = null
    if (update && !(await update.updateBundle()))
      throw new Error('Could not prepare update')

    await notePreparedUpdate()
    return useAppUpdate.getState().bundleId !== null
  } finally {
    downloadingSelected = false
  }
}

export async function applyPendingUpdate() {
  analytics.capture('pending_update_applied')

  await analytics.flush()
  await reloadApp()
}

export { hotUpdater }

export async function checkOrApplyUpdate(): Promise<UpdateCheckOutcome> {
  if (effectiveAppUpdateStatus(useAppUpdate.getState()) === 'ready') {
    await applyPendingUpdate()
    return 'applied'
  }
  if (checking || downloadingSelected) return 'busy'
  if (!otaEnabled) {
    toast.info(i18n.t('updatesUnavailable'), { key: UPDATE_TOAST_KEY })
    return 'unavailable'
  }
  if (isKnownOffline()) {
    showOfflineToast()
    return 'offline'
  }

  checking = true
  useAppUpdate.setState({ status: 'checking' })
  toast.info(i18n.t('update_checking'), {
    key: UPDATE_TOAST_KEY,
    durationMs: CHECKING_TOAST_MS,
  })

  try {
    await backgroundCheck
    const update = await checkHotUpdate()
    if (update?.transitionKind === 'ADOPT_RELEASE') {
      if (!(await update.updateBundle()))
        throw new Error('Could not adopt update')
    } else if (update) {
      downloadingSelected = true
      useAppUpdate.setState({ status: 'downloading' })
      toast.info(i18n.t('update_downloading'), {
        key: UPDATE_TOAST_KEY,
        durationMs: DOWNLOADING_TOAST_MS,
      })
      try {
        if (!(await update.updateBundle()))
          throw new Error('Could not prepare update')
        await notePreparedUpdate()
      } finally {
        downloadingSelected = false
      }
      if (useAppUpdate.getState().bundleId === null) {
        useAppUpdate.setState({ status: 'ready' })
      }
      showReadyToast()
      return 'available'
    }

    if (await hasPreparedUpdate()) {
      await notePreparedUpdate()
      showReadyToast()
      return 'available'
    }

    useAppUpdate.setState({ status: 'idle' })
    toast.info(i18n.t('noUpdateAvailable'), { key: UPDATE_TOAST_KEY })
    return 'up_to_date'
  } catch (error) {
    const stillReady = useAppUpdate.getState().bundleId !== null
    useAppUpdate.setState({ status: stillReady ? 'ready' : 'idle' })
    if (isConnectivityError(error)) {
      showOfflineToast()
      return 'offline'
    }
    const storeMessage = i18n.t(
      Platform.select<TranslationKey>({
        android: 'updateViaTheStoreAndroid',
        default: 'updateViaTheStore',
      })
    )
    toast.error(i18n.t('update_error'), {
      key: UPDATE_TOAST_KEY,
      message: storeMessage,
    })
    errorTracking.captureException(error)
    return 'failed'
  } finally {
    checking = false
  }
}

export const fetchUpdate = checkOrApplyUpdate

if (Platform.OS !== 'web') {
  registerAppUpdateAction(checkOrApplyUpdate)
}
