import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  enabled: true,
  platform: 'ios',
  check: vi.fn(),
  store: vi.fn(),
  storeBuild: false,
  capture: vi.fn(),
  captureException: vi.fn(),
  knownOffline: false,
  prepared: false,
  calls: [] as string[],
  appState: 'active',
  appStateListeners: [] as ((state: string) => void)[],
  launchRead: Promise.resolve(),
}))
vi.mock('@/lib/appUpdate/storeRelease', () => ({
  storeBuild: () => runtime.storeBuild,
  checkStoreRelease: runtime.store,
  shouldRemind: () => true,
}))
vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return runtime.appState
    },
    addEventListener(_: string, listener: (state: string) => void) {
      runtime.appStateListeners.push(listener)
      return { remove: vi.fn() }
    },
  },
  Platform: {
    get OS() {
      return runtime.platform
    },
    select(specifics: Record<string, unknown>) {
      return this.OS in specifics ? specifics[this.OS] : specifics.default
    },
  },
}))
vi.mock('@/lib/hotUpdater', () => ({
  get otaEnabled() {
    return runtime.enabled && !__DEV__
  },
  get launchRead() {
    return runtime.launchRead
  },
  checkHotUpdate: runtime.check,
  hasPreparedUpdate: async () => runtime.prepared,
  preparedUpdateId: async () => (runtime.prepared ? 'staged' : null),
  reloadApp: async () => {
    runtime.calls.push('reload')
  },
  hotUpdater: { reload: vi.fn() },
}))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/lib/analytics', () => ({
  analytics: {
    capture: runtime.capture,
    flush: async () => {
      runtime.calls.push('flush')
    },
  },
}))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: runtime.captureException },
}))
vi.mock('@/lib/http/online', () => ({
  isKnownOffline: () => runtime.knownOffline,
}))

import { resetAppUpdateState, useAppUpdate } from '@/stores/appUpdate'
import { useStoreUpdate } from '@/stores/storeUpdate'
import { resetToasts, useToasts } from '@/stores/toasts'
import {
  applyPendingUpdate,
  checkForUpdateInBackground,
  checkOrApplyUpdate,
  UPDATE_TOAST_KEY,
} from './updates'

const latestToast = () =>
  useToasts.getState().toasts.find((item) => item.key === UPDATE_TOAST_KEY)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('__DEV__', false)
  runtime.enabled = true
  runtime.storeBuild = false
  runtime.store.mockResolvedValue({ kind: 'disabled' })
  useStoreUpdate.setState({ result: null, reminder: null })
  runtime.platform = 'ios'
  runtime.knownOffline = false
  runtime.prepared = false
  runtime.calls = []
  runtime.check.mockResolvedValue(null)
  resetAppUpdateState()
  resetToasts()
})

describe('App Store checks', () => {
  const release = {
    kind: 'available',
    version: '1.53.0',
    installed: '1.52.2',
    releasedAt: 1,
  }
  beforeEach(() => {
    runtime.storeBuild = true
    runtime.store.mockResolvedValue(release)
  })

  it('offers the store even when a bundle is staged without restarting', async () => {
    useAppUpdate.setState({ status: 'ready', bundleId: 'staged' })
    expect(await checkOrApplyUpdate()).toBe('available')
    expect(runtime.store).toHaveBeenCalledWith(true)
    expect(runtime.check).not.toHaveBeenCalled()
    expect(useStoreUpdate.getState().result).toEqual({
      store: release,
      ready: true,
    })
    expect(latestToast()).toBeUndefined()
  })

  it('offers both options after an inline download', async () => {
    runtime.check.mockResolvedValue({ updateBundle: async () => true })
    expect(await checkOrApplyUpdate()).toBe('available')
    expect(useStoreUpdate.getState().result).toEqual({
      store: release,
      ready: true,
    })
  })

  it('still offers a store release if the in-app check fails', async () => {
    runtime.check.mockRejectedValue(new Error('OTA failure'))
    expect(await checkOrApplyUpdate()).toBe('available')
    expect(useStoreUpdate.getState().result).toEqual({
      store: release,
      ready: false,
    })
  })

  it('never claims to be current when the store is unreachable', async () => {
    runtime.store.mockResolvedValue({ kind: 'failed' })
    expect(await checkOrApplyUpdate()).toBe('failed')
    expect(useStoreUpdate.getState().result?.store.kind).toBe('failed')
    runtime.prepared = true
    expect(await checkOrApplyUpdate()).toBe('available')
    expect(useStoreUpdate.getState().result?.ready).toBe(true)
  })
})

it('downloads an available update inline, marks it ready, and shows a restart toast', async () => {
  const seenStates: string[] = []
  const unsub = useAppUpdate.subscribe((state) => seenStates.push(state.status))
  const updateBundle = vi.fn().mockImplementation(async () => {
    runtime.prepared = true
    return true
  })
  runtime.check.mockResolvedValue({ id: 'test-update', updateBundle })

  expect(await checkOrApplyUpdate()).toBe('available')
  unsub()

  expect(runtime.check).toHaveBeenCalledOnce()
  expect(updateBundle).toHaveBeenCalledOnce()
  expect(seenStates).toEqual(['checking', 'downloading', 'ready'])
  expect(useAppUpdate.getState()).toEqual({
    status: 'ready',
    bundleId: 'staged',
  })
  expect(latestToast()).toMatchObject({
    intent: 'success',
    title: 'pendingUpdateCard_title',
    message: 'pendingUpdateCard_body',
    action: { label: 'pendingUpdateCard_cta' },
  })
  expect(runtime.capture).not.toHaveBeenCalled()
})

it('restarts immediately when the single button is pressed while an update is ready', async () => {
  useAppUpdate.setState({ status: 'ready', bundleId: 'staged' })
  runtime.capture.mockImplementation((event: string) =>
    runtime.calls.push(event)
  )

  expect(await checkOrApplyUpdate()).toBe('applied')
  expect(runtime.check).not.toHaveBeenCalled()
  expect(runtime.calls).toEqual(['pending_update_applied', 'flush', 'reload'])
})

it('reports up-to-date with a non-blocking toast', async () => {
  expect(await checkOrApplyUpdate()).toBe('up_to_date')
  expect(useAppUpdate.getState().status).toBe('idle')
  expect(latestToast()).toMatchObject({
    intent: 'info',
    title: 'noUpdateAvailable',
  })
})

it.each(['development', 'disabled'])(
  'avoids unsupported checks in a %s build',
  async (build) => {
    vi.stubGlobal('__DEV__', build === 'development')
    runtime.enabled = build !== 'disabled'
    expect(await checkOrApplyUpdate()).toBe('unavailable')
    expect(runtime.check).not.toHaveBeenCalled()
    expect(latestToast()).toMatchObject({
      intent: 'info',
      title: 'updatesUnavailable',
    })
  }
)

it('prevents simultaneous checks from the profile menu and menu bar', async () => {
  let finish: (value: null) => void = () => {}
  runtime.check.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  const pending = checkOrApplyUpdate()
  expect(useAppUpdate.getState().status).toBe('checking')
  expect(await checkOrApplyUpdate()).toBe('busy')
  expect(runtime.check).toHaveBeenCalledOnce()
  finish(null)
  await pending
  expect(useAppUpdate.getState().status).toBe('idle')
  expect(await checkOrApplyUpdate()).toBe('up_to_date')
})

it.each(['ios', 'android'])(
  'handles failures with %s store copy and bounded analytics',
  async (platform) => {
    runtime.platform = platform
    const error = new Error('private network details')
    runtime.check.mockRejectedValue(error)
    expect(await checkOrApplyUpdate()).toBe('failed')
    expect(useAppUpdate.getState().status).toBe('idle')
    expect(latestToast()).toMatchObject({
      intent: 'error',
      title: 'update_error',
      message:
        platform === 'android'
          ? 'updateViaTheStoreAndroid'
          : 'updateViaTheStore',
    })
    expect(runtime.capture).not.toHaveBeenCalled()
    expect(runtime.captureException).toHaveBeenCalledWith(error)
  }
)

it('tells an offline user to connect instead of updating through the store', async () => {
  runtime.check.mockRejectedValue(
    new Error('The Internet connection appears to be offline.')
  )
  expect(await checkOrApplyUpdate()).toBe('offline')
  expect(latestToast()).toMatchObject({
    intent: 'info',
    title: 'common_offlineTitle',
    message: 'update_offline',
  })
  expect(runtime.captureException).not.toHaveBeenCalled()
})

it('skips the check when the OS already reports no connection', async () => {
  runtime.knownOffline = true
  expect(await checkOrApplyUpdate()).toBe('offline')
  expect(runtime.check).not.toHaveBeenCalled()
})

it('surfaces an already staged startup update as ready instead of saying up to date', async () => {
  runtime.prepared = true
  expect(await checkOrApplyUpdate()).toBe('available')
  expect(useAppUpdate.getState()).toEqual({
    status: 'ready',
    bundleId: 'staged',
  })
  expect(latestToast()).toMatchObject({
    intent: 'success',
    title: 'pendingUpdateCard_title',
  })
})

it('adopts metadata for the running artifact without requesting a restart', async () => {
  const updateBundle = vi.fn().mockResolvedValue(true)
  runtime.check.mockResolvedValue({
    transitionKind: 'ADOPT_RELEASE',
    updateBundle,
  })
  expect(await checkOrApplyUpdate()).toBe('up_to_date')
  expect(updateBundle).toHaveBeenCalledOnce()
  expect(useAppUpdate.getState().status).toBe('idle')
})

it('lists an update a background check downloaded in the tray and app update store', async () => {
  const updateBundle = vi.fn().mockImplementation(async () => {
    runtime.prepared = true
    return true
  })
  runtime.check.mockResolvedValue({ transitionKind: 'INSTALL', updateBundle })
  await checkForUpdateInBackground()
  expect(updateBundle).toHaveBeenCalledOnce()
  expect(useAppUpdate.getState().bundleId).toBe('staged')
  expect(useAppUpdate.getState().status).toBe('ready')
})

it('keeps an update downloadSelectedUpdate prepared in the tray', async () => {
  runtime.prepared = true
  runtime.check.mockResolvedValue({ updateBundle: async () => true })
  const { downloadSelectedUpdate } = await import('./updates')
  expect(await downloadSelectedUpdate()).toBe(true)
  expect(useAppUpdate.getState().bundleId).toBe('staged')
})

it('sends Update Now before the restart can drop it', async () => {
  runtime.capture.mockImplementation((event: string) =>
    runtime.calls.push(event)
  )
  await applyPendingUpdate()
  expect(runtime.calls).toEqual(['pending_update_applied', 'flush', 'reload'])
})

it('skips a background check while offline or while an update downloads', async () => {
  runtime.knownOffline = true
  await checkForUpdateInBackground()
  expect(runtime.check).not.toHaveBeenCalled()
  runtime.knownOffline = false

  let finish: (value: boolean) => void = () => {}
  const updateBundle = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve
      })
  )
  runtime.check.mockResolvedValueOnce({ updateBundle })
  const { downloadSelectedUpdate } = await import('./updates')
  const download = downloadSelectedUpdate()
  await vi.waitFor(() => expect(updateBundle).toHaveBeenCalledOnce())
  await checkForUpdateInBackground()
  expect(runtime.check).toHaveBeenCalledOnce()
  finish(true)
  await download
})

it('shares one background check between callers', async () => {
  let finish: (value: null) => void = () => {}
  runtime.check.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    })
  )
  const first = checkForUpdateInBackground()
  const second = checkForUpdateInBackground()
  finish(null)
  await Promise.all([first, second])
  expect(runtime.check).toHaveBeenCalledOnce()
})

describe('background check failures', () => {
  beforeEach(() => vi.resetModules())

  it('stay silent and report once per run', async () => {
    const { checkForUpdateInBackground: check } = await import('./updates')
    runtime.check.mockRejectedValue(new Error('stale catalog'))
    await check()
    await check()
    expect(runtime.check).toHaveBeenCalledTimes(2)
    expect(runtime.captureException).toHaveBeenCalledOnce()
    expect(latestToast()).toBeUndefined()
  })

  it('never report a lost connection', async () => {
    const { checkForUpdateInBackground: check } = await import('./updates')
    runtime.check.mockRejectedValue(
      new Error('The Internet connection appears to be offline.')
    )
    await check()
    expect(runtime.captureException).not.toHaveBeenCalled()
  })
})

describe('startUpdateChecks', () => {
  const MINUTE = 60_000
  const changeAppState = (state: string) => {
    runtime.appState = state
    runtime.appStateListeners.forEach((listener) => listener(state))
  }
  const startChecks = async () => {
    vi.resetModules()
    const { startUpdateChecks } = await import('./updates')
    startUpdateChecks()
    return startUpdateChecks
  }

  beforeEach(() => {
    vi.useFakeTimers()
    runtime.appState = 'active'
    runtime.appStateListeners = []
    runtime.launchRead = Promise.resolve()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('checks once the launch is confirmed, not before', async () => {
    let confirmLaunch = () => {}
    runtime.launchRead = new Promise((resolve) => {
      confirmLaunch = resolve
    })
    const start = await startChecks()
    start()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(runtime.check).not.toHaveBeenCalled()
    confirmLaunch()
    await vi.advanceTimersByTimeAsync(2_999)
    expect(runtime.check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(runtime.check).toHaveBeenCalledOnce()
  })

  it('still checks when the launch is never confirmed', async () => {
    runtime.launchRead = new Promise(() => {})
    await startChecks()
    await vi.advanceTimersByTimeAsync(13_000)
    expect(runtime.check).toHaveBeenCalledOnce()
  })

  it('does not poll on a foreground interval after the startup check', async () => {
    await startChecks()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(runtime.check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(12 * 60 * MINUTE)
    expect(runtime.check).toHaveBeenCalledTimes(1)
  })

  it('checks on return to the foreground once 6 hours have elapsed', async () => {
    await startChecks()
    await vi.advanceTimersByTimeAsync(3_000)
    changeAppState('background')
    await vi.advanceTimersByTimeAsync(6 * 60 * MINUTE)
    expect(runtime.check).toHaveBeenCalledTimes(1)
    changeAppState('active')
    await vi.advanceTimersByTimeAsync(0)
    expect(runtime.check).toHaveBeenCalledTimes(2)
  })

  it('does not check on a quick return to the app', async () => {
    await startChecks()
    await vi.advanceTimersByTimeAsync(3_000)
    changeAppState('background')
    await vi.advanceTimersByTimeAsync(MINUTE)
    changeAppState('active')
    await vi.advanceTimersByTimeAsync(0)
    expect(runtime.check).toHaveBeenCalledTimes(1)
  })

  it('waits for the app to open after a launch in the background', async () => {
    runtime.appState = 'background'
    await startChecks()
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(runtime.check).not.toHaveBeenCalled()
    changeAppState('active')
    await vi.advanceTimersByTimeAsync(0)
    expect(runtime.check).toHaveBeenCalledOnce()
  })

  it('does nothing in a build without OTA', async () => {
    runtime.enabled = false
    await startChecks()
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(runtime.check).not.toHaveBeenCalled()
    expect(runtime.appStateListeners).toEqual([])
  })
})
