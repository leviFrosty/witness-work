import { afterEach, expect, it, vi } from 'vitest'
import { continueOffline, restoreLocalOnly } from './localOnlyStorage'
import { isLocalOnly, useLocalOnly } from './localOnly'
import { createAppConfigCheck, useUpdateRequired } from './updateRequired'
import { getOnline, simulateOffline } from '@/lib/http/online'
import { request } from '@/lib/http/request'

const runtime = vi.hoisted(() => ({
  config: { version: '1.2.0' },
  saved: new Map<string, string>(),
}))
vi.mock('expo-constants', () => ({ default: { expoConfig: runtime.config } }))
vi.mock('react-native-mmkv', () => ({
  MMKV: class {
    set = runtime.saved.set.bind(runtime.saved)
    getString = runtime.saved.get.bind(runtime.saved)
    delete = runtime.saved.delete.bind(runtime.saved)
  },
}))
vi.mock('expo-network', () => ({
  addNetworkStateListener: vi.fn(),
  getNetworkStateAsync: async () => ({ isConnected: true }),
}))
vi.mock('@/lib/perf', () => ({ perf: { count: vi.fn() } }))

const restriction = {
  source: 'config',
  currentVersion: '1.2.0',
  minVersion: '1.4.0',
} as const

function restart(version: string) {
  runtime.config.version = version
  useLocalOnly.setState({ restriction: null })
  useUpdateRequired.setState({ required: null })
  restoreLocalOnly()
}

afterEach(() => {
  runtime.saved.clear()
  restart('1.2.0')
})

it('persists the opt-in across launches and insufficient upgrades', () => {
  useUpdateRequired.setState({ required: restriction })
  expect(isLocalOnly()).toBe(false)
  continueOffline(restriction)
  restart('1.2.0')
  expect(useUpdateRequired.getState().required).toEqual(restriction)
  restart('1.3.0')
  expect(isLocalOnly()).toBe(true)
  restart('1.4.0')
  expect(isLocalOnly()).toBe(false)
  expect(runtime.saved.size).toBe(0)
})

it('keeps a 426 with no known floor until a newer version runs', () => {
  continueOffline({ ...restriction, source: 'server', minVersion: null })
  restart('1.2.0')
  expect(isLocalOnly()).toBe(true)
  restart('1.2.1')
  expect(isLocalOnly()).toBe(false)
})

it('blocks forced checks, retries and offline bypasses on a connected device', async () => {
  const fetchImpl = vi.fn()
  const check = createAppConfigCheck({
    fetchConfig: fetchImpl,
    currentVersion: () => '1.2.0',
    now: Date.now,
  })
  continueOffline(restriction)
  simulateOffline(false)
  await check({ force: true })
  expect(getOnline()).toBe(false)
  await expect(
    request({
      url: 'https://api.test',
      timeoutMs: 100,
      ignoreOfflineState: true,
      retry: { retries: 3 },
      fetchImpl,
    })
  ).rejects.toMatchObject({ kind: 'offline' })
  expect(fetchImpl).not.toHaveBeenCalled()
})

it('aborts in-flight requests and ignores late config responses', async () => {
  const check = createAppConfigCheck({
    fetchConfig: async () => ({ minAppVersion: null }),
    currentVersion: () => '1.2.0',
    now: Date.now,
  })
  const pending = check()
  const aborted = vi.fn()
  const response = request({
    url: 'https://api.test',
    timeoutMs: 500,
    fetchImpl: (_, options) =>
      new Promise<Response>((_, reject) => {
        options?.signal?.addEventListener('abort', () => {
          aborted()
          reject(new Error('aborted'))
        })
      }),
  })
  continueOffline(restriction)
  await expect(response).rejects.toMatchObject({ kind: 'offline' })
  await pending
  expect(aborted).toHaveBeenCalledOnce()
  expect(useUpdateRequired.getState().required).toEqual(restriction)
})
