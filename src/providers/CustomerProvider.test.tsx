import React, { StrictMode, useContext, useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  reconnect: new Set<() => void>(),
  customer: null as unknown,
  context: null as { ready: boolean; unavailable: boolean } | null,
  os: 'ios',
}))

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return runtime.os
    },
  },
}))
vi.mock('react-native-purchases', () => ({
  default: {
    configure: vi.fn(),
    setLogLevel: vi.fn(),
    logIn: vi.fn(async () => {
      throw new Error('The Internet connection appears to be offline.')
    }),
    getCustomerInfo: vi.fn(),
    getAppUserID: vi.fn(async () => 'install-a'),
  },
  LOG_LEVEL: { DEBUG: 'DEBUG' },
}))
vi.mock('@/lib/account', () => ({
  getOrCreateAccountId: () => 'install-a',
  onAccountIdChange: () => () => {},
}))
vi.mock('@/lib/installId', () => ({
  InstallIdUnavailableError: class extends Error {},
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: vi.fn() },
}))
vi.mock('@/lib/serverAccount/revenueCatLinkRuntime', () => ({
  ensureRevenueCatLinked: async () => {},
}))
vi.mock('@/lib/appLifecycle', () => ({
  addForegroundListener: () => ({ remove: () => {} }),
}))
vi.mock('@/lib/http/online', () => ({
  addReconnectListener: (listener: () => void) => {
    runtime.reconnect.add(listener)
    return { remove: () => runtime.reconnect.delete(listener) }
  },
}))

vi.mock('@/lib/purchasesModule', async () => {
  const mod = await import('react-native-purchases')
  return {
    getPurchasesSync: vi.fn(() => mod),
    loadPurchases: vi.fn(() => Promise.resolve(mod)),
  }
})

import * as PurchasesModule from 'react-native-purchases'
import { getPurchasesSync, loadPurchases } from '@/lib/purchasesModule'
import { errorTracking } from '@/lib/errorTracking'
import { CustomerContext } from '@/contexts/customer'
import CustomerProvider from '@/providers/CustomerProvider'

const Purchases = PurchasesModule.default

const supporter = { entitlements: { active: { pro: {} } } }
const lapsed = { entitlements: { active: {} } }

function Reader() {
  const context = useContext(CustomerContext)
  const customer = context?.customer
  useEffect(() => {
    runtime.customer = customer
    runtime.context = context
      ? { ready: context.ready, unavailable: context.unavailable }
      : null
  })
  return null
}

let renderer: ReactTestRenderer | null = null
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getPurchasesSync).mockImplementation(() => PurchasesModule)
  vi.mocked(loadPurchases).mockImplementation(() =>
    Promise.resolve(PurchasesModule)
  )
  vi.stubEnv('EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY', 'appl_test')
  vi.stubGlobal('__DEV__', false)
  runtime.reconnect.clear()
  runtime.customer = null
  runtime.context = null
  runtime.os = 'ios'
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('refreshes the customer when the connection comes back after an offline launch', async () => {
  vi.mocked(Purchases.getCustomerInfo).mockResolvedValueOnce(supporter as never)
  await act(async () => {
    renderer = create(
      <CustomerProvider>
        <Reader />
      </CustomerProvider>
    )
  })
  await settle()
  expect(runtime.customer).toEqual(supporter)
  expect(runtime.reconnect.size).toBe(1)

  vi.mocked(Purchases.getCustomerInfo).mockResolvedValueOnce(lapsed as never)
  await act(async () => runtime.reconnect.forEach((listener) => listener()))
  await settle()

  expect(Purchases.getCustomerInfo).toHaveBeenCalledTimes(2)
  expect(runtime.customer).toEqual(lapsed)
})

it('notes whose cached customer an offline launch shows', async () => {
  vi.mocked(Purchases.getCustomerInfo).mockResolvedValueOnce(supporter as never)
  vi.mocked(Purchases.getAppUserID).mockResolvedValueOnce('phone-0000')
  const { revenueCatIsOwn } = await import('@/lib/revenueCatIdentity')
  await act(async () => {
    renderer = create(
      <CustomerProvider>
        <Reader />
      </CustomerProvider>
    )
  })
  await settle()
  expect(runtime.customer).toEqual(supporter)
  expect(revenueCatIsOwn()).toBe(false)
})

it("doesn't count an offline launch's cached customer when it can't tell whose it is", async () => {
  vi.mocked(Purchases.getCustomerInfo).mockResolvedValueOnce(supporter as never)
  vi.mocked(Purchases.getAppUserID).mockRejectedValueOnce(new Error('offline'))
  const { noteRevenueCatAppUserId, revenueCatIsOwn } = await import(
    '@/lib/revenueCatIdentity'
  )

  noteRevenueCatAppUserId('install-a')
  expect(revenueCatIsOwn()).toBe(true)
  await act(async () => {
    renderer = create(
      <CustomerProvider>
        <Reader />
      </CustomerProvider>
    )
  })
  await settle()
  expect(runtime.customer).toEqual(supporter)
  expect(revenueCatIsOwn()).toBe(false)
})

const mount = async () => {
  await act(async () => {
    renderer = create(
      <CustomerProvider>
        <Reader />
      </CustomerProvider>
    )
  })
  await settle()
}

it("configures the web as the account with RevenueCat Billing's key, keeping nothing in localStorage", async () => {
  runtime.os = 'web'
  vi.stubEnv('EXPO_PUBLIC_REVENUECAT_WEB_API_KEY', 'rcb_sb_test')
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    removeItem: (key: string) => storage.delete(key),
  })
  vi.mocked(Purchases.configure).mockImplementation(() => {
    storage.set('revenuecat_user_id', 'install-a')
  })
  vi.mocked(Purchases.getCustomerInfo).mockResolvedValue(lapsed as never)
  await mount()
  expect(Purchases.configure).toHaveBeenCalledWith({
    apiKey: 'rcb_sb_test',
    appUserID: 'install-a',
  })
  expect(storage.size).toBe(0)
  expect(runtime.context).toEqual({ ready: true, unavailable: false })
})

it('starts Android with the account ID so login needs no anonymous Block Store cleanup', async () => {
  runtime.os = 'android'
  vi.stubEnv('EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY', 'goog_test')
  vi.mocked(Purchases.logIn).mockResolvedValueOnce({
    customerInfo: supporter,
    created: false,
  } as never)
  await mount()
  expect(Purchases.configure).toHaveBeenCalledWith({
    apiKey: 'goog_test',
    appUserID: 'install-a',
  })
  expect(Purchases.logIn).toHaveBeenCalledWith('install-a')
  expect(runtime.customer).toEqual(supporter)
  expect(runtime.context).toEqual({ ready: true, unavailable: false })
})

it('still configures iOS anonymously, then logs in', async () => {
  await mount()
  expect(Purchases.configure).toHaveBeenCalledWith({ apiKey: 'appl_test' })
  expect(Purchases.logIn).toHaveBeenCalledWith('install-a')
})

it('leaves a web build without the key unavailable, without reporting it', async () => {
  runtime.os = 'web'
  vi.stubEnv('EXPO_PUBLIC_REVENUECAT_WEB_API_KEY', '')
  await mount()
  expect(Purchases.configure).not.toHaveBeenCalled()
  expect(errorTracking.captureException).not.toHaveBeenCalled()
  expect(runtime.context).toEqual({ ready: false, unavailable: true })
})

it('initializes RevenueCat on async cold start after a cancelled StrictMode mount', async () => {
  runtime.os = 'web'
  vi.stubEnv('EXPO_PUBLIC_REVENUECAT_WEB_API_KEY', 'rcb_sb_test')
  vi.mocked(getPurchasesSync).mockReturnValue(null)
  vi.mocked(Purchases.getCustomerInfo).mockResolvedValue(lapsed as never)

  let nextFrameId = 1
  const frames = new Map<number, (time: number) => void>()
  const cancelAnimationFrame = vi.fn((id: number) => {
    frames.delete(id)
  })
  const requestAnimationFrame = vi.fn((cb: (time: number) => void) => {
    const id = nextFrameId++
    frames.set(id, cb)
    return id
  })
  vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)

  await act(async () => {
    renderer = create(
      <StrictMode>
        <CustomerProvider>
          <Reader />
        </CustomerProvider>
      </StrictMode>
    )
  })

  expect(requestAnimationFrame).toHaveBeenCalledTimes(2)
  expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
  expect(frames.size).toBe(1)

  await act(async () => {
    for (const cb of [...frames.values()]) cb(0)
  })
  await settle()

  expect(Purchases.configure).toHaveBeenCalledTimes(1)
  expect(Purchases.configure).toHaveBeenCalledWith({
    apiKey: 'rcb_sb_test',
    appUserID: 'install-a',
  })
  expect(runtime.context).toEqual({ ready: true, unavailable: false })
})

it('marks RevenueCat unavailable when async module loading fails after a cancelled StrictMode mount', async () => {
  runtime.os = 'web'
  vi.stubEnv('EXPO_PUBLIC_REVENUECAT_WEB_API_KEY', 'rcb_sb_test')
  vi.mocked(getPurchasesSync).mockReturnValue(null)
  vi.mocked(loadPurchases).mockRejectedValue(new Error('chunk load failed'))

  let nextFrameId = 1
  const frames = new Map<number, (time: number) => void>()
  vi.stubGlobal('requestAnimationFrame', (cb: (time: number) => void) => {
    const id = nextFrameId++
    frames.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })

  await act(async () => {
    renderer = create(
      <StrictMode>
        <CustomerProvider>
          <Reader />
        </CustomerProvider>
      </StrictMode>
    )
  })

  await act(async () => {
    for (const cb of [...frames.values()]) cb(0)
  })
  await settle()

  expect(Purchases.configure).not.toHaveBeenCalled()
  expect(runtime.context).toEqual({ ready: false, unavailable: true })
})

it('only configures RevenueCat once on sync mount under StrictMode', async () => {
  vi.mocked(Purchases.getCustomerInfo).mockResolvedValue(lapsed as never)
  await act(async () => {
    renderer = create(
      <StrictMode>
        <CustomerProvider>
          <Reader />
        </CustomerProvider>
      </StrictMode>
    )
  })
  await settle()

  expect(Purchases.configure).toHaveBeenCalledTimes(1)
  expect(runtime.context).toEqual({ ready: true, unavailable: false })
})
