import { useEffect, useRef } from 'react'
import { useLocalOnly } from '@/lib/appUpdate/localOnly'
import { AppState } from 'react-native'
import { useAfterLaunch } from '@/app/launch/useAfterLaunch'
import { analytics } from '@/lib/analytics'
import { addWindowFocusListener } from '@/lib/appLifecycle'
import { logger } from '@/lib/logger'
import i18n from '@/lib/locales'
import { workerScriptURL } from '@/vendor/web/trustedTypes'
import {
  createUpdateChecks,
  registerWorker,
} from '@/lib/webOffline/serviceWorkerClient'
import {
  createWebUpdateAction,
  type WebUpdateRunner,
} from '@/lib/webOffline/manualUpdateCheck'
import { createUpdateController } from '@/lib/webOffline/updateFlow'
import { registerAppUpdateAction, useAppUpdate } from '@/stores/appUpdate'
import { toast } from '@/stores/toasts'

const PROMPT_MS = 20_000
const PRECACHE_AFTER_LAUNCH_MS = 10_000
const CHUNK_PATH = '/_expo/static/js/web/'
const ASSET_PATH = '/assets/'

async function keepLoadedResources() {
  const seen = new Set<string>()
  for (const entry of performance.getEntriesByType(
    'resource'
  ) as PerformanceResourceTiming[]) {
    if (entry.workerStart > 0) continue
    const url = new URL(entry.name, location.href)
    if (url.origin !== location.origin) continue
    if (
      !url.pathname.startsWith(CHUNK_PATH) &&
      !url.pathname.startsWith(ASSET_PATH)
    )
      continue
    if (seen.has(url.href)) continue
    seen.add(url.href)
    const cached = await caches.match(url.href).catch(() => undefined)
    if (!cached) fetch(url.href).catch(() => undefined)
  }
}

type RegisteredWorker = Awaited<ReturnType<typeof registerWorker>>

function ServiceWorkerUpdates() {
  const registered = useRef<RegisteredWorker | null>(null)
  const hadController = useRef(
    typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      navigator.serviceWorker.controller !== null
  )
  const firstScreen = useAfterLaunch('firstScreen')
  const settled = useAfterLaunch(PRECACHE_AFTER_LAUNCH_MS)
  const precacheDue = hadController.current ? settled : firstScreen
  const precacheDueRef = useRef(precacheDue)

  useEffect(() => {
    precacheDueRef.current = precacheDue
    if (precacheDue) registered.current?.allowPrecache()
  }, [precacheDue])

  useEffect(() => {
    let runner: WebUpdateRunner | null = null
    registerAppUpdateAction(createWebUpdateAction(() => runner))

    if (__DEV__ || !('serviceWorker' in navigator)) {
      return () => registerAppUpdateAction(null)
    }
    let worker: RegisteredWorker | null = null
    let kept = false
    const keep = () => {
      if (kept || hadController.current || !navigator.serviceWorker.controller)
        return
      kept = true
      void keepLoadedResources()
    }
    const controller = createUpdateController({
      skipWaiting: () => worker?.skip() ?? false,
      showPrompt: ({ accept, close }) => {
        analytics.capture('web_update_prompted')
        const id = toast.info(i18n.t('webUpdate_title'), {
          message: i18n.t('webUpdate_message'),
          action: {
            label: i18n.t('webUpdate_reload'),
            onPress: () => {
              analytics.capture('web_update_accepted')
              accept()
            },
          },
          durationMs: PROMPT_MS,
          key: 'webUpdate',
          onClose: close,
        })
        return () => toast.dismiss(id)
      },
      reload: () => window.location.reload(),
      isVisible: () => document.visibilityState === 'visible',
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (timer) => clearTimeout(timer as number),
    })
    const checks = createUpdateChecks(() => void worker?.check(), Date.now)

    const returned = () => {
      checks.due()
      controller.returned()
    }
    registerWorker(navigator.serviceWorker, workerScriptURL(), {
      onWaiting: () => {
        useAppUpdate.setState({ status: 'ready', bundleId: 'web' })
        controller.workerWaiting()
      },
      onControllerChange: () => {
        controller.controllerChanged()
        keep()
      },
      onControlled: keep,
    })
      .then((result) => {
        worker = result
        registered.current = result
        runner = {
          accept: () => {
            analytics.capture('web_update_accepted')
            controller.accept()
          },
          checkForWaiting: () => result.checkForWaiting(),
          offerWaiting: () => {
            controller.workerWaiting()
            controller.returned()
          },
        }
        if (precacheDueRef.current) result.allowPrecache()
      })
      .catch((error) => logger.warn('[webOffline] no service worker', error))
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') returned()
      else controller.hidden()
    })
    const focus = addWindowFocusListener(returned)

    const periodic = setInterval(checks.due, 60_000)
    return () => {
      runner = null
      registerAppUpdateAction(null)
      appState.remove()
      focus.remove()
      clearInterval(periodic)
    }
  }, [])
  return null
}

export default function WebOfflineRuntime() {
  return useLocalOnly((state) => state.restriction) ? null : (
    <ServiceWorkerUpdates />
  )
}
