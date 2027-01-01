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
import {
  checkStoreRelease,
  shouldRemind,
  storeBuild,
  type StoreCheck,
} from '@/lib/appUpdate/storeRelease'
import { useStoreUpdate } from '@/stores/storeUpdate'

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
let backgroundCheck: Promise<void> | undefined
let lastBackgroundCheckAt = 0
let reportedBackgroundFailure = false
let checksStarted = false
let storeCheck: Promise<StoreCheck> | undefined

function readStore(manual: boolean) {
  if (storeCheck && !manual) return storeCheck
  const pending = checkStoreRelease(manual)
    .then((store) => {
      if (storeCheck === pending && store.kind !== 'failed') {
        useStoreUpdate.setState({
          reminder:
            store.kind === 'available' && shouldRemind(store) ? store : null,
        })
      }
      return store
    })
    .finally(() => {
      if (storeCheck === pending) storeCheck = undefined
    })
  storeCheck = pending
  return pending
}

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
  if (!otaEnabled || checksStarted) return
  checksStarted = true
  onPullToRefresh(() => {
    if (Date.now() - lastBackgroundCheckAt >= PULL_REFRESH_COOLDOWN_MS)
      void checkForUpdateInBackground()
  })

  const checkIfDue = () => {
    if (!checking && !isKnownOffline() && storeBuild()) void readStore(false)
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
    const update = await checkHotUpdate()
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

async function prepareUpdate() {
  if (backgroundCheck) await backgroundCheck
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
    if (useAppUpdate.getState().bundleId === null)
      useAppUpdate.setState({ status: 'ready' })
    return true
  }
  if (await hasPreparedUpdate()) {
    await notePreparedUpdate()
    return true
  }
  return false
}

export function presentUpdateResult(
  store: StoreCheck,
  ready: boolean
): UpdateCheckOutcome {
  const status = ready ? 'ready' : 'idle'
  if (useAppUpdate.getState().status !== status)
    useAppUpdate.setState({ status })
  if (store.kind === 'disabled') {
    if (ready) showReadyToast()
    else toast.info(i18n.t('noUpdateAvailable'), { key: UPDATE_TOAST_KEY })
  } else {
    toast.dismissKey(UPDATE_TOAST_KEY)
    analytics.capture(
      Platform.select({
        android: 'android_update_checked',
        default: 'ios_update_checked',
      } as const),
      {
        result: store.kind,
        in_app_ready: ready,
      }
    )
    useStoreUpdate.setState({ result: { store, ready } })
  }
  if (ready || store.kind === 'available') return 'available'
  return store.kind === 'failed' ? 'failed' : 'up_to_date'
}

export async function checkOrApplyUpdate(): Promise<UpdateCheckOutcome> {
  if (checking || downloadingSelected) return 'busy'
  const ready = effectiveAppUpdateStatus(useAppUpdate.getState()) === 'ready'
  if (ready && !storeBuild()) {
    await applyPendingUpdate()
    return 'applied'
  }
  if (!otaEnabled) {
    toast.info(i18n.t('updatesUnavailable'), { key: UPDATE_TOAST_KEY })
    return 'unavailable'
  }
  if (isKnownOffline()) {
    if (ready) return presentUpdateResult({ kind: 'failed' }, true)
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
    const [store, patch] = await Promise.all([
      readStore(true),
      ready
        ? { ready: true }
        : prepareUpdate().then(
            (available) => ({ ready: available }),
            (error: unknown) => ({ error })
          ),
    ])
    if ('error' in patch) {
      if (store.kind !== 'available') throw patch.error
      if (!isConnectivityError(patch.error))
        errorTracking.captureException(patch.error)
      return presentUpdateResult(store, false)
    }
    return presentUpdateResult(store, patch.ready)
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

if (Platform.OS !== 'web') {
  registerAppUpdateAction(checkOrApplyUpdate)
}
