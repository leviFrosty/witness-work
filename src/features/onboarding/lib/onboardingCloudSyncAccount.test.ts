import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  available: true,
  peek: vi.fn<() => Promise<Uint8Array | null>>(),
  getOrCreate: vi.fn<() => Promise<Uint8Array>>(),
  ensure: vi.fn<() => Promise<unknown>>(),
}))

vi.mock('@/app/account/accountKey', () => ({
  accountKeyAvailable: () => mocks.available,
  accountKey: {
    peek: mocks.peek,
    getOrCreate: mocks.getOrCreate,
  },
}))
vi.mock('@/lib/serverAccount', () => ({
  accountSessions: { ensure: mocks.ensure },
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

import {
  forgetOnboardingAccountState,
  getOnboardingRevealedKey,
  prepareOnboardingCloudSyncAccount,
  rememberOnboardingRevealedKey,
} from '@/features/onboarding/lib/onboardingCloudSyncAccount'

const NEW_KEY = new Uint8Array(32).fill(7)
const EXISTING_KEY = new Uint8Array(32).fill(3)

beforeEach(() => {
  vi.clearAllMocks()
  forgetOnboardingAccountState()
  mocks.available = true
  mocks.peek.mockResolvedValue(null)
  mocks.getOrCreate.mockResolvedValue(NEW_KEY)
  mocks.ensure.mockResolvedValue({ accountId: 'acc-1' })
})

describe('prepareOnboardingCloudSyncAccount', () => {
  it('creates a new account key, remembers it for immediate display, and warms the session', async () => {
    await prepareOnboardingCloudSyncAccount()

    expect(mocks.getOrCreate).toHaveBeenCalledTimes(1)
    expect(getOnboardingRevealedKey()).toBe(NEW_KEY)
    expect(mocks.ensure).toHaveBeenCalledTimes(1)
  })

  it('keeps an existing account key locked behind auth instead of auto-revealing it', async () => {
    mocks.peek.mockResolvedValue(EXISTING_KEY)

    await prepareOnboardingCloudSyncAccount()

    expect(mocks.getOrCreate).not.toHaveBeenCalled()
    expect(getOnboardingRevealedKey()).toBeNull()
    expect(mocks.ensure).toHaveBeenCalledTimes(1)
  })

  it('does not block or throw if session warmup fails offline', async () => {
    mocks.ensure.mockRejectedValue(new Error('offline'))

    await expect(prepareOnboardingCloudSyncAccount()).resolves.toBeUndefined()
    expect(getOnboardingRevealedKey()).toBe(NEW_KEY)
  })

  it('skips setup when the device has no account key module', async () => {
    mocks.available = false

    await prepareOnboardingCloudSyncAccount()

    expect(mocks.peek).not.toHaveBeenCalled()
    expect(mocks.getOrCreate).not.toHaveBeenCalled()
    expect(mocks.ensure).not.toHaveBeenCalled()
  })

  it('remembers and forgets an authenticated key', () => {
    rememberOnboardingRevealedKey(EXISTING_KEY)
    expect(getOnboardingRevealedKey()).toBe(EXISTING_KEY)
    forgetOnboardingAccountState()
    expect(getOnboardingRevealedKey()).toBeNull()
  })
})
