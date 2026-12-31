import { afterEach, describe, expect, it, vi } from 'vitest'
import { toB64u } from '@/lib/bytes'
import { HttpError } from '@/lib/http/request'
import type { ServerAccountInfo } from '@/lib/serverAccount/client'
import {
  createAccountCommitmentLifecycle,
  type AccountCommitmentLifecycleGate,
  type AuthoritativeCommittedAccountSnapshot,
} from '@/lib/serverAccount/committedAccountLifecycle'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import {
  ACCOUNTS_UNAVAILABLE_RETRY_MS,
  type CachedServerAccount,
  createServerAccount,
  type ServerAccountDeps,
} from '@/lib/serverAccount/serverAccount'
import {
  AccountSessionError,
  toAccountSessionError,
  type AccountSessionInfo,
} from '@/lib/serverAccount/session'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-modules-core', () => ({
  Platform: { OS: 'ios' },
  requireOptionalNativeModule: () => null,
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
const network = vi.hoisted(() => ({ online: null as boolean | null }))
vi.mock('@/lib/http/online', () => ({
  getOnline: () => network.online,
  isKnownOffline: () => network.online === false,
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = (seed + i * 31) & 0xff
  }
  return out
}

const ACC_1 = toB64u(makeBytes(16, 0x11))
const ACC_2 = toB64u(makeBytes(16, 0x22))
const ACC_3 = toB64u(makeBytes(16, 0x33))
const KEY_1 = makeBytes(32, 0x41)
const KEY_2 = makeBytes(32, 0x52)
const KEY_3 = makeBytes(32, 0x63)
const PUB_1 = deriveAccountSigningKey(KEY_1).publicKey
const PUB_2 = deriveAccountSigningKey(KEY_2).publicKey
const PUB_3 = deriveAccountSigningKey(KEY_3).publicKey

function makeSnapshot(
  accountId: string,
  seed: number
): AuthoritativeCommittedAccountSnapshot {
  return {
    accountId,
    keyEpoch: 1,
    keyGeneration: 1,
    publicKey: toB64u(makeBytes(1952, seed)),
  }
}

function makeInfo(
  accountId: string,
  accountPub: string,
  status: 'active' | 'suspended'
): ServerAccountInfo {
  return {
    accountId,
    accountPub,
    keyEpoch: 1,
    status,
    createdAt: 100,
    inboxIds: [],
    statusChanges: [],
  }
}

function createHarness(options?: {
  initialStorage?: CachedServerAccount | null
  initialLastAccountId?: string | null
  ensure?: ServerAccountDeps['sessions']['ensure']
  info?: ServerAccountDeps['info']
  close?: ServerAccountDeps['sessions']['close']
  changeKey?: ServerAccountDeps['sessions']['changeKey']
  repoint?: NonNullable<ServerAccountDeps['sessions']['repoint']>
  onKeyChanged?: () => void
  now?: () => number
  commitmentLifecycle?: AccountCommitmentLifecycleGate
}) {
  let stored: CachedServerAccount | null = options?.initialStorage ?? null
  let lastAccountValue: string | null = options?.initialLastAccountId ?? null

  const storageSet = vi.fn((next: CachedServerAccount | null) => {
    stored = next
  })
  const lastAccountSet = vi.fn((id: string) => {
    lastAccountValue = id
  })
  const noteStatus = vi.fn()
  const forget = vi.fn()
  const close = vi.fn(options?.close ?? (async () => undefined))
  const repoint = vi.fn(options?.repoint ?? (async () => true))
  const changeKey: ServerAccountDeps['sessions']['changeKey'] =
    options?.changeKey ?? (async (swap) => swap())
  const ensure = vi.fn(
    options?.ensure ??
      (async (accountKey: Uint8Array): Promise<AccountSessionInfo> => {
        const pub = deriveAccountSigningKey(accountKey).publicKey
        const accountId = pub === PUB_1 ? ACC_1 : pub === PUB_2 ? ACC_2 : ACC_3
        return {
          accountId,
          status: 'active',
          sessionId: `sess-${pub.slice(0, 6)}`,
        }
      })
  )

  const account = createServerAccount({
    sessions: {
      ensure,
      forget,
      close,
      changeKey,
      repoint,
      noteStatus,
    },
    ...(options?.info ? { info: options.info } : {}),
    storage: {
      get: () => stored,
      set: storageSet,
    },
    lastAccount: {
      get: () => lastAccountValue,
      set: lastAccountSet,
    },
    now: options?.now ?? (() => 1_000),
    ...(options?.onKeyChanged ? { onKeyChanged: options.onKeyChanged } : {}),
    ...(options?.commitmentLifecycle !== undefined
      ? { commitmentLifecycle: options.commitmentLifecycle }
      : {}),
  })

  return {
    account,
    ensure,
    noteStatus,
    forget,
    close,
    repoint,
    storageSet,
    lastAccountSet,
    getStored: () => stored,
    setStored: (next: CachedServerAccount | null) => {
      stored = next
    },
    getLastAccount: () => lastAccountValue,
  }
}

afterEach(() => {
  network.online = null
  vi.restoreAllMocks()
})

describe.each([false, true])(
  'serverAccount stale connect/check race fencing (withGate=%s)',
  (withGate) => {
    const createOptionalLifecycle = (snapshotAccountId = ACC_2, seed = 0x71) =>
      withGate
        ? createAccountCommitmentLifecycle({
            loadCommitment: async () => makeSnapshot(snapshotAccountId, seed),
          })
        : undefined

    it('fences late sessions.ensure(key1) resolution after rekeyed(key1, key2) without overwriting storage or invalidating loaded commitment', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x72)
      const staleEnsure = deferred<AccountSessionInfo>()
      let ensureCalls = 0
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        ensure: (key) => {
          ensureCalls += 1
          if (
            deriveAccountSigningKey(key).publicKey === PUB_1 &&
            ensureCalls === 1
          ) {
            return staleEnsure.promise
          }
          return Promise.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: 'sess-current',
          })
        },
      })

      const lateConnect = harness.account.connect(KEY_1)
      await harness.account.rekeyed(KEY_1, KEY_2, { accountId: ACC_1 })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      staleEnsure.resolve({
        accountId: ACC_1,
        status: 'suspended',
        sessionId: 'sess-stale-1',
      })

      await expect(lateConnect).rejects.toMatchObject({ failure: 'cancelled' })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_1,
      })
      expect(harness.getLastAccount()).toBe(ACC_1)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('fences late sessions.ensure(key1) disabled and retired failures after rekeyed(key1, key2)', async () => {
      for (const failure of [
        new HttpError('server', 503, 'disabled'),
        new AccountSessionError('keyRetired'),
        new AccountSessionError('signedOut'),
        new HttpError('client', 401, 'key_retired'),
      ]) {
        const lifecycle = createOptionalLifecycle(ACC_1, 0x73)
        const staleEnsure = deferred<AccountSessionInfo>()
        const harness = createHarness({
          commitmentLifecycle: lifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
          initialLastAccountId: ACC_1,
          ensure: () => staleEnsure.promise,
        })

        const lateConnect = harness.account.connect(KEY_1)
        await harness.account.rekeyed(KEY_1, KEY_2, { accountId: ACC_1 })
        if (lifecycle) {
          expect(await lifecycle.load()).not.toBeNull()
        }

        staleEnsure.reject(failure)
        await expect(lateConnect).rejects.toMatchObject({
          failure: 'cancelled',
        })

        expect(harness.getStored()).toEqual({
          accountPub: PUB_2,
          accountId: ACC_1,
          status: 'active',
        })
        expect(harness.getLastAccount()).toBe(ACC_1)
        if (lifecycle) {
          expect(lifecycle.getCurrentCommitment()).not.toBeNull()
        }
      }
    })

    it('fences late sessions.ensure(key1) across forget, close (during and after), changeKey, and account switch/replacement', async () => {
      for (const scenario of [
        'forget',
        'closeDuring',
        'closeAfter',
        'changeKeyDuring',
        'changeKeyAfter',
        'switchKey',
        'switchAccountId',
      ] as const) {
        const lifecycle = createOptionalLifecycle(ACC_2, 0x74)
        const staleEnsure = deferred<AccountSessionInfo>()
        const closeGate = deferred<void>()
        const swapGate = deferred<void>()
        let calls = 0

        const harness = createHarness({
          commitmentLifecycle: lifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
          initialLastAccountId: ACC_1,
          close: () => closeGate.promise,
          changeKey: async (swap) => {
            await swapGate.promise
            return swap()
          },
          ensure: (key, call) => {
            calls += 1
            if (calls === 1) return staleEnsure.promise
            const pub = deriveAccountSigningKey(key).publicKey
            return Promise.resolve({
              accountId: call?.accountId ?? (pub === PUB_2 ? ACC_2 : ACC_1),
              status: 'active',
              sessionId: 'sess-new',
            })
          },
        })

        const lateConnect = harness.account.connect(KEY_1)

        if (scenario === 'forget') {
          harness.account.forget()
          staleEnsure.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: 'sess-stale',
          })
          await expect(lateConnect).rejects.toMatchObject({
            failure: 'cancelled',
          })
          expect(harness.getStored()).toBeNull()
        } else if (scenario === 'closeDuring') {
          const closing = harness.account.close()
          staleEnsure.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: 'sess-stale',
          })
          await expect(lateConnect).rejects.toMatchObject({
            failure: 'cancelled',
          })
          closeGate.resolve()
          await closing
          expect(harness.getStored()).toBeNull()
        } else if (scenario === 'closeAfter') {
          const closing = harness.account.close()
          closeGate.resolve()
          await closing
          staleEnsure.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: 'sess-stale',
          })
          await expect(lateConnect).rejects.toMatchObject({
            failure: 'cancelled',
          })
          expect(harness.getStored()).toBeNull()
        } else if (scenario === 'changeKeyDuring') {
          const changing = harness.account.changeKey(async () => 'swapped')
          staleEnsure.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: 'sess-stale',
          })
          await expect(lateConnect).rejects.toMatchObject({
            failure: 'cancelled',
          })
          swapGate.resolve()
          await expect(changing).resolves.toBe('swapped')
          expect(harness.getStored()).toBeNull()
        } else if (scenario === 'changeKeyAfter') {
          const changing = harness.account.changeKey(async () => 'swapped')
          swapGate.resolve()
          await expect(changing).resolves.toBe('swapped')
          staleEnsure.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: 'sess-stale',
          })
          await expect(lateConnect).rejects.toMatchObject({
            failure: 'cancelled',
          })
          expect(harness.getStored()).toBeNull()
        } else if (scenario === 'switchKey') {
          await expect(harness.account.connect(KEY_2)).resolves.toMatchObject({
            accountId: ACC_2,
          })
          if (lifecycle) expect(await lifecycle.load()).not.toBeNull()
          staleEnsure.resolve({
            accountId: ACC_1,
            status: 'suspended',
            sessionId: 'sess-stale',
          })
          await expect(lateConnect).rejects.toMatchObject({
            failure: 'cancelled',
          })
          expect(harness.getStored()).toEqual({
            accountPub: PUB_2,
            accountId: ACC_2,
            status: 'active',
          })
          expect(harness.getLastAccount()).toBe(ACC_2)
          if (lifecycle) expect(lifecycle.getCurrentCommitment()).not.toBeNull()
        } else {
          await expect(
            harness.account.connect(KEY_1, { accountId: ACC_2 })
          ).resolves.toMatchObject({ accountId: ACC_2 })
          if (lifecycle) expect(await lifecycle.load()).not.toBeNull()
          staleEnsure.resolve({
            accountId: ACC_1,
            status: 'suspended',
            sessionId: 'sess-stale',
          })
          await expect(lateConnect).rejects.toMatchObject({
            failure: 'cancelled',
          })
          expect(harness.getStored()).toEqual({
            accountPub: PUB_1,
            accountId: ACC_2,
            status: 'active',
          })
          expect(harness.getLastAccount()).toBe(ACC_2)
          if (lifecycle) expect(lifecycle.getCurrentCommitment()).not.toBeNull()
        }
      }
    })

    it('fences competing launch connects from empty storage so late key1 cannot clobber key2', async () => {
      const lifecycle = createOptionalLifecycle(ACC_2, 0x75)
      const gate1 = deferred<AccountSessionInfo>()
      const gate2 = deferred<AccountSessionInfo>()
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        ensure: (key) =>
          deriveAccountSigningKey(key).publicKey === PUB_1
            ? gate1.promise
            : gate2.promise,
      })

      const connect1 = harness.account.ensure(KEY_1)
      const connect2 = harness.account.connect(KEY_2)

      gate2.resolve({
        accountId: ACC_2,
        status: 'active',
        sessionId: 'sess-2',
      })
      await expect(connect2).resolves.toMatchObject({ accountId: ACC_2 })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      gate1.resolve({
        accountId: ACC_1,
        status: 'suspended',
        sessionId: 'sess-1',
      })
      await expect(connect1).resolves.toBeNull()
      expect(harness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_2,
        status: 'active',
      })
      expect(harness.getLastAccount()).toBe(ACC_2)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('fences late deps.info(key1) responses (status, pubkey drift, and failures) after rekeyed, forget, close, changeKey, and switch', async () => {
      const transitions = [
        'rekeyed',
        'forget',
        'close',
        'changeKey',
        'switchKey',
      ] as const
      const outcomes = [
        { kind: 'resolve', info: makeInfo(ACC_1, PUB_1, 'suspended') },
        { kind: 'resolve', info: makeInfo(ACC_1, PUB_2, 'suspended') },
        { kind: 'reject', error: new HttpError('server', 503, 'disabled') },
        { kind: 'reject', error: new AccountSessionError('keyRetired') },
        { kind: 'reject', error: new AccountSessionError('signedOut') },
        {
          kind: 'reject',
          error: new AccountSessionError('attestation', {
            attestation: 'device',
          }),
        },
      ] as const

      for (const transition of transitions) {
        for (const outcome of outcomes) {
          network.online = true
          const lifecycle = createOptionalLifecycle(ACC_2, 0x76)
          const infoGate = deferred<ServerAccountInfo>()
          const infoEntered = deferred<void>()
          const harness = createHarness({
            commitmentLifecycle: lifecycle,
            initialStorage: {
              accountPub: PUB_1,
              accountId: ACC_1,
              status: 'active',
            },
            initialLastAccountId: ACC_1,
            info: () => {
              infoEntered.resolve()
              return infoGate.promise
            },
          })

          const checking = harness.account.check(KEY_1)
          await infoEntered.promise

          if (transition === 'rekeyed') {
            await harness.account.rekeyed(KEY_1, KEY_2, { accountId: ACC_1 })
          } else if (transition === 'forget') {
            harness.account.forget()
          } else if (transition === 'close') {
            await harness.account.close()
          } else if (transition === 'changeKey') {
            await harness.account.changeKey(async () => undefined)
          } else {
            await harness.account.connect(KEY_2)
          }

          if (lifecycle) {
            expect(await lifecycle.load()).not.toBeNull()
          }

          const storedBeforeLate = harness.getStored()
          const lastBeforeLate = harness.getLastAccount()

          if (outcome.kind === 'resolve') {
            infoGate.resolve(outcome.info)
          } else {
            infoGate.reject(outcome.error)
          }

          expect(await checking).toEqual({
            state: 'unreachable',
            accountId: null,
            lastStatus: null,
          })
          expect(harness.getStored()).toEqual(storedBeforeLate)
          expect(harness.getLastAccount()).toBe(lastBeforeLate)
          expect(harness.noteStatus).not.toHaveBeenCalled()
          if (lifecycle) {
            expect(lifecycle.getCurrentCommitment()).not.toBeNull()
          }
        }
      }
    })

    it('fences ABA races across forget, close, changeKey, key switch, and double rekey when key1/acc1 becomes active again', async () => {
      for (const abaKind of [
        'forgetReconnect',
        'closeReconnect',
        'changeKeyReconnect',
        'switchBack',
        'doubleRekey',
      ] as const) {
        const lifecycle = createOptionalLifecycle(ACC_1, 0x77)
        const staleInfo = deferred<ServerAccountInfo>()
        const infoEntered = deferred<void>()
        const harness = createHarness({
          commitmentLifecycle: lifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
          initialLastAccountId: ACC_1,
          info: () => {
            infoEntered.resolve()
            return staleInfo.promise
          },
        })

        const staleCheck = harness.account.check(KEY_1)
        await infoEntered.promise

        if (abaKind === 'forgetReconnect') {
          harness.account.forget()
          await harness.account.connect(KEY_1)
        } else if (abaKind === 'closeReconnect') {
          await harness.account.close()
          await harness.account.connect(KEY_1)
        } else if (abaKind === 'changeKeyReconnect') {
          await harness.account.changeKey(async () => undefined)
          await harness.account.connect(KEY_1)
        } else if (abaKind === 'switchBack') {
          await harness.account.connect(KEY_2)
          await harness.account.connect(KEY_1)
        } else {
          await harness.account.rekeyed(KEY_1, KEY_2, { accountId: ACC_1 })
          await harness.account.rekeyed(KEY_2, KEY_1, { accountId: ACC_1 })
        }

        if (lifecycle) {
          expect(await lifecycle.load()).not.toBeNull()
        }

        expect(harness.getStored()).toEqual({
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        })

        staleInfo.resolve(makeInfo(ACC_1, PUB_1, 'suspended'))
        expect(await staleCheck).toEqual({
          state: 'offline',
          accountId: null,
          lastStatus: null,
        })
        expect(harness.getStored()).toEqual({
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        })
        expect(harness.noteStatus).not.toHaveBeenCalled()
        if (lifecycle) {
          expect(lifecycle.getCurrentCommitment()).not.toBeNull()
        }
      }
    })

    it('fences ABA stale failures (disabled and keyRetired) on both connect and check', async () => {
      for (const error of [
        new HttpError('server', 503, 'disabled'),
        new AccountSessionError('keyRetired'),
      ]) {
        const lifecycle = createOptionalLifecycle(ACC_1, 0x78)
        const staleEnsure = deferred<AccountSessionInfo>()
        let calls = 0
        const harness = createHarness({
          commitmentLifecycle: lifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
          initialLastAccountId: ACC_1,
          ensure: () => {
            calls += 1
            if (calls === 1) return staleEnsure.promise
            return Promise.resolve({
              accountId: ACC_1,
              status: 'active',
              sessionId: `sess-${calls}`,
            })
          },
        })

        const staleConnect = harness.account.connect(KEY_1)
        harness.account.forget()
        await harness.account.connect(KEY_1)
        if (lifecycle) {
          expect(await lifecycle.load()).not.toBeNull()
        }

        staleEnsure.reject(error)
        await expect(staleConnect).rejects.toMatchObject({
          failure: 'cancelled',
        })
        expect(harness.getStored()).toEqual({
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        })
        if (lifecycle) {
          expect(lifecycle.getCurrentCommitment()).not.toBeNull()
        }
      }
    })

    it('fences stale same-key connect after a concurrent connect observes accountId drift', async () => {
      const lifecycle = createOptionalLifecycle(ACC_2, 0x79)
      const firstGate = deferred<AccountSessionInfo>()
      const secondGate = deferred<AccountSessionInfo>()
      let calls = 0
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        ensure: () => {
          calls += 1
          return calls === 1 ? firstGate.promise : secondGate.promise
        },
      })

      const first = harness.account.connect(KEY_1)
      const second = harness.account.connect(KEY_1)

      secondGate.resolve({
        accountId: ACC_2,
        status: 'active',
        sessionId: 'sess-acc-2',
      })
      await expect(second).resolves.toMatchObject({ accountId: ACC_2 })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      firstGate.resolve({
        accountId: ACC_1,
        status: 'suspended',
        sessionId: 'sess-acc-1',
      })
      await expect(first).rejects.toMatchObject({ failure: 'cancelled' })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: ACC_2,
        status: 'active',
      })
      expect(harness.getLastAccount()).toBe(ACC_2)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it.each(['keyRetired', 'signedOut', 'disabled'] as const)(
      'cancels older session and status responses after a newer %s refusal',
      async (reason) => {
        const pendingSession = deferred<AccountSessionInfo>()
        const pendingInfo = deferred<ServerAccountInfo>()
        const enteredInfo = deferred<void>()
        const harness = createHarness({
          commitmentLifecycle: createOptionalLifecycle(ACC_1),
          info: () => {
            enteredInfo.resolve()
            return pendingInfo.promise
          },
        })
        const check = harness.account.check(KEY_1)
        await enteredInfo.promise
        harness.ensure.mockImplementationOnce(() => pendingSession.promise)
        const older = harness.account.connect(KEY_1)
        harness.ensure.mockRejectedValueOnce(
          reason === 'disabled'
            ? new HttpError('server', 503, 'disabled')
            : new AccountSessionError(reason)
        )
        await expect(
          harness.account.connect(KEY_1, { retry: true })
        ).rejects.toMatchObject({
          failure: reason === 'disabled' ? 'unavailable' : reason,
        })
        const refused = harness.getStored()
        pendingSession.resolve({
          accountId: ACC_1,
          status: 'suspended',
          sessionId: 'old',
        })
        pendingInfo.resolve(makeInfo(ACC_1, PUB_1, 'suspended'))
        await expect(older).rejects.toMatchObject({ failure: 'cancelled' })
        await expect(check).resolves.toMatchObject({ accountId: null })
        expect(harness.getStored()).toEqual(refused)
        expect(harness.noteStatus).not.toHaveBeenCalled()
        await expect(
          harness.account.connect(KEY_1, { retry: true })
        ).resolves.toMatchObject({ accountId: ACC_1 })
      }
    )

    it('fences older disabled/keyRetired failure after a newer retry connect succeeds', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x7a)
      const firstGate = deferred<AccountSessionInfo>()
      const retryGate = deferred<AccountSessionInfo>()
      let calls = 0
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        ensure: (_key, call) => {
          calls += 1
          if (calls === 1 && !call?.retry) return firstGate.promise
          return retryGate.promise
        },
      })

      const first = harness.account.connect(KEY_1)
      const retry = harness.account.connect(KEY_1, { retry: true })

      retryGate.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-retry',
      })
      await expect(retry).resolves.toMatchObject({ accountId: ACC_1 })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      firstGate.reject(new HttpError('server', 503, 'disabled'))
      await expect(first).rejects.toMatchObject({ failure: 'cancelled' })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      })
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('prevents older out-of-order check(key1) from overwriting a newer check(key1) status', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x7b)
      const firstInfo = deferred<ServerAccountInfo>()
      const secondInfo = deferred<ServerAccountInfo>()
      let infoCalls = 0
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        info: () => {
          infoCalls += 1
          return infoCalls === 1 ? firstInfo.promise : secondInfo.promise
        },
      })

      const firstCheck = harness.account.check(KEY_1)
      const secondCheck = harness.account.check(KEY_1)
      await vi.waitFor(() => {
        expect(infoCalls).toBe(2)
      })

      secondInfo.resolve(makeInfo(ACC_1, PUB_1, 'active'))
      expect(await secondCheck).toEqual({ state: 'active', accountId: ACC_1 })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      firstInfo.resolve(makeInfo(ACC_1, PUB_1, 'suspended'))
      expect(await firstCheck).toEqual({
        state: 'offline',
        accountId: null,
        lastStatus: null,
      })
      expect(harness.getStored()?.status).toBe('active')
      expect(harness.noteStatus).toHaveBeenCalledTimes(1)
      expect(harness.noteStatus).toHaveBeenCalledWith(PUB_1, 'active')
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('preserves valid same-identity concurrency, routine connect during check, status refresh, and legitimate rekey', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x7c)
      const launch1 = deferred<AccountSessionInfo>()
      const launch2 = deferred<AccountSessionInfo>()
      const infoGate = deferred<ServerAccountInfo>()
      const infoEntered = deferred<void>()
      let ensureCalls = 0
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        ensure: (key) => {
          ensureCalls += 1
          if (ensureCalls === 1) return launch1.promise
          if (ensureCalls === 2) return launch2.promise
          const pub = deriveAccountSigningKey(key).publicKey
          return Promise.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: `sess-${pub.slice(0, 6)}`,
          })
        },
        info: () => {
          infoEntered.resolve()
          return infoGate.promise
        },
      })

      const c1 = harness.account.connect(KEY_1)
      const c2 = harness.account.connect(KEY_1)
      launch2.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-launch-2',
      })
      const s2 = await c2
      expect(s2.accountId).toBe(ACC_1)
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }
      launch1.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-launch-1',
      })
      const s1 = await c1
      expect(s1.accountId).toBe(ACC_1)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }

      const checking = harness.account.check(KEY_1)
      await infoEntered.promise
      const routine = await harness.account.connect(KEY_1)
      expect(routine.accountId).toBe(ACC_1)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }

      infoGate.resolve(makeInfo(ACC_1, PUB_1, 'suspended'))
      expect(await checking).toEqual({ state: 'suspended', accountId: ACC_1 })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'suspended',
      })
      expect(harness.noteStatus).toHaveBeenCalledWith(PUB_1, 'suspended')
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }

      await harness.account.rekeyed(KEY_1, KEY_2, { accountId: ACC_1 })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_1,
        status: 'suspended',
      })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }
      const afterRekey = await harness.account.connect(KEY_2)
      expect(afterRekey.accountId).toBe(ACC_1)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('keeps concurrent connect/check from clobbering active rekeyed/changeKey/close and allows post-mutation retries', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x7d)
      const repointGate = deferred<boolean>()
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        repoint: () => repointGate.promise,
        ensure: async () => ({
          accountId: ACC_1,
          status: 'active',
          sessionId: 'sess-rekeyed',
        }),
      })

      const rekeying = harness.account.rekeyed(KEY_1, KEY_2, {
        accountId: ACC_1,
      })
      await expect(harness.account.connect(KEY_1)).rejects.toMatchObject({
        failure: 'cancelled',
      })
      expect(await harness.account.check(KEY_1)).toEqual({
        state: 'offline',
        accountId: null,
        lastStatus: null,
      })
      harness.account.noteStatus(PUB_1, 'suspended')

      repointGate.resolve(true)
      await rekeying
      expect(harness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_1,
        status: 'active',
      })

      await expect(harness.account.connect(KEY_2)).resolves.toMatchObject({
        accountId: ACC_1,
      })

      const swapGate = deferred<void>()
      const closeGate = deferred<void>()
      const mutationHarness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        changeKey: async (swap) => {
          await swapGate.promise
          return swap()
        },
        close: () => closeGate.promise,
      })

      const changing = mutationHarness.account.changeKey(async () => 'ok')
      await expect(
        mutationHarness.account.connect(KEY_1)
      ).rejects.toMatchObject({
        failure: 'cancelled',
      })
      expect(await mutationHarness.account.check(KEY_1)).toEqual({
        state: 'offline',
        accountId: null,
        lastStatus: null,
      })
      swapGate.resolve()
      await expect(changing).resolves.toBe('ok')
      expect(mutationHarness.getStored()).toBeNull()
      await expect(
        mutationHarness.account.connect(KEY_2)
      ).resolves.toMatchObject({
        accountId: ACC_2,
      })

      const closing = mutationHarness.account.close()
      await expect(
        mutationHarness.account.connect(KEY_2)
      ).rejects.toMatchObject({
        failure: 'cancelled',
      })
      closeGate.resolve()
      await closing
      expect(mutationHarness.getStored()).toBeNull()
      await expect(
        mutationHarness.account.connect(KEY_1)
      ).resolves.toMatchObject({
        accountId: ACC_1,
      })
    })

    it('fences abandoned rekeyed and close when superseded by forget so subsequent connect succeeds cleanly', async () => {
      const lifecycle = createOptionalLifecycle(ACC_3, 0x7e)
      const repointGate = deferred<boolean>()
      const closeGate = deferred<void>()
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        repoint: () => repointGate.promise,
        close: () => closeGate.promise,
      })

      const abandonedRekey = harness.account.rekeyed(KEY_1, KEY_2, {
        accountId: ACC_1,
      })
      harness.account.forget()
      await expect(harness.account.connect(KEY_3)).resolves.toMatchObject({
        accountId: ACC_3,
      })
      if (lifecycle) {
        await expect(lifecycle.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
      }

      repointGate.resolve(true)
      await expect(abandonedRekey).rejects.toMatchObject({
        failure: 'cancelled',
      })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_3,
        accountId: ACC_3,
        status: 'active',
      })
      expect(harness.getLastAccount()).toBe(ACC_3)
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      const abandonedClose = harness.account.close()
      harness.account.forget()
      await expect(harness.account.connect(KEY_2)).resolves.toMatchObject({
        accountId: ACC_2,
      })
      if (lifecycle) {
        await expect(lifecycle.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
      }
      closeGate.resolve()
      await abandonedClose
      expect(harness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_2,
        status: 'active',
      })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }
    })

    it('preserves legitimate disabled backoff, explicit retries, and onKeyChanged reconnects', async () => {
      let now = 1_000
      let failDisabled = true
      const lifecycle = createOptionalLifecycle(ACC_1, 0x7f)
      let onKeyChangedPromise: Promise<unknown> | null = null
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        now: () => now,
        ensure: async (key) => {
          if (failDisabled) throw new HttpError('server', 503, 'disabled')
          const pub = deriveAccountSigningKey(key).publicKey
          return {
            accountId: pub === PUB_1 ? ACC_1 : ACC_2,
            status: 'active',
            sessionId: 'sess-ok',
          }
        },
        onKeyChanged: () => {
          onKeyChangedPromise = harness.account.connect(KEY_2)
        },
      })

      await expect(harness.account.connect(KEY_1)).rejects.toMatchObject({
        failure: 'unavailable',
      })
      await expect(harness.account.connect(KEY_1)).rejects.toMatchObject({
        failure: 'unavailable',
      })
      expect(harness.ensure).toHaveBeenCalledTimes(1)

      failDisabled = false
      await expect(
        harness.account.connect(KEY_1, { retry: true })
      ).resolves.toMatchObject({ accountId: ACC_1 })
      expect(harness.ensure).toHaveBeenCalledTimes(2)

      now += ACCOUNTS_UNAVAILABLE_RETRY_MS + 1
      await harness.account.changeKey(async () => 'done')
      expect(onKeyChangedPromise).not.toBeNull()
      await expect(onKeyChangedPromise).resolves.toMatchObject({
        accountId: ACC_2,
      })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_2,
        status: 'active',
      })
    })

    it('cancels cold-launch older same-key connect for another account after a newer connect establishes identity', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x80)
      const slow = deferred<AccountSessionInfo>()
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
      })
      harness.ensure.mockImplementationOnce(() => slow.promise)

      const first = harness.account.connect(KEY_1)
      await expect(harness.account.connect(KEY_1)).resolves.toMatchObject({
        accountId: ACC_1,
      })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      slow.resolve({
        accountId: ACC_2,
        status: 'suspended',
        sessionId: 'sess-stale-other-acc',
      })
      await expect(first).rejects.toMatchObject({ failure: 'cancelled' })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      })
      expect(harness.getLastAccount()).toBe(ACC_1)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('fences stale same-key opposing successes after routine connect and info', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x81)
      const slowConnect = deferred<AccountSessionInfo>()
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
      })
      harness.ensure.mockImplementationOnce(() => slowConnect.promise)

      const first = harness.account.connect(KEY_1)
      await expect(harness.account.connect(KEY_1)).resolves.toMatchObject({
        accountId: ACC_1,
      })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      slowConnect.resolve({
        accountId: ACC_2,
        status: 'suspended',
        sessionId: 'sess-stale-opposing',
      })
      await expect(first).rejects.toMatchObject({ failure: 'cancelled' })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      })
      expect(harness.getLastAccount()).toBe(ACC_1)
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }

      const slowInfo = deferred<ServerAccountInfo>()
      const infoEntered = deferred<void>()
      const infoLifecycle = createOptionalLifecycle(ACC_1, 0x82)
      const infoHarness = createHarness({
        commitmentLifecycle: infoLifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        info: () => {
          infoEntered.resolve()
          return slowInfo.promise
        },
      })

      const checking = infoHarness.account.check(KEY_1)
      await infoEntered.promise
      await expect(infoHarness.account.connect(KEY_1)).resolves.toMatchObject({
        accountId: ACC_1,
      })
      if (infoLifecycle) {
        expect(await infoLifecycle.load()).not.toBeNull()
      }

      slowInfo.resolve(makeInfo(ACC_2, PUB_2, 'suspended'))
      expect(await checking).toEqual({
        state: 'offline',
        accountId: null,
        lastStatus: null,
      })
      expect(infoHarness.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      })
      expect(infoHarness.getLastAccount()).toBe(ACC_1)
      expect(infoHarness.noteStatus).not.toHaveBeenCalled()
      if (infoLifecycle) {
        expect(infoLifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('does not regress status when an older connect resolves after a newer retry connect', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x83)
      const slow = deferred<AccountSessionInfo>()
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
      })
      await harness.account.connect(KEY_1)
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      harness.ensure.mockImplementationOnce(() => slow.promise)
      const first = harness.account.connect(KEY_1)
      await expect(
        harness.account.connect(KEY_1, { retry: true })
      ).resolves.toMatchObject({ accountId: ACC_1 })

      slow.resolve({
        accountId: ACC_1,
        status: 'suspended',
        sessionId: 'sess-old-status',
      })
      await expect(first).resolves.toMatchObject({ accountId: ACC_1 })
      expect(harness.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      })
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }
    })

    it('fences awaited info when noteStatus updates status mid-flight while allowing subsequent fresh check', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x84)
      const slow = deferred<ServerAccountInfo>()
      const started = deferred<void>()
      let infoCalls = 0
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        info: () => {
          infoCalls += 1
          if (infoCalls === 1) {
            started.resolve()
            return slow.promise
          }
          return Promise.resolve(makeInfo(ACC_1, PUB_1, 'active'))
        },
      })

      const first = harness.account.check(KEY_1)
      await started.promise
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      harness.account.noteStatus(PUB_1, 'suspended')
      expect(harness.getStored()?.status).toBe('suspended')

      slow.resolve(makeInfo(ACC_1, PUB_1, 'active'))
      expect(await first).toEqual({
        state: 'offline',
        accountId: null,
        lastStatus: null,
      })
      expect(harness.getStored()?.status).toBe('suspended')
      expect(harness.noteStatus).not.toHaveBeenCalled()
      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()).not.toBeNull()
      }

      expect(await harness.account.check(KEY_1)).toEqual({
        state: 'active',
        accountId: ACC_1,
      })
      expect(harness.getStored()?.status).toBe('active')
      expect(harness.noteStatus).toHaveBeenCalledTimes(1)
      expect(harness.noteStatus).toHaveBeenCalledWith(PUB_1, 'active')
    })

    it('cancels connect, ensure, and check when forget runs between ensure resolution and outer return', async () => {
      const connectLifecycle = createOptionalLifecycle(ACC_1, 0x85)
      const slowConnect = deferred<AccountSessionInfo>()
      const connectHarness = createHarness({
        commitmentLifecycle: connectLifecycle,
      })
      connectHarness.ensure.mockImplementationOnce(() => slowConnect.promise)
      const connecting = connectHarness.account.connect(KEY_1)
      slowConnect.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-micro-connect',
      })
      queueMicrotask(() => connectHarness.account.forget())
      await expect(connecting).rejects.toMatchObject({ failure: 'cancelled' })
      expect(connectHarness.getStored()).toBeNull()

      const ensureLifecycle = createOptionalLifecycle(ACC_1, 0x86)
      const slowEnsure = deferred<AccountSessionInfo>()
      const ensureHarness = createHarness({
        commitmentLifecycle: ensureLifecycle,
      })
      ensureHarness.ensure.mockImplementationOnce(() => slowEnsure.promise)
      const ensuring = ensureHarness.account.ensure(KEY_1)
      slowEnsure.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-micro-ensure',
      })
      queueMicrotask(() => ensureHarness.account.forget())
      await expect(ensuring).resolves.toBeNull()
      expect(ensureHarness.getStored()).toBeNull()

      const checkLifecycle = createOptionalLifecycle(ACC_1, 0x87)
      const slowCheck = deferred<AccountSessionInfo>()
      const infoSpy = vi.fn(async () => makeInfo(ACC_1, PUB_1, 'active'))
      const checkHarness = createHarness({
        commitmentLifecycle: checkLifecycle,
        info: infoSpy,
      })
      checkHarness.ensure.mockImplementationOnce(() => slowCheck.promise)
      const checking = checkHarness.account.check(KEY_1)
      slowCheck.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-micro-check',
      })
      queueMicrotask(() => checkHarness.account.forget())
      expect(await checking).toEqual({
        state: 'offline',
        accountId: null,
        lastStatus: null,
      })
      expect(infoSpy).not.toHaveBeenCalled()
      expect(checkHarness.getStored()).toBeNull()

      const noInfoCheckLifecycle = createOptionalLifecycle(ACC_1, 0x88)
      const slowNoInfo = deferred<AccountSessionInfo>()
      const noInfoHarness = createHarness({
        commitmentLifecycle: noInfoCheckLifecycle,
      })
      noInfoHarness.ensure.mockImplementationOnce(() => slowNoInfo.promise)
      const checkingNoInfo = noInfoHarness.account.check(KEY_1)
      slowNoInfo.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-micro-noinfo',
      })
      queueMicrotask(() => noInfoHarness.account.forget())
      expect(await checkingNoInfo).toEqual({
        state: 'offline',
        accountId: null,
        lastStatus: null,
      })
      expect(noInfoHarness.getStored()).toBeNull()
    })

    it('fences superseded pending changeKey callback after forget before swap without clearing newer storage', async () => {
      const lifecycle = createOptionalLifecycle(ACC_2, 0x89)
      const preSwapGate = deferred<void>()
      const swapSpy = vi.fn(async () => 'stale-swap')
      const onKeyChanged = vi.fn()
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        changeKey: async (swap) => {
          await preSwapGate.promise
          return swap()
        },
        onKeyChanged,
      })

      const changing = harness.account.changeKey(swapSpy)
      harness.account.forget()
      await expect(harness.account.connect(KEY_2)).resolves.toMatchObject({
        accountId: ACC_2,
      })
      if (lifecycle) {
        await expect(lifecycle.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
      }

      preSwapGate.resolve()
      await expect(changing).rejects.toMatchObject({ failure: 'cancelled' })
      expect(swapSpy).not.toHaveBeenCalled()
      expect(onKeyChanged).not.toHaveBeenCalled()
      expect(harness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_2,
        status: 'active',
      })
      expect(harness.getLastAccount()).toBe(ACC_2)
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      const duringSwapGate = deferred<string>()
      const swapEntered = deferred<void>()
      const onKeyChanged2 = vi.fn()
      const duringLifecycle = createOptionalLifecycle(ACC_3, 0x8a)
      const duringHarness = createHarness({
        commitmentLifecycle: duringLifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        onKeyChanged: onKeyChanged2,
      })

      const changingDuring = duringHarness.account.changeKey(() => {
        swapEntered.resolve()
        return duringSwapGate.promise
      })
      await swapEntered.promise
      duringHarness.account.forget()
      await expect(duringHarness.account.connect(KEY_3)).resolves.toMatchObject(
        { accountId: ACC_3 }
      )
      if (duringLifecycle) {
        await expect(duringLifecycle.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
      }

      duringSwapGate.resolve('late-result')
      await expect(changingDuring).rejects.toMatchObject({
        failure: 'cancelled',
      })
      expect(onKeyChanged2).not.toHaveBeenCalled()
      expect(duringHarness.getStored()).toEqual({
        accountPub: PUB_3,
        accountId: ACC_3,
        status: 'active',
      })
      if (duringLifecycle) {
        expect(await duringLifecycle.load()).not.toBeNull()
      }
    })

    it('keeps lifecycle fenced across overlapping changeKey/changeKey and changeKey/rekeyed in both completion orders', async () => {
      const ckLifecycle1 = createOptionalLifecycle(ACC_1, 0x8b)
      const ckGate1 = deferred<void>()
      const ckGate2 = deferred<void>()
      let ckCalls = 0
      const swap1 = vi.fn(async () => 'swap-1')
      const swap2 = vi.fn(async () => 'swap-2')
      const onKeyChanged1 = vi.fn()
      const ckHarness1 = createHarness({
        commitmentLifecycle: ckLifecycle1,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        changeKey: async (swap) => {
          ckCalls += 1
          await (ckCalls === 1 ? ckGate1.promise : ckGate2.promise)
          return swap()
        },
        onKeyChanged: onKeyChanged1,
      })

      const firstCk = ckHarness1.account.changeKey(swap1)
      const secondCk = ckHarness1.account.changeKey(swap2)

      ckGate1.resolve()
      await expect(firstCk).rejects.toMatchObject({ failure: 'cancelled' })
      expect(swap1).not.toHaveBeenCalled()
      expect(onKeyChanged1).not.toHaveBeenCalled()
      if (ckLifecycle1) {
        await expect(ckLifecycle1.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
        await expect(
          ckLifecycle1.createSigner({ getAccountRoot: () => KEY_1 })
        ).rejects.toMatchObject({ code: 'transition_in_progress' })
      }

      ckGate2.resolve()
      await expect(secondCk).resolves.toBe('swap-2')
      expect(swap2).toHaveBeenCalledTimes(1)
      expect(onKeyChanged1).toHaveBeenCalledTimes(1)
      if (ckLifecycle1) {
        expect(await ckLifecycle1.load()).not.toBeNull()
      }

      const ckLifecycle2 = createOptionalLifecycle(ACC_1, 0x8c)
      const activeSwap1 = deferred<string>()
      const swap1Entered = deferred<void>()
      const onKeyChanged2 = vi.fn()
      const ckHarness2 = createHarness({
        commitmentLifecycle: ckLifecycle2,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        onKeyChanged: onKeyChanged2,
      })

      const runningCk1 = ckHarness2.account.changeKey(() => {
        swap1Entered.resolve()
        return activeSwap1.promise
      })
      await swap1Entered.promise
      await expect(
        ckHarness2.account.changeKey(async () => 'swap-2-fast')
      ).resolves.toBe('swap-2-fast')
      expect(onKeyChanged2).toHaveBeenCalledTimes(1)
      if (ckLifecycle2) {
        await expect(ckLifecycle2.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
        await expect(
          ckLifecycle2.createSigner({ getAccountRoot: () => KEY_1 })
        ).rejects.toMatchObject({ code: 'transition_in_progress' })
      }

      activeSwap1.resolve('swap-1-late')
      await expect(runningCk1).rejects.toMatchObject({ failure: 'cancelled' })
      expect(onKeyChanged2).toHaveBeenCalledTimes(1)
      if (ckLifecycle2) {
        expect(await ckLifecycle2.load()).not.toBeNull()
      }

      for (const order of ['changeKeyFirst', 'rekeyedFirst'] as const) {
        const mixLifecycle = createOptionalLifecycle(ACC_1, 0x8d)
        const ckPreGate = deferred<void>()
        const rekeyGate = deferred<boolean>()
        const mixSwap = vi.fn(async () => 'mix-swap')
        const mixOnKeyChanged = vi.fn()
        const mixHarness = createHarness({
          commitmentLifecycle: mixLifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
          initialLastAccountId: ACC_1,
          changeKey: async (swap) => {
            await ckPreGate.promise
            return swap()
          },
          repoint: () => rekeyGate.promise,
          onKeyChanged: mixOnKeyChanged,
        })

        if (order === 'changeKeyFirst') {
          const ck = mixHarness.account.changeKey(mixSwap)
          const rk = mixHarness.account.rekeyed(KEY_1, KEY_2, {
            accountId: ACC_1,
          })

          ckPreGate.resolve()
          await expect(ck).rejects.toMatchObject({ failure: 'cancelled' })
          expect(mixSwap).not.toHaveBeenCalled()
          expect(mixOnKeyChanged).not.toHaveBeenCalled()
          if (mixLifecycle) {
            await expect(mixLifecycle.load()).rejects.toMatchObject({
              code: 'transition_in_progress',
            })
            await expect(
              mixLifecycle.createSigner({ getAccountRoot: () => KEY_2 })
            ).rejects.toMatchObject({ code: 'transition_in_progress' })
          }

          rekeyGate.resolve(true)
          await rk
          expect(mixHarness.getStored()).toEqual({
            accountPub: PUB_2,
            accountId: ACC_1,
            status: 'active',
          })
          if (mixLifecycle) {
            expect(await mixLifecycle.load()).not.toBeNull()
          }
        } else {
          const rk = mixHarness.account.rekeyed(KEY_1, KEY_2, {
            accountId: ACC_1,
          })
          const ck = mixHarness.account.changeKey(mixSwap)

          rekeyGate.resolve(true)
          await expect(rk).rejects.toMatchObject({ failure: 'cancelled' })
          if (mixLifecycle) {
            await expect(mixLifecycle.load()).rejects.toMatchObject({
              code: 'transition_in_progress',
            })
          }

          ckPreGate.resolve()
          await expect(ck).resolves.toBe('mix-swap')
          expect(mixSwap).toHaveBeenCalledTimes(1)
          expect(mixOnKeyChanged).toHaveBeenCalledTimes(1)
          expect(mixHarness.getStored()).toBeNull()
          if (mixLifecycle) {
            expect(await mixLifecycle.load()).not.toBeNull()
          }
        }
      }

      const swapDuringRekeyLifecycle = createOptionalLifecycle(ACC_1, 0x8e)
      const swapFinishGate = deferred<string>()
      const swapStarted = deferred<void>()
      const swapOnKeyChanged = vi.fn()
      const swapDuringRekeyHarness = createHarness({
        commitmentLifecycle: swapDuringRekeyLifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        onKeyChanged: swapOnKeyChanged,
      })

      const activeCk = swapDuringRekeyHarness.account.changeKey(() => {
        swapStarted.resolve()
        return swapFinishGate.promise
      })
      await swapStarted.promise
      await swapDuringRekeyHarness.account.rekeyed(KEY_1, KEY_2, {
        accountId: ACC_1,
      })
      expect(swapDuringRekeyHarness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_1,
      })
      if (swapDuringRekeyLifecycle) {
        await expect(swapDuringRekeyLifecycle.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
      }

      swapFinishGate.resolve('late-swap')
      await expect(activeCk).rejects.toMatchObject({ failure: 'cancelled' })
      expect(swapOnKeyChanged).not.toHaveBeenCalled()
      expect(swapDuringRekeyHarness.getStored()).toEqual({
        accountPub: PUB_2,
        accountId: ACC_1,
      })
      if (swapDuringRekeyLifecycle) {
        expect(await swapDuringRekeyLifecycle.load()).not.toBeNull()
      }
    })

    it('fences older routine connect and info failures after a newer routine connect succeeds without retry', async () => {
      for (const failure of [
        new HttpError('server', 503, 'disabled'),
        new AccountSessionError('keyRetired'),
        new AccountSessionError('signedOut'),
      ]) {
        const lifecycle = createOptionalLifecycle(ACC_1, 0x8f)
        const slowConnect = deferred<AccountSessionInfo>()
        const harness = createHarness({
          commitmentLifecycle: lifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
          initialLastAccountId: ACC_1,
        })
        if (lifecycle) {
          expect(await lifecycle.load()).not.toBeNull()
        }

        harness.ensure.mockImplementationOnce(() => slowConnect.promise)
        const older = harness.account.connect(KEY_1)
        await expect(harness.account.connect(KEY_1)).resolves.toMatchObject({
          accountId: ACC_1,
        })

        slowConnect.reject(failure)
        await expect(older).rejects.toMatchObject({ failure: 'cancelled' })
        expect(harness.getStored()).toEqual({
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        })
        if (lifecycle) {
          expect(lifecycle.getCurrentCommitment()).not.toBeNull()
        }

        const infoLifecycle = createOptionalLifecycle(ACC_1, 0x90)
        const slowInfo = deferred<ServerAccountInfo>()
        const infoEntered = deferred<void>()
        const infoHarness = createHarness({
          commitmentLifecycle: infoLifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
          initialLastAccountId: ACC_1,
          info: () => {
            infoEntered.resolve()
            return slowInfo.promise
          },
        })
        if (infoLifecycle) {
          expect(await infoLifecycle.load()).not.toBeNull()
        }

        const olderCheck = infoHarness.account.check(KEY_1)
        await infoEntered.promise
        await expect(infoHarness.account.connect(KEY_1)).resolves.toMatchObject(
          { accountId: ACC_1 }
        )

        slowInfo.reject(failure)
        expect(await olderCheck).toEqual({
          state: 'offline',
          accountId: null,
          lastStatus: null,
        })
        expect(infoHarness.getStored()).toEqual({
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        })
        if (infoLifecycle) {
          expect(infoLifecycle.getCurrentCommitment()).not.toBeNull()
        }
      }
    })

    it('fences same-public-key external accountId replacement during cold and null-id connects', async () => {
      for (const initialStorage of [
        null,
        {
          accountPub: PUB_1,
          accountId: null,
          unavailableUntil: 0,
        } satisfies CachedServerAccount,
      ]) {
        const lifecycle = createOptionalLifecycle(ACC_2, 0x91)
        const ensureGate = deferred<AccountSessionInfo>()
        const harness = createHarness({
          commitmentLifecycle: lifecycle,
          initialStorage,
          ensure: () => ensureGate.promise,
        })

        const connecting = harness.account.connect(
          KEY_1,
          initialStorage ? { retry: true } : {}
        )
        harness.setStored({
          accountPub: PUB_1,
          accountId: ACC_2,
          status: 'suspended',
        })

        ensureGate.resolve({
          accountId: ACC_1,
          status: 'active',
          sessionId: 'sess-stale-cold',
        })
        await expect(connecting).rejects.toMatchObject({ failure: 'cancelled' })
        expect(harness.getStored()).toEqual({
          accountPub: PUB_1,
          accountId: ACC_2,
          status: 'suspended',
        })
        if (lifecycle) {
          expect(await lifecycle.load()).not.toBeNull()
        }
      }
    })

    it('keeps the new commitment when a cold concurrent session confirms the same switch', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1)
      const h = createHarness({
        initialLastAccountId: ACC_2,
        commitmentLifecycle: lifecycle,
      })
      const slow = deferred<AccountSessionInfo>()
      h.ensure.mockImplementationOnce(() => slow.promise)
      const older = h.account.connect(KEY_1)
      await h.account.connect(KEY_1)
      if (lifecycle) expect(await lifecycle.load()).not.toBeNull()
      slow.resolve({ accountId: ACC_1, status: 'active', sessionId: 'older' })
      await expect(older).resolves.toMatchObject({ accountId: ACC_1 })
      if (lifecycle) expect(lifecycle.getCurrentCommitment()).not.toBeNull()
    })

    it.each(['keyRetired', 'signedOut'] as const)(
      'retains %s teardown when status changes during session opening',
      async (failure) => {
        const lifecycle = createOptionalLifecycle(ACC_1)
        const h = createHarness({
          commitmentLifecycle: lifecycle,
          initialStorage: {
            accountPub: PUB_1,
            accountId: ACC_1,
            status: 'active',
          },
        })
        if (lifecycle) expect(await lifecycle.load()).not.toBeNull()
        h.ensure.mockRejectedValueOnce(new AccountSessionError(failure))
        const opening = h.account.connect(KEY_1)
        h.account.noteStatus(PUB_1, 'suspended')
        await expect(opening).rejects.toMatchObject({ failure })
        if (lifecycle) expect(lifecycle.getCurrentCommitment()).toBeNull()
      }
    )

    it('preserves upgrade and disabled failures across status notifications', async () => {
      const h = createHarness({
        commitmentLifecycle: createOptionalLifecycle(ACC_1),
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
      })
      h.ensure.mockRejectedValueOnce(
        new HttpError('client', 426, 'upgrade_required')
      )
      const checking = h.account.check(KEY_1)
      h.account.noteStatus(PUB_1, 'suspended')
      await expect(checking).resolves.toMatchObject({ state: 'updateRequired' })
      h.ensure.mockRejectedValueOnce(new HttpError('server', 503, 'disabled'))
      const switched = h.account.check(KEY_2)
      h.account.noteStatus(PUB_1, 'active')
      expect(h.getStored()?.status).toBe('suspended')
      await expect(switched).resolves.toEqual({
        state: 'unavailable',
        accountId: null,
      })
      expect(h.getStored()?.accountPub).toBe(PUB_2)
    })

    it('honors session termination during an info request after a status notification', async () => {
      const started = deferred<void>()
      const slow = deferred<ServerAccountInfo>()
      const lifecycle = createOptionalLifecycle(ACC_1)
      const h = createHarness({
        commitmentLifecycle: lifecycle,
        info: () => {
          started.resolve()
          return slow.promise
        },
      })
      const checking = h.account.check(KEY_1)
      await started.promise
      if (lifecycle) expect(await lifecycle.load()).not.toBeNull()
      h.account.noteStatus(PUB_1, 'suspended')
      slow.reject(new AccountSessionError('signedOut'))
      await expect(checking).resolves.toMatchObject({
        accountId: ACC_1,
        lastStatus: 'suspended',
      })
      if (lifecycle) expect(lifecycle.getCurrentCommitment()).toBeNull()
    })

    it('lets a newer successful open replace only an older internal disabled backoff', async () => {
      for (const initialStorage of [
        null,
        { accountPub: PUB_1, accountId: null, unavailableUntil: 1 },
        { accountPub: PUB_1, accountId: ACC_1 },
        { accountPub: PUB_2, accountId: ACC_2 },
      ]) {
        for (const external of [false, true]) {
          const h = createHarness({
            initialStorage,
            commitmentLifecycle: createOptionalLifecycle(ACC_1),
          })
          const next = deferred<AccountSessionInfo>()
          h.ensure.mockRejectedValueOnce(
            toAccountSessionError(new HttpError('server', 503, 'disabled'))
          )
          h.ensure.mockImplementationOnce(() => next.promise)
          const earlier = h.account.connect(KEY_1)
          const retry = h.account.connect(KEY_1, { retry: true })
          await expect(earlier).rejects.toMatchObject({
            failure: 'unavailable',
          })
          expect(h.getStored()?.unavailableUntil).toBe(
            1_000 + ACCOUNTS_UNAVAILABLE_RETRY_MS
          )
          const replacement = {
            accountPub: PUB_1,
            accountId: null,
            unavailableUntil: 50_000,
          }
          if (external) h.setStored(replacement)
          next.resolve({
            accountId: ACC_1,
            status: 'active',
            sessionId: 'retry',
          })
          if (external) {
            await expect(retry).rejects.toMatchObject({ failure: 'cancelled' })
            expect(h.getStored()).toEqual(replacement)
          } else {
            await expect(retry).resolves.toMatchObject({ accountId: ACC_1 })
            expect(h.getStored()).toEqual({
              accountPub: PUB_1,
              accountId: ACC_1,
              status: 'active',
            })
          }
        }
      }
    })

    it('respects an external backoff even on an explicit retry', async () => {
      for (const initialStorage of [
        null,
        { accountPub: PUB_1, accountId: null, unavailableUntil: 1 },
        { accountPub: PUB_1, accountId: ACC_1 },
        { accountPub: PUB_2, accountId: ACC_2 },
      ]) {
        const h = createHarness({
          initialStorage,
          commitmentLifecycle: createOptionalLifecycle(),
        })
        const pending = h.account.connect(KEY_1, { retry: true })
        const replacement = {
          accountPub: PUB_1,
          accountId: null,
          unavailableUntil: 50_000,
        }
        h.setStored(replacement)
        await expect(pending).rejects.toMatchObject({ failure: 'cancelled' })
        expect(h.getStored()).toEqual(replacement)
      }
    })

    it('does not attribute a replacement after a wipe to an earlier session', async () => {
      const h = createHarness({
        commitmentLifecycle: createOptionalLifecycle(),
      })
      await h.account.connect(KEY_1)
      h.setStored(null)
      const pending = h.account.connect(KEY_1)
      h.setStored({ accountPub: PUB_1, accountId: ACC_1, status: 'suspended' })
      await expect(pending).rejects.toMatchObject({ failure: 'cancelled' })
      expect(h.getStored()?.status).toBe('suspended')
    })

    it('prioritizes a newer explicit account during cold connection', async () => {
      const h = createHarness({
        commitmentLifecycle: createOptionalLifecycle(),
      })
      const slow = deferred<AccountSessionInfo>()
      const older = h.account.connect(KEY_1)
      h.ensure.mockImplementationOnce(() => slow.promise)
      const targeted = h.account.connect(KEY_1, { accountId: ACC_2 })
      await expect(older).rejects.toMatchObject({ failure: 'cancelled' })
      expect(h.getStored()).toBeNull()
      slow.resolve({ accountId: ACC_2, status: 'active', sessionId: 'newer' })
      await expect(targeted).resolves.toMatchObject({ accountId: ACC_2 })
      expect(h.getStored()?.accountId).toBe(ACC_2)
    })

    it('returns unavailable without changing storage when the backoff clock fails', async () => {
      const h = createHarness({
        commitmentLifecycle: createOptionalLifecycle(),
        now: () => {
          throw new Error('clock')
        },
      })
      await h.account.connect(KEY_1)
      const saved = h.getStored()
      h.ensure.mockRejectedValueOnce(new HttpError('server', 503, 'disabled'))
      await expect(h.account.check(KEY_1)).resolves.toMatchObject({
        state: 'unavailable',
      })
      expect(h.getStored()).toEqual(saved)
    })

    it('recognizes disabled after the session layer normalizes the HTTP refusal', async () => {
      const h = createHarness({
        commitmentLifecycle: createOptionalLifecycle(ACC_1),
      })
      await h.account.connect(KEY_1)
      const slow = deferred<AccountSessionInfo>()
      h.ensure.mockImplementationOnce(() => slow.promise)
      const older = h.account.connect(KEY_1)
      h.ensure.mockRejectedValueOnce(
        toAccountSessionError(new HttpError('server', 503, 'disabled'))
      )
      await expect(h.account.check(KEY_1)).resolves.toEqual({
        state: 'unavailable',
        accountId: null,
      })
      slow.resolve({ accountId: ACC_1, status: 'active', sessionId: 'stale' })
      await expect(older).rejects.toMatchObject({ failure: 'cancelled' })
      expect(h.getStored()).toEqual({
        accountPub: PUB_1,
        accountId: null,
        unavailableUntil: 1_000 + ACCOUNTS_UNAVAILABLE_RETRY_MS,
      })
    })

    it('invalidates earlier connects when another open observes external identity replacement', async () => {
      for (const intermediate of [
        null,
        { accountPub: PUB_1, accountId: ACC_2 },
        { accountPub: PUB_1, accountId: null, unavailableUntil: 50_000 },
      ]) {
        const h = createHarness({
          commitmentLifecycle: createOptionalLifecycle(ACC_1),
        })
        await h.account.connect(KEY_1)
        const slow = deferred<AccountSessionInfo>()
        h.ensure.mockImplementationOnce(() => slow.promise)
        const before = h.account.connect(KEY_1)
        h.setStored(intermediate)
        const after = h.account.connect(KEY_1)
        h.setStored({
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'suspended',
        })
        await expect(after).rejects.toMatchObject({
          failure:
            intermediate?.accountId === null ? 'unavailable' : 'cancelled',
        })
        slow.resolve({ accountId: ACC_1, status: 'active', sessionId: 'old' })
        await expect(before).rejects.toMatchObject({ failure: 'cancelled' })
        expect(h.getStored()?.status).toBe('suspended')
      }
    })

    it('ignores a delayed blank public key after a fresh identity confirmation', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1)
      const slow = deferred<ServerAccountInfo>()
      const started = deferred<void>()
      const h = createHarness({
        commitmentLifecycle: lifecycle,
        info: () => {
          started.resolve()
          return slow.promise
        },
      })
      const check = h.account.check(KEY_1)
      await started.promise
      await h.account.connect(KEY_1)
      if (lifecycle) expect(await lifecycle.load()).not.toBeNull()
      slow.resolve(makeInfo(ACC_1, '', 'suspended'))
      expect((await check).accountId).toBeNull()
      expect(h.getStored()?.status).toBe('active')
      if (lifecycle) expect(lifecycle.getCurrentCommitment()).not.toBeNull()
    })

    it('releases transition handle if deps.now throws during unavailable backoff check', async () => {
      const lifecycle = createOptionalLifecycle(ACC_1, 0x92)
      let throwNow = true
      const harness = createHarness({
        commitmentLifecycle: lifecycle,
        initialStorage: {
          accountPub: PUB_1,
          accountId: null,
          unavailableUntil: 50_000,
        },
        now: () => {
          if (throwNow) throw new Error('clock boom')
          return 1_000
        },
      })

      await expect(harness.account.connect(KEY_1)).rejects.toThrow('clock boom')
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }

      throwNow = false
      await expect(
        harness.account.connect(KEY_1, { retry: true })
      ).resolves.toMatchObject({ accountId: ACC_1 })
      if (lifecycle) {
        expect(await lifecycle.load()).not.toBeNull()
      }
    })
  }
)

describe('serverAccount teardown safety and external storage drift', () => {
  it('keeps forget and close teardown safe with broken async gates while fencing late in-flight responses', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      const brokenGate: AccountCommitmentLifecycleGate = {
        invalidate: (() =>
          Promise.reject(new Error('gate invalidate boom'))) as never,
        beginTransition: (() =>
          Promise.reject(new Error('gate begin boom'))) as never,
        dispose: (() =>
          Promise.reject(new Error('gate dispose boom'))) as never,
      }
      const ensureGate = deferred<AccountSessionInfo>()
      const closeGate = deferred<void>()
      const harness = createHarness({
        commitmentLifecycle: brokenGate,
        initialStorage: {
          accountPub: PUB_1,
          accountId: ACC_1,
          status: 'active',
        },
        initialLastAccountId: ACC_1,
        ensure: () => ensureGate.promise,
        close: () => closeGate.promise,
      })

      const lateConnect = harness.account.connect(KEY_1)
      const closing = harness.account.close()
      closeGate.reject(new Error('network close boom'))
      await expect(closing).resolves.toBeUndefined()
      expect(harness.getStored()).toBeNull()

      ensureGate.resolve({
        accountId: ACC_1,
        status: 'active',
        sessionId: 'sess-late',
      })
      await expect(lateConnect).rejects.toMatchObject({ failure: 'cancelled' })
      expect(harness.getStored()).toBeNull()

      harness.setStored({
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      })
      expect(() => harness.account.forget()).not.toThrow()
      expect(harness.getStored()).toBeNull()

      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('fences late connect and check responses when storage was replaced or cleared externally', async () => {
    const infoGate = deferred<ServerAccountInfo>()
    const infoEntered = deferred<void>()
    const harness = createHarness({
      initialStorage: {
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      },
      initialLastAccountId: ACC_1,
      info: () => {
        infoEntered.resolve()
        return infoGate.promise
      },
    })

    const checking = harness.account.check(KEY_1)
    await infoEntered.promise
    harness.setStored({
      accountPub: PUB_2,
      accountId: ACC_2,
      status: 'active',
    })
    infoGate.resolve(makeInfo(ACC_1, PUB_1, 'suspended'))

    expect(await checking).toEqual({
      state: 'offline',
      accountId: null,
      lastStatus: null,
    })
    expect(harness.getStored()).toEqual({
      accountPub: PUB_2,
      accountId: ACC_2,
      status: 'active',
    })
    expect(harness.noteStatus).not.toHaveBeenCalled()
  })

  it('preserves legitimate cancelled errors from sessions.ensure in check without losing cached account info', async () => {
    network.online = false
    const harness = createHarness({
      initialStorage: {
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'suspended',
      },
      initialLastAccountId: ACC_1,
      ensure: async () => {
        throw new HttpError('cancelled')
      },
    })

    expect(await harness.account.check(KEY_1)).toEqual({
      state: 'offline',
      accountId: ACC_1,
      lastStatus: 'suspended',
    })
  })

  it('does not downgrade newer noteStatus when an older same-key connect resolves later', async () => {
    const ensureGate = deferred<AccountSessionInfo>()
    const harness = createHarness({
      initialStorage: {
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      },
      initialLastAccountId: ACC_1,
      ensure: () => ensureGate.promise,
    })

    const connecting = harness.account.connect(KEY_1)
    harness.account.noteStatus(PUB_1, 'suspended')
    expect(harness.getStored()?.status).toBe('suspended')

    ensureGate.resolve({
      accountId: ACC_1,
      status: 'active',
      sessionId: 'sess-old-status',
    })
    await expect(connecting).resolves.toMatchObject({ accountId: ACC_1 })
    expect(harness.getStored()?.status).toBe('suspended')
  })

  it('does not invoke forward invalidation on a broken gate for stale drifted info after forget', async () => {
    const invalidate = vi.fn(() => {
      throw new Error('invalidate boom')
    })
    const brokenGate: AccountCommitmentLifecycleGate = {
      invalidate,
      beginTransition: () => {
        throw new Error('begin boom')
      },
      dispose: () => {
        throw new Error('dispose boom')
      },
    }
    const infoGate = deferred<ServerAccountInfo>()
    const infoEntered = deferred<void>()
    const harness = createHarness({
      commitmentLifecycle: brokenGate,
      initialStorage: {
        accountPub: PUB_1,
        accountId: ACC_1,
        status: 'active',
      },
      initialLastAccountId: ACC_1,
      info: () => {
        infoEntered.resolve()
        return infoGate.promise
      },
    })

    const checking = harness.account.check(KEY_1)
    await infoEntered.promise
    harness.account.forget()
    const callsAfterForget = invalidate.mock.calls.length

    infoGate.resolve(makeInfo(ACC_2, PUB_2, 'suspended'))
    expect(await checking).toEqual({
      state: 'offline',
      accountId: null,
      lastStatus: null,
    })
    expect(invalidate.mock.calls.length).toBe(callsAfterForget)
    expect(harness.getStored()).toBeNull()
  })
})
