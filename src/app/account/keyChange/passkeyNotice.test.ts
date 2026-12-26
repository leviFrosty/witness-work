import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Passkey } from '@/lib/serverAccount/passkeyClient'

const runtime = vi.hoisted(() => ({
  os: 'ios',
  session: { accountId: 'acct-1' } as { accountId: string } | null,
  key: new Uint8Array(32).fill(1) as Uint8Array | null,
  passkeys: [] as Pick<Passkey, 'credentialId' | 'canUnlock'>[],
  listError: null as Error | null,
  support: { passkeys: true, prf: 'yes' as 'yes' | 'no' | 'unknown' },
  storage: new Map<string, string>(),
  listPasskeysMock: vi.fn(),
}))

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return runtime.os
    },
  },
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => ({
  MmkvStorage: {
    getItem: (name: string) => runtime.storage.get(name) ?? null,
    setItem: (name: string, value: string) => {
      runtime.storage.set(name, value)
    },
    removeItem: (name: string) => {
      runtime.storage.delete(name)
    },
  },
}))
vi.mock('@/app/account/accountKey', () => ({
  accountKey: { peek: async () => runtime.key },
}))
vi.mock('@/app/account/passkeys', () => ({
  accountPasskeySupport: vi.fn(async () => runtime.support),
}))
vi.mock('@/lib/serverAccount', () => ({
  accountSessions: {
    ready: async () => undefined,
    snapshot: () => runtime.session,
  },
  bearerOptions: () => ({}),
}))
vi.mock('@/lib/serverAccount/passkeyClient', () => ({
  listPasskeys: (...args: unknown[]) => runtime.listPasskeysMock(...args),
}))

import { checkKeyChangePasskeys } from './passkeyNoticeRuntime'
import {
  clearKeyChangePasskeyNotice,
  markKeyChangePasskeyNotice,
  syncKeyChangePasskeyNoticeAccount,
  syncKeyChangePasskeyNoticeWithPasskeys,
  useKeyChangePasskeyNotice,
} from './passkeyNoticeStore'

const NOTICE = { accountId: 'acct-1', keyEpoch: 2, at: 1_800_000_000_000 }

beforeEach(() => {
  vi.clearAllMocks()
  runtime.os = 'ios'
  runtime.session = { accountId: 'acct-1' }
  runtime.key = new Uint8Array(32).fill(1)
  runtime.passkeys = []
  runtime.listError = null
  runtime.support = { passkeys: true, prf: 'yes' }
  runtime.storage.clear()
  runtime.listPasskeysMock.mockReset()
  runtime.listPasskeysMock.mockImplementation(async () => {
    if (runtime.listError) throw runtime.listError
    return { passkeys: runtime.passkeys }
  })
  clearKeyChangePasskeyNotice()
})

describe('keyChangePasskeyNoticeStore', () => {
  it('verifies and surfaces the notice when the account has passkeys that cannot unlock', async () => {
    runtime.passkeys = [
      { credentialId: 'c1', canUnlock: false },
      { credentialId: 'c2', canUnlock: false },
    ]
    markKeyChangePasskeyNotice(NOTICE)

    const result = await checkKeyChangePasskeys()
    expect(result).toEqual({
      status: 'needs_unlock',
      credentialIds: ['c1', 'c2'],
    })
    expect(useKeyChangePasskeyNotice.getState()).toEqual({
      notice: NOTICE,
      verified: {
        accountId: 'acct-1',
        keyEpoch: 2,
        credentialIds: ['c1', 'c2'],
        canUpdateHere: true,
      },
    })
  })

  it('clears the notice when the account has no passkeys', async () => {
    runtime.passkeys = []
    markKeyChangePasskeyNotice(NOTICE)

    expect(await checkKeyChangePasskeys()).toEqual({ status: 'none' })
    expect(useKeyChangePasskeyNotice.getState()).toEqual({
      notice: null,
      verified: null,
    })
  })

  it('clears the notice when a passkey already unlocks the new key', async () => {
    runtime.passkeys = [{ credentialId: 'c1', canUnlock: true }]
    markKeyChangePasskeyNotice(NOTICE)

    expect(await checkKeyChangePasskeys()).toEqual({ status: 'ready' })
    expect(useKeyChangePasskeyNotice.getState()).toEqual({
      notice: null,
      verified: null,
    })
  })

  it('keeps the notice pending and unverified when the server cannot be reached', async () => {
    runtime.listError = new Error('offline')
    markKeyChangePasskeyNotice(NOTICE)

    expect(await checkKeyChangePasskeys()).toBeNull()
    expect(useKeyChangePasskeyNotice.getState()).toEqual({
      notice: NOTICE,
      verified: null,
    })
  })

  it('clears a stale notice when the active session belongs to another account', async () => {
    runtime.session = { accountId: 'acct-other' }
    markKeyChangePasskeyNotice(NOTICE)

    expect(await checkKeyChangePasskeys()).toBeNull()
    expect(runtime.listPasskeysMock).not.toHaveBeenCalled()
    expect(useKeyChangePasskeyNotice.getState()).toEqual({
      notice: null,
      verified: null,
    })
  })

  it('drops an in-flight verification if the notice was dismissed meanwhile', async () => {
    let release: (() => void) | null = null
    let entered!: () => void
    const listCalled = new Promise<void>((resolve) => {
      entered = resolve
    })
    runtime.listPasskeysMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ passkeys: [{ credentialId: 'c1', canUnlock: false }] })
          entered()
        })
    )
    markKeyChangePasskeyNotice(NOTICE)
    const pending = checkKeyChangePasskeys()
    await listCalled
    clearKeyChangePasskeyNotice()
    release!()

    expect(await pending).toBeNull()
    expect(useKeyChangePasskeyNotice.getState()).toEqual({
      notice: null,
      verified: null,
    })
  })

  it('sets canUpdateHere to false on web', async () => {
    runtime.os = 'web'
    runtime.passkeys = [{ credentialId: 'c1', canUnlock: false }]
    markKeyChangePasskeyNotice(NOTICE)

    await checkKeyChangePasskeys()
    expect(useKeyChangePasskeyNotice.getState().verified).toEqual({
      accountId: 'acct-1',
      keyEpoch: 2,
      credentialIds: ['c1'],
      canUpdateHere: false,
    })
  })

  it('syncs and clears when passkeys are updated or removed in Settings', async () => {
    runtime.passkeys = [
      { credentialId: 'c1', canUnlock: false },
      { credentialId: 'c2', canUnlock: false },
    ]
    markKeyChangePasskeyNotice(NOTICE)
    await checkKeyChangePasskeys()

    syncKeyChangePasskeyNoticeWithPasskeys([
      { credentialId: 'c2', canUnlock: false },
    ])
    expect(
      useKeyChangePasskeyNotice.getState().verified?.credentialIds
    ).toEqual(['c2'])

    syncKeyChangePasskeyNoticeWithPasskeys([
      { credentialId: 'c2', canUnlock: true },
    ])
    expect(useKeyChangePasskeyNotice.getState()).toEqual({
      notice: null,
      verified: null,
    })
  })

  it('clears the notice when switching accounts via syncKeyChangePasskeyNoticeAccount', () => {
    markKeyChangePasskeyNotice(NOTICE)
    syncKeyChangePasskeyNoticeAccount('acct-1')
    expect(useKeyChangePasskeyNotice.getState().notice).toEqual(NOTICE)
    syncKeyChangePasskeyNoticeAccount('acct-2')
    expect(useKeyChangePasskeyNotice.getState().notice).toBeNull()
  })
})
