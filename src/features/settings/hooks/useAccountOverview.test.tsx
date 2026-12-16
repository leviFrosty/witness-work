import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerAccountCheck } from '@/lib/serverAccount/serverAccount'

const mocks = vi.hoisted(() => ({
  peek: vi.fn<() => Promise<Uint8Array | null>>(),
  getOrCreate: vi.fn<() => Promise<Uint8Array>>(),
  cached: vi.fn(),
  check:
    vi.fn<
      (
        key: Uint8Array,
        call?: { retry?: boolean }
      ) => Promise<ServerAccountCheck>
    >(),
  foregroundListener: null as (() => void) | null,
  reconnectListener: null as (() => void) | null,
}))

vi.mock('@react-navigation/native', async () => {
  const react = await import('react')
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      react.useEffect(effect, [effect])
    },
  }
})
vi.mock('@/app/account/accountKey', () => ({
  accountKey: {
    peek: mocks.peek,
    getOrCreate: mocks.getOrCreate,
  },
}))
vi.mock('@/lib/appLifecycle', () => ({
  addForegroundListener: (listener: () => void) => {
    mocks.foregroundListener = listener
    return {
      remove: () => {
        mocks.foregroundListener = null
      },
    }
  },
}))
vi.mock('@/lib/http/online', () => ({
  addReconnectListener: (listener: () => void) => {
    mocks.reconnectListener = listener
    return {
      remove: () => {
        mocks.reconnectListener = null
      },
    }
  },
}))
vi.mock('@/lib/serverAccount', () => ({
  onAccountStatus: () => () => undefined,
  serverAccount: {
    cached: mocks.cached,
    check: mocks.check,
  },
}))
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn() },
}))

import useAccountOverview from '@/features/settings/hooks/useAccountOverview'

const KEY = new Uint8Array(32).fill(7)

describe('useAccountOverview', () => {
  let renderer: ReactTestRenderer | null = null
  let latest!: ReturnType<typeof useAccountOverview>
  const capture = (next: ReturnType<typeof useAccountOverview>) => {
    latest = next
  }

  function Probe({
    onValue,
  }: {
    onValue: (next: ReturnType<typeof useAccountOverview>) => void
  }) {
    onValue(useAccountOverview())
    return null
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.peek.mockResolvedValue(null)
    mocks.getOrCreate.mockResolvedValue(KEY)
    mocks.cached.mockReturnValue(null)
    mocks.check.mockResolvedValue({
      state: 'active',
      accountId: 'acc_123456',
    })
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('creates the account key and checks the server account on setUp', async () => {
    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    expect(latest.overview).toEqual({ state: 'notSetUp' })
    expect(latest.settingUp).toBe(false)

    let ok = false
    await act(async () => {
      ok = await latest.setUp()
    })

    expect(ok).toBe(true)
    expect(mocks.getOrCreate).toHaveBeenCalledOnce()
    expect(mocks.check).toHaveBeenCalledWith(KEY, { retry: true })
    expect(latest.settingUp).toBe(false)
    expect(latest.overview).toEqual({
      state: 'active',
      accountId: 'acc_123456',
    })
  })

  it('surfaces offline or server check states returned during setUp', async () => {
    mocks.check.mockResolvedValue({
      state: 'offline',
      accountId: null,
      lastStatus: null,
    })

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    let ok = false
    await act(async () => {
      ok = await latest.setUp()
    })

    expect(ok).toBe(true)
    expect(latest.overview).toEqual({
      state: 'offline',
      accountId: null,
      lastStatus: null,
    })
  })

  it('returns false and keeps notSetUp when key creation fails', async () => {
    mocks.getOrCreate.mockRejectedValue(new Error('keychain locked'))

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    let ok = true
    await act(async () => {
      ok = await latest.setUp()
    })

    expect(ok).toBe(false)
    expect(mocks.check).not.toHaveBeenCalled()
    expect(latest.settingUp).toBe(false)
    expect(latest.overview).toEqual({ state: 'notSetUp' })
  })

  it('ignores concurrent setUp calls and foreground refreshes while setting up', async () => {
    let resolveCheck!: (value: ServerAccountCheck) => void
    mocks.check.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve
        })
    )

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })
    mocks.peek.mockClear()

    let first!: Promise<boolean>
    let second!: Promise<boolean>
    await act(async () => {
      first = latest.setUp()
      second = latest.setUp()
      mocks.foregroundListener?.()
    })

    expect(latest.settingUp).toBe(true)
    expect(await second).toBe(false)
    expect(mocks.getOrCreate).toHaveBeenCalledOnce()
    expect(mocks.peek).not.toHaveBeenCalled()

    await act(async () => {
      resolveCheck({ state: 'active', accountId: 'acc_999' })
      await first
    })

    expect(await first).toBe(true)
    expect(latest.settingUp).toBe(false)
    expect(latest.overview).toEqual({
      state: 'active',
      accountId: 'acc_999',
    })
  })
})
