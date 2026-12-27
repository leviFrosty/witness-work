import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncStatus } from '@/lib/syncTransport/server/syncClient'

type Deferred<T = void> = {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const mocks = vi.hoisted(() => ({
  readyPromise: Promise.resolve(),
  fetchSyncStatus: vi.fn<() => Promise<SyncStatus | null>>(),
  ensureRevenueCatLinked: vi.fn<() => Promise<void>>(),
  accountListeners: new Set<
    (change: 'session_opened' | 'key_changed') => void
  >(),
  liveInstances: [] as Array<{
    start: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
    reconnect: ReturnType<typeof vi.fn>
    ping: ReturnType<typeof vi.fn>
  }>,
}))

vi.mock('react-native', () => ({
  Platform: {
    OS: 'ios',
    select(specifics: Record<string, unknown>) {
      return this.OS in specifics ? specifics[this.OS] : specifics.default
    },
  },
  AppState: {
    currentState: 'active',
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}))
vi.mock('expo-device', () => ({
  DeviceType: { PHONE: 1, TABLET: 2 },
  deviceType: 1,
  modelName: 'iPhone',
  osName: 'iOS',
}))
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.0.0' } },
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US' }],
}))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('expo-crypto', () => ({ getRandomBytes: vi.fn() }))
vi.mock('../../../modules/buddies-keychain', () => ({
  peekRootSeed: async () => 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
}))
vi.mock('@/lib/accountKey', () => ({
  deviceAccountKey: {
    peek: async () => 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
  },
}))
vi.mock('@/lib/serverAccount', () => ({
  accountSessions: {
    ready: () => mocks.readyPromise,
    snapshot: () => ({ accountId: 'acct-family' }),
    ensure: async () => {},
  },
  bearerOptions: () => ({}),
  onAccountChange: (
    listener: (change: 'session_opened' | 'key_changed') => void
  ) => {
    mocks.accountListeners.add(listener)
    return () => {
      mocks.accountListeners.delete(listener)
    }
  },
  peekAccountKey: async () => new Uint8Array(32).fill(1),
  olderAccountKeys: async () => [],
  olderPhotoKeys: async () => [],
  serverAccount: { connect: vi.fn() },
}))
vi.mock('@/lib/serverAccount/revenueCatLinkRuntime', () => ({
  ensureRevenueCatLinked: () => mocks.ensureRevenueCatLinked(),
}))
vi.mock('@/lib/syncTransport/server/syncClient', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/syncTransport/server/syncClient')
  >()),
  fetchSyncStatus: () => mocks.fetchSyncStatus(),
}))
vi.mock('@/features/buddies/lib/liveInbox', () => ({
  createLiveInbox: () => {
    const instance = {
      start: vi.fn(),
      stop: vi.fn(),
      reconnect: vi.fn(),
      ping: vi.fn(),
    }
    mocks.liveInstances.push(instance)
    return instance
  },
}))
vi.mock('../../../modules/icloud-bridge', () => ({}))
vi.mock('@/lib/account', () => ({
  reclaimAccountFile: vi.fn(),
  clearAdoptedAccountId: vi.fn(),
}))
vi.mock('@/lib/installId', () => ({
  getOrCreateInstallId: () => 'install-phone',
  androidDeviceInstallId: () => 'install-phone',
}))
vi.mock('@/lib/analytics', () => ({ analytics: { capture: vi.fn() } }))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: {
    captureException: vi.fn(),
    captureMessage: vi.fn(),
    addBreadcrumb: vi.fn(),
  },
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock('@/lib/syncTransport/server/slotStore', () => ({
  slotStore: undefined,
}))
vi.mock('@/lib/syncTransport/server/changeStore', () => ({
  changeStore: undefined,
}))

const okStatus: SyncStatus = {
  enabled: true,
  entitled: true,
  entitlement: 'supporter',
  supporter: true,
  supporterCheckFailed: false,
  photos: true,
  requestedAt: null,
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

async function load() {
  vi.resetModules()
  const cloudSync = await import('@/app/sync/cloudSync')
  const { usePreferences } = await import('@/stores/preferences')
  const { useSupporter } = await import('@/features/supporter/stores/supporter')
  cloudSync.registerCloudSync()
  usePreferences.setState({
    syncProvider: 'cloud',
    iCloudSyncEnabled: true,
  })
  return { ...cloudSync, usePreferences, useSupporter }
}

beforeEach(() => {
  vi.stubGlobal('__DEV__', true)
  mocks.readyPromise = Promise.resolve()
  mocks.fetchSyncStatus.mockReset().mockResolvedValue(okStatus)
  mocks.ensureRevenueCatLinked.mockReset().mockResolvedValue(undefined)
  mocks.accountListeners.clear()
  mocks.liveInstances = []
})

describe('installCloudSyncRuntime cleanup', () => {
  it('does not start the orphaned live socket when accountSessions.ready resolves after teardown', async () => {
    const ready = deferred()
    mocks.readyPromise = ready.promise
    const { installCloudSyncRuntime } = await load()

    const stop = installCloudSyncRuntime(() => true)
    const live = mocks.liveInstances[0]
    expect(live.start).toHaveBeenCalledTimes(1)

    stop()
    expect(live.stop).toHaveBeenCalledTimes(1)
    live.start.mockClear()

    ready.resolve()
    await flushMicrotasks()

    expect(live.start).not.toHaveBeenCalled()
    expect(mocks.fetchSyncStatus).not.toHaveBeenCalled()
  })

  it('does not start the orphaned live socket when automatic status refresh resolves after teardown', async () => {
    const statusRequest = deferred<SyncStatus | null>()
    mocks.fetchSyncStatus.mockReturnValue(statusRequest.promise)
    const { installCloudSyncRuntime } = await load()

    const stop = installCloudSyncRuntime(() => true)
    const live = mocks.liveInstances[0]
    await flushMicrotasks()
    expect(mocks.fetchSyncStatus).toHaveBeenCalledTimes(1)

    stop()
    live.start.mockClear()

    statusRequest.resolve(okStatus)
    await flushMicrotasks()

    expect(live.start).not.toHaveBeenCalled()
  })

  it('does not start the orphaned live socket when an account change refresh resolves after teardown', async () => {
    const { installCloudSyncRuntime } = await load()

    const stop = installCloudSyncRuntime(() => true)
    const live = mocks.liveInstances[0]
    await flushMicrotasks()

    const statusRequest = deferred<SyncStatus | null>()
    mocks.fetchSyncStatus.mockReturnValue(statusRequest.promise)
    for (const listener of mocks.accountListeners) listener('session_opened')
    await flushMicrotasks()

    stop()
    live.start.mockClear()

    statusRequest.resolve(okStatus)
    await flushMicrotasks()

    expect(live.start).not.toHaveBeenCalled()
  })

  it('does not refresh status when RevenueCat linking finishes after teardown', async () => {
    const link = deferred()
    mocks.ensureRevenueCatLinked.mockReturnValue(link.promise)
    const { installCloudSyncRuntime, useSupporter } = await load()

    const stop = installCloudSyncRuntime(() => false)
    await flushMicrotasks()
    mocks.fetchSyncStatus.mockClear()

    useSupporter.getState().setSupporter(true)
    stop()

    link.resolve()
    await flushMicrotasks()

    expect(mocks.fetchSyncStatus).not.toHaveBeenCalled()
  })

  it('treats duplicate cleanup calls as no-ops so a remounted runtime stays installed', async () => {
    const { installCloudSyncRuntime } = await load()

    const stopFirst = installCloudSyncRuntime(() => true)
    stopFirst()

    const stopSecond = installCloudSyncRuntime(() => true)
    expect(mocks.liveInstances).toHaveLength(2)

    stopFirst()

    const stopDuplicate = installCloudSyncRuntime(() => true)
    expect(mocks.liveInstances).toHaveLength(2)

    stopDuplicate()
    stopSecond()
  })
})
