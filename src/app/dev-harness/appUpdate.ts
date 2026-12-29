import apis from '@/constants/apis'
import { useLocalOnly } from '@/lib/appUpdate/localOnly'
import { mmkvStorage } from '@/stores/mmkv'
import { checkAppConfig, useUpdateRequired } from '@/lib/appUpdate'
import { nativeApplicationVersion } from 'expo-application'
import { useStoreUpdate } from '@/stores/storeUpdate'
import {
  checkOrApplyUpdate,
  presentUpdateResult,
  UPDATE_TOAST_KEY,
} from '@/features/updates/lib/updates'
import {
  registerAppUpdateAction,
  resetAppUpdateState,
  useAppUpdate,
} from '@/stores/appUpdate'
import { toast } from '@/stores/toasts'
import i18n from '@/lib/locales'

type Logged = { at: number; method: string; path: string; status: number }

let realFetch: typeof fetch | null = null
let floor: string | null | undefined
let refusing: string | null = null
let log: Logged[] = []
let previewing = false

type UpdateScenario =
  | 'reminder'
  | 'available'
  | 'both'
  | 'ready'
  | 'current'
  | 'failed'
  | 'partial'
  | 'checking'
  | 'downloading'
  | 'offline'

function previewUpdate(scenario: UpdateScenario) {
  previewing = true
  resetAppUpdateState()
  toast.dismissKey(UPDATE_TOAST_KEY)
  const release = {
    kind: 'available' as const,
    installed: nativeApplicationVersion ?? '1.52.2',
    version: '1.53.0',
    releasedAt: Date.now() - 4 * 86_400_000,
  }
  useStoreUpdate.setState({
    reminder: scenario === 'reminder' ? release : null,
    result: null,
  })
  registerAppUpdateAction(async () =>
    previewUpdate(scenario === 'failed' ? 'current' : 'available')
  )
  if (scenario === 'reminder') return 'ok'
  if (
    scenario === 'checking' ||
    scenario === 'downloading' ||
    scenario === 'offline'
  ) {
    if (scenario !== 'offline') useAppUpdate.setState({ status: scenario })
    toast.info(
      i18n.t(
        scenario === 'offline'
          ? 'common_offlineTitle'
          : scenario === 'checking'
            ? 'update_checking'
            : 'update_downloading'
      ),
      {
        key: UPDATE_TOAST_KEY,
        durationMs: 30000,
        message: scenario === 'offline' ? i18n.t('update_offline') : undefined,
      }
    )
    return 'ok'
  }
  const ready = ['ready', 'partial', 'both'].includes(scenario)
  return presentUpdateResult(
    scenario === 'available' || scenario === 'both'
      ? release
      : {
          kind:
            scenario === 'failed' || scenario === 'partial'
              ? 'failed'
              : 'current',
        },
    ready
  )
}

const apiOrigin = () => new URL(apis.appConfig).origin

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function install() {
  if (realFetch) return
  const real = (realFetch = globalThis.fetch)
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    if (!url.startsWith(apiOrigin())) return real(input, init)
    const path = url.slice(apiOrigin().length)
    const method = init?.method ?? 'GET'
    let response: Response
    if (floor !== undefined && url.startsWith(apis.appConfig)) {
      const config = (await (await real(input, init)).json()) as object
      response = jsonResponse(200, { ...config, minAppVersion: floor })
    } else if (refusing !== null && path.includes(refusing)) {
      response = jsonResponse(426, {
        ok: false,
        error: 'upgrade_required',
        message: 'Update WitnessWork (verify harness)',
      })
    } else {
      response = await real(input, init)
    }
    log.push({ at: Date.now(), method, path, status: response.status })
    if (log.length > 500) log = log.slice(-500)
    return response
  }
}

export const appUpdateHarness = {
  previewUpdate,
  minAppVersion: (version: string | null) => {
    install()
    floor = version
    void checkAppConfig({ force: true })
    return 'started'
  },

  upgradeRequired: (path: string) => {
    install()
    refusing = path
    return 'ok'
  },

  requests: (since = 0) => log.filter((entry) => entry.at >= since),

  clear: () => {
    if (useLocalOnly.getState().restriction) {
      mmkvStorage.delete('offlineUntilUpdate')
      useLocalOnly.setState({ restriction: null })
      useUpdateRequired.setState({ required: null })
    }
    if (previewing) {
      registerAppUpdateAction(checkOrApplyUpdate)
      resetAppUpdateState()
      useStoreUpdate.setState({ reminder: null, result: null })
      toast.dismissKey(UPDATE_TOAST_KEY)
      previewing = false
    }
    if (realFetch) globalThis.fetch = realFetch
    realFetch = null
    floor = undefined
    refusing = null
    log = []
    return 'ok'
  },
  state: () => ({
    required: useUpdateRequired.getState().required,
    floor: floor ?? null,
    refusing,
  }),
}
