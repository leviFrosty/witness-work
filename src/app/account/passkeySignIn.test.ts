import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  signIn: vi.fn(),
  pending: vi.fn(),
  forget: vi.fn(),
  joinBuddiesHere: vi.fn(),
  offerRestore: vi.fn(),
}))

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('expo-crypto', () => ({ getRandomBytes: vi.fn() }))
vi.mock('@/constants/apis', () => ({ default: { accounts: 'https://t' } }))
vi.mock('@/lib/serverAccount/passkeyClient', () => ({
  startPasskeySignIn: vi.fn(),
  finishPasskeySignIn: vi.fn(),
}))
vi.mock('@/app/account/accountKey', () => ({
  accountKey: { peek: vi.fn(), lossIfReplaced: vi.fn() },
  replaceAccountKey: vi.fn(),
}))
vi.mock('@/app/account/backupRestore', () => ({
  offerRestore: fake.offerRestore,
}))
vi.mock('@/app/account/passkeys', () => ({ phonePasskeyGet: vi.fn() }))
vi.mock('@/app/buddies/joinBuddiesHere', () => ({
  joinBuddiesHere: fake.joinBuddiesHere,
}))
vi.mock('@/lib/analytics', () => ({ analytics: { capture: vi.fn() } }))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/passkeys/rpId', () => ({ PASSKEY_RP_ID: 'example.test' }))
vi.mock('@/lib/serverAccount', () => ({
  accountSessions: {},
  serverAccount: { lastAccountId: () => null },
}))
vi.mock('@/lib/serverAccount/passkeyServer', () => ({
  accountPasskeyDeps: vi.fn(),
}))
vi.mock('@/lib/serverAccount/phonePasskeySignIn', () => ({
  createPhonePasskeySignIn: () => ({
    signIn: fake.signIn,
    keyArrived: vi.fn(),
    pending: fake.pending,
    forget: fake.forget,
  }),
}))
vi.mock('@/stores/toasts', () => ({ toast: { success: vi.fn() } }))
vi.mock('@/features/buddies/lib/engine', () => ({
  BuddyRemovalPendingError: class extends Error {},
}))

import { holdPasskeySignIn, signInWithPhonePasskey } from './passkeySignIn'

const unlocked = { status: 'unlocked', replaced: 'replaced', rejoined: false }

const run = () =>
  signInWithPhonePasskey({
    entry: 'onboarding',
    confirmReplace: async () => true,
    buddiesEnabled: true,
  })

beforeEach(() => {
  vi.clearAllMocks()
  fake.joinBuddiesHere.mockResolvedValue(true)
  fake.offerRestore.mockResolvedValue({ outcome: 'synced', combine: false })
  fake.pending.mockReturnValue(null)
})

afterEach(() => vi.useRealTimers())

describe('signInWithPhonePasskey', () => {
  it('starts Buddies and offers the backup once the passkey unlocks', async () => {
    fake.signIn.mockResolvedValue(unlocked)
    await expect(run()).resolves.toEqual({
      status: 'done',
      buddiesStarted: true,
      restore: { outcome: 'synced', combine: false },
      rejoined: false,
    })
    expect(fake.joinBuddiesHere).toHaveBeenCalledWith('passkey')
    expect(fake.offerRestore).toHaveBeenCalledWith('passkey')
  })

  it('offers no backup back on the account this phone was on', async () => {
    fake.signIn.mockResolvedValue({ ...unlocked, rejoined: true })
    await expect(run()).resolves.toMatchObject({
      status: 'done',
      restore: { outcome: 'skipped' },
      rejoined: true,
    })
    expect(fake.offerRestore).not.toHaveBeenCalled()
  })

  it("still signs in when the backup can't be offered", async () => {
    fake.signIn.mockResolvedValue(unlocked)
    fake.offerRestore.mockRejectedValue(new Error('offline'))
    await expect(run()).resolves.toMatchObject({
      status: 'done',
      restore: { outcome: 'failed', reason: 'server' },
    })
  })

  it("in Settings, hands back a passkey of this phone's own account as is", async () => {
    const already = { status: 'alreadyHere', unlocks: true, prf: true }
    fake.signIn.mockResolvedValue(already)
    await expect(
      signInWithPhonePasskey({
        entry: 'settings',
        confirmReplace: async () => true,
        buddiesEnabled: true,
      })
    ).resolves.toEqual(already)
    expect(fake.joinBuddiesHere).not.toHaveBeenCalled()
    expect(fake.offerRestore).not.toHaveBeenCalled()
  })

  it("in onboarding, carries on with this phone's own account", async () => {
    fake.signIn.mockResolvedValue({
      status: 'alreadyHere',
      unlocks: false,
      prf: false,
    })
    await expect(run()).resolves.toEqual({
      status: 'done',
      buddiesStarted: true,
      restore: { outcome: 'synced', combine: false },
      rejoined: false,
    })
    expect(fake.offerRestore).toHaveBeenCalledWith('passkey')
  })

  it.each([
    { status: 'cancelled' },
    { status: 'failed', reason: 'offline', serverReason: null },
  ])(
    'hands back $status with the passkey still waiting from before',
    async (result) => {
      fake.signIn.mockResolvedValue(result)
      fake.pending.mockReturnValue({ reason: 'noWraps', prf: true })
      await expect(run()).resolves.toEqual({
        ...result,
        waiting: { reason: 'noWraps', prf: true },
      })
      expect(fake.forget).not.toHaveBeenCalled()
      expect(fake.offerRestore).not.toHaveBeenCalled()
    }
  )
})

describe('the passkey that waits for the key', () => {
  it('is forgotten once no sign-in screen holds it', async () => {
    vi.useFakeTimers()
    const releaseFirst = holdPasskeySignIn()
    const releaseSecond = holdPasskeySignIn()
    fake.forget.mockClear()
    releaseFirst()
    vi.advanceTimersByTime(5_000)
    expect(fake.forget).not.toHaveBeenCalled()
    releaseSecond()
    vi.advanceTimersByTime(5_000)
    expect(fake.forget).toHaveBeenCalled()
  })

  it('survives moving from one sign-in screen to the next', async () => {
    vi.useFakeTimers()
    const release = holdPasskeySignIn()
    fake.forget.mockClear()
    release()
    const next = holdPasskeySignIn()
    vi.advanceTimersByTime(5_000)
    expect(fake.forget).not.toHaveBeenCalled()
    next()
  })

  it('keeps its 10 minutes when trying another passkey is cancelled', async () => {
    vi.useFakeTimers()
    fake.signIn.mockResolvedValueOnce({
      status: 'cantUnlock',
      reason: 'noWraps',
      prf: true,
    })
    await run()
    vi.advanceTimersByTime(6 * 60_000)
    fake.signIn.mockResolvedValueOnce({ status: 'cancelled' })
    await run()
    fake.forget.mockClear()
    vi.advanceTimersByTime(4 * 60_000)
    expect(fake.forget).toHaveBeenCalled()
  })

  it('is forgotten after 10 minutes', async () => {
    vi.useFakeTimers()
    fake.signIn.mockResolvedValue({
      status: 'cantUnlock',
      reason: 'noWraps',
      prf: true,
    })
    await run()
    fake.forget.mockClear()
    vi.advanceTimersByTime(10 * 60_000)
    expect(fake.forget).toHaveBeenCalled()
  })
})
