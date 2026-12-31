import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeBase64Url, PQ_PROOF_SIZES } from '@shared/pq/proofs'
import { createWebAccountKey } from '@/lib/accountKey/webAccountKey'
import { sameBytes } from '@/lib/bytes'
import { HttpError } from '@/lib/http/request'
import type { SignedRequest } from '@/lib/serverAccount/client'
import {
  createAccountCommitmentLifecycle,
  type AuthoritativeCommittedAccountSnapshot,
} from '@/lib/serverAccount/committedAccountLifecycle'
import { accountPubOf } from '@/lib/serverAccount/keys'
import type { OpenedSession } from '@/lib/serverAccount/sessionClient'
import {
  createWebAccount,
  WEB_SIGNED_IN_HINT_KEY,
  WebSignInError,
  type KeyRetiredPending,
  type WebAccountDeps,
} from '@/lib/serverAccount/webAccount'
import type { WebTabMessage } from '@/lib/serverAccount/webTabs'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('expo-modules-core', () => ({
  Platform: { OS: 'web' },
  requireOptionalNativeModule: () => null,
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/http/online', () => ({
  getOnline: () => true,
  isKnownOffline: () => false,
}))

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeBytes = (length: number, seed: number): Uint8Array => {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i += 1) out[i] = (seed + i * 17) & 0xff
  return out
}

const openedFor = (
  accountId: string,
  sessionId: string,
  accessToken = `at-${sessionId}`
): OpenedSession => ({
  accountId,
  status: 'active',
  sessionId,
  accessToken,
  accessExpiresAt: 60_000,
  refreshToken: `rt-${sessionId}`,
  sessionExpiresAt: 360_000,
})

function installMemoryLocalStorage() {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, String(value))
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
    clear: () => {
      map.clear()
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
  vi.stubGlobal('localStorage', storage)
  return map
}

type HarnessOptions = {
  initialOwner?: string | null
  initialSession?: { accountId: string; sessionId?: string } | null
  initialKey?: Uint8Array | null
  initialPending?: KeyRetiredPending | null
  hasLocalData?: () => boolean | Promise<boolean>
  signUpKeyHeld?: WebAccountDeps['signUpKeyHeld']
  open?: WebAccountDeps['open']
  sessionsClose?: WebAccountDeps['sessions']['close']
  sessionsAdopt?: WebAccountDeps['sessions']['adopt']
  sessionsReady?: WebAccountDeps['sessions']['ready']
  accountKeyLoad?: WebAccountDeps['accountKey']['load']
  accountKeySave?: WebAccountDeps['accountKey']['save']
  accountKeySeal?: WebAccountDeps['accountKey']['seal']
  ownerRead?: WebAccountDeps['owner']['read']
  ownerWrite?: WebAccountDeps['owner']['write']
  markWipePending?: WebAccountDeps['markWipePending']
  wipe?: WebAccountDeps['wipe']
  afterSignInWipe?: WebAccountDeps['afterSignInWipe']
  keyRetiredPendingWrite?: WebAccountDeps['keyRetiredPending']['write']
  commitmentLifecycle?: WebAccountDeps['commitmentLifecycle']
  now?: () => number
  closeWaitMs?: number
  flushWaitMs?: number
}

function makeHarness(options: HarnessOptions = {}) {
  const events: string[] = []
  let owner: string | null =
    options.initialOwner !== undefined ? options.initialOwner : null
  let session: { accountId: string; sessionId?: string } | null =
    options.initialSession !== undefined ? options.initialSession : null
  let storedKey: Uint8Array | null =
    options.initialKey !== undefined ? options.initialKey : null
  let pending: KeyRetiredPending | null = options.initialPending ?? null
  let tabListener: ((message: WebTabMessage) => void) | null = null

  const ownerRead = vi.fn(async () => {
    events.push('owner:read')
    if (options.ownerRead) return options.ownerRead()
    return owner
  })

  const ownerWrite = vi.fn(async (next: string | null) => {
    events.push(`owner:write:${next ?? 'null'}`)
    if (options.ownerWrite) {
      await options.ownerWrite(next)
      return
    }
    owner = next
  })

  const sessions = {
    adopt: vi.fn<WebAccountDeps['sessions']['adopt']>(
      async (key, opened, opts) => {
        events.push(`sessions:adopt:${opened.sessionId}`)
        if (options.sessionsAdopt)
          return options.sessionsAdopt(key, opened, opts)
        session = { accountId: opened.accountId, sessionId: opened.sessionId }
        return 'saved' as const
      }
    ),
    close: vi.fn<WebAccountDeps['sessions']['close']>(async (opts) => {
      events.push('sessions:close')
      if (options.sessionsClose) {
        await options.sessionsClose(opts)
        return
      }
      session = null
    }),
    forget: vi.fn<WebAccountDeps['sessions']['forget']>(() => {
      events.push('sessions:forget')
      session = null
    }),
    receive: vi.fn<WebAccountDeps['sessions']['receive']>((message) => {
      events.push(`sessions:receive:${message.type}`)
    }),
    ready: vi.fn<WebAccountDeps['sessions']['ready']>(async () => {
      events.push('sessions:ready')
      if (options.sessionsReady) await options.sessionsReady()
    }),
    snapshot: vi.fn<WebAccountDeps['sessions']['snapshot']>(() => session),
  }

  const accountKey = {
    load: vi.fn<WebAccountDeps['accountKey']['load']>(async () => {
      if (options.accountKeyLoad) return options.accountKeyLoad()
      return storedKey
    }),
    peek: vi.fn<WebAccountDeps['accountKey']['peek']>(async () => storedKey),
    save: vi.fn<WebAccountDeps['accountKey']['save']>(async (next) => {
      events.push('accountKey:save')
      if (options.accountKeySave) {
        await options.accountKeySave(next)
        return
      }
      storedKey = new Uint8Array(next)
    }),
    seal: vi.fn<WebAccountDeps['accountKey']['seal']>(async (next) => {
      events.push('accountKey:seal')
      if (options.accountKeySeal) {
        await options.accountKeySeal(next)
        return
      }
      storedKey = new Uint8Array(next)
    }),
    forget: vi.fn<WebAccountDeps['accountKey']['forget']>(() => {
      events.push('accountKey:forget')
      storedKey = null
    }),
    retire: vi.fn<WebAccountDeps['accountKey']['retire']>(async () => {
      events.push('accountKey:retire')
      storedKey = null
      return true
    }),
  }

  const tabs = {
    publish: vi.fn<WebAccountDeps['tabs']['publish']>((message) => {
      events.push(`tabs:publish:${message.type}`)
    }),
    subscribe: vi.fn<WebAccountDeps['tabs']['subscribe']>((listener) => {
      tabListener = listener
      return () => {
        if (tabListener === listener) tabListener = null
      }
    }),
  }

  const closeOpened = vi.fn(async (accessToken: string) => {
    events.push(`closeOpened:${accessToken}`)
  })

  const markWipePending = vi.fn(async () => {
    events.push('markWipePending')
    if (options.markWipePending) await options.markWipePending()
  })

  const wipe = vi.fn(async () => {
    events.push('wipe')
    globalThis.localStorage?.removeItem(WEB_SIGNED_IN_HINT_KEY)
    if (options.wipe) {
      await options.wipe()
      return
    }
    owner = null
    session = null
    storedKey = null
  })

  const afterSignInWipe = vi.fn(async () => {
    events.push('afterSignInWipe')
    if (options.afterSignInWipe) await options.afterSignInWipe()
  })

  const reload = vi.fn(() => {
    events.push('reload')
  })

  const onEnded = vi.fn()
  const onSignedIn = vi.fn((_key: Uint8Array, accountId: string) => {
    events.push(`onSignedIn:${accountId}`)
  })

  const open = vi.fn(
    options.open ??
      (async (ticket: string) =>
        openedFor(`acct-${ticket}`, `sess-${ticket}`, `at-${ticket}`))
  )

  const keyRetiredPendingWrite = vi.fn(
    async (value: KeyRetiredPending | null) => {
      events.push(`keyRetiredPending:write:${value ? 'set' : 'clear'}`)
      if (options.keyRetiredPendingWrite) {
        await options.keyRetiredPendingWrite(value)
        return
      }
      pending = value
    }
  )

  const web = createWebAccount({
    sessions,
    accountKey,
    tabs,
    owner: { read: ownerRead, write: ownerWrite },
    ...(options.signUpKeyHeld ? { signUpKeyHeld: options.signUpKeyHeld } : {}),
    hasLocalData: vi.fn(options.hasLocalData ?? (() => false)),
    open,
    closeOpened,
    markWipePending,
    wipe,
    afterSignInWipe,
    reload,
    onEnded,
    keyRetiredPending: {
      read: vi.fn(async () => pending),
      write: keyRetiredPendingWrite,
    },
    onSignedIn,
    ...(options.commitmentLifecycle
      ? { commitmentLifecycle: options.commitmentLifecycle }
      : {}),
    now: options.now ?? (() => 10_000),
    closeWaitMs: options.closeWaitMs ?? 40,
    flushWaitMs: options.flushWaitMs ?? 40,
  })

  return {
    web,
    events,
    sessions,
    accountKey,
    tabs,
    open,
    closeOpened,
    ownerRead,
    ownerWrite,
    markWipePending,
    wipe,
    afterSignInWipe,
    reload,
    onEnded,
    onSignedIn,
    keyRetiredPendingWrite,
    getOwner: () => owner,
    setOwner: (next: string | null) => {
      owner = next
    },
    getKey: () => storedKey,
    setKey: (next: Uint8Array | null) => {
      storedKey = next ? new Uint8Array(next) : null
    },
    getSession: () => session,
    setSession: (next: { accountId: string; sessionId?: string } | null) => {
      session = next
    },
    deliverTab: (message: WebTabMessage) => {
      tabListener?.(message)
    },
  }
}

describe('webAccount adoption races and teardown fencing', () => {
  let storage: Map<string, string>

  beforeEach(() => {
    storage = installMemoryLocalStorage()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('prevents delayed older ticket open from displacing a newer adoptSignupSession', async () => {
    const olderOpen = deferred<OpenedSession>()
    const keyA = makeBytes(32, 0x11)
    const keyB = makeBytes(32, 0x22)
    const h = makeHarness({
      open: async () => olderOpen.promise,
    })
    await h.web.start()

    const pOld = h.web.openWebSessionWithTicket('ticket-a', keyA)
    const signupRes = await h.web.adoptSignupSession(
      keyB,
      openedFor('acct-b', 'sess-b')
    )

    expect(signupRes).toEqual({
      accountId: 'acct-b',
      sessionId: 'sess-b',
      reload: false,
    })
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-b' })
    expect(h.getOwner()).toBe('acct-b')
    expect(h.getKey()).toEqual(keyB)
    expect(storage.get(WEB_SIGNED_IN_HINT_KEY)).toBe('1')

    olderOpen.resolve(openedFor('acct-a', 'sess-a'))
    await expect(pOld).rejects.toMatchObject({ reason: 'cancelled' })

    expect(h.closeOpened).toHaveBeenCalledWith('at-sess-a')
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-b' })
    expect(h.getOwner()).toBe('acct-b')
    expect(h.getKey()).toEqual(keyB)
    expect(h.getSession()).toEqual({
      accountId: 'acct-b',
      sessionId: 'sess-b',
    })
    expect(h.wipe).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.onSignedIn).toHaveBeenCalledTimes(1)
    expect(h.onSignedIn).toHaveBeenCalledWith(keyB, 'acct-b')
  })

  it('prevents delayed older ticket open from sneaking in while adoptSignupSession is paused in preflight', async () => {
    const olderOpen = deferred<OpenedSession>()
    const signupPreflight = deferred<null>()
    const signupEntered = deferred<void>()
    const keyA = makeBytes(32, 0x13)
    const keyB = makeBytes(32, 0x24)
    const h = makeHarness({
      open: async () => olderOpen.promise,
      signUpKeyHeld: async (key) => {
        if (sameBytes(key, keyB)) {
          signupEntered.resolve()
          return signupPreflight.promise
        }
        return null
      },
    })
    await h.web.start()

    const pOld = h.web.openWebSessionWithTicket('ticket-a', keyA)
    const pSignup = h.web.adoptSignupSession(
      keyB,
      openedFor('acct-b', 'sess-b')
    )
    await signupEntered.promise

    olderOpen.resolve(openedFor('acct-a', 'sess-a'))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(h.ownerWrite).not.toHaveBeenCalled()
    expect(h.accountKey.save).not.toHaveBeenCalled()

    signupPreflight.resolve(null)
    const [oldErr, signupRes] = await Promise.all([
      pOld.catch((error: unknown) => error),
      pSignup,
    ])
    expect(oldErr).toMatchObject({ reason: 'cancelled' })
    expect(signupRes).toEqual({
      accountId: 'acct-b',
      sessionId: 'sess-b',
      reload: false,
    })
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-b' })
    expect(h.wipe).not.toHaveBeenCalled()
  })

  it('does not let an unauthorized delayed preflight cancel a valid older open', async () => {
    const olderOpen1 = deferred<OpenedSession>()
    const preflightEntered = deferred<void>()
    const preflightReject = deferred<'signUpPending'>()
    const keyA = makeBytes(32, 0x15)
    const keyB = makeBytes(32, 0x26)
    const h1 = makeHarness({
      open: async () => olderOpen1.promise,
      signUpKeyHeld: async (key) => {
        if (sameBytes(key, keyB)) {
          preflightEntered.resolve()
          return preflightReject.promise
        }
        return null
      },
    })
    await h1.web.start()

    const pOld1 = h1.web.openWebSessionWithTicket('ticket-a', keyA)
    const pNew1 = h1.web.adoptSignupSession(keyB, openedFor('acct-b', 'sess-b'))
    await preflightEntered.promise

    olderOpen1.resolve(openedFor('acct-a', 'sess-a'))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(h1.ownerWrite).not.toHaveBeenCalled()

    preflightReject.resolve('signUpPending')
    const [oldRes1, newErr1] = await Promise.all([
      pOld1,
      pNew1.catch((error: unknown) => error),
    ])
    expect(newErr1).toMatchObject({ reason: 'signUpPending' })
    expect(oldRes1).toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a',
      reload: false,
    })
    expect(h1.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })

    const olderOpen2 = deferred<OpenedSession>()
    const ownerReadEntered = deferred<void>()
    const ownerReadResume = deferred<string | null>()
    let ownerReads = 0
    const h2 = makeHarness({
      initialOwner: 'acct-a',
      open: async (ticket) =>
        ticket === 'ticket-a'
          ? olderOpen2.promise
          : openedFor('acct-b', 'sess-b'),
      ownerRead: async () => {
        ownerReads += 1
        if (ownerReads === 2) {
          ownerReadEntered.resolve()
          return ownerReadResume.promise
        }
        return h2.getOwner()
      },
    })
    await h2.web.start()

    const pOld2 = h2.web.openWebSessionWithTicket('ticket-a', keyA)
    const pNew2 = h2.web.openWebSessionWithTicket('ticket-b', keyB, {
      keepData: true,
    })
    await ownerReadEntered.promise

    olderOpen2.resolve(openedFor('acct-a', 'sess-a'))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    ownerReadResume.resolve('acct-a')
    const [oldRes2, newErr2] = await Promise.all([
      pOld2,
      pNew2.catch((error: unknown) => error),
    ])
    expect(newErr2).toMatchObject({ reason: 'otherAccount' })
    expect(oldRes2).toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a',
      reload: false,
    })
    expect(h2.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
  })

  it('prevents delayed older ticket open from displacing a newer authorized ticket open', async () => {
    const open1 = deferred<OpenedSession>()
    const open2 = deferred<OpenedSession>()
    const keyA = makeBytes(32, 0x31)
    const keyB = makeBytes(32, 0x32)
    const h = makeHarness({
      open: async (ticket) =>
        ticket === 'ticket-1' ? open1.promise : open2.promise,
    })
    await h.web.start()

    const p1 = h.web.openWebSessionWithTicket('ticket-1', keyA)
    const p2 = h.web.openWebSessionWithTicket('ticket-2', keyB)

    open2.resolve(openedFor('acct-b', 'sess-b'))
    await expect(p2).resolves.toEqual({
      accountId: 'acct-b',
      sessionId: 'sess-b',
      reload: false,
    })

    open1.resolve(openedFor('acct-a', 'sess-a'))
    await expect(p1).rejects.toMatchObject({ reason: 'cancelled' })

    expect(h.closeOpened).toHaveBeenCalledWith('at-sess-a')
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-b' })
    expect(h.getOwner()).toBe('acct-b')
    expect(h.getKey()).toEqual(keyB)
    expect(h.onSignedIn).toHaveBeenCalledTimes(1)
    expect(h.onSignedIn).toHaveBeenCalledWith(keyB, 'acct-b')
  })

  it('does not let an unauthorized newer open cancel a valid older open', async () => {
    const open1 = deferred<OpenedSession>()
    const keyA = makeBytes(32, 0x35)
    const keyB = makeBytes(32, 0x36)
    const h = makeHarness({
      initialOwner: 'acct-a',
      open: async (ticket) => {
        if (ticket === 'ticket-1') return open1.promise
        if (ticket === 'ticket-bad') throw new HttpError('server', 403)
        if (ticket === 'ticket-wrong')
          return openedFor('acct-other', 'sess-wrong')
        return openedFor('acct-b', 'sess-other')
      },
    })
    await h.web.start()

    const p1 = h.web.openWebSessionWithTicket('ticket-1', keyA)

    await expect(
      h.web.openWebSessionWithTicket('ticket-bad', keyB)
    ).rejects.toBeInstanceOf(HttpError)
    await expect(
      h.web.openWebSessionWithTicket('ticket-wrong', keyB, {
        expectAccountId: 'acct-b',
      })
    ).rejects.toMatchObject({ reason: 'wrongAccount' })
    await expect(
      h.web.openWebSessionWithTicket('ticket-other', keyB, { keepData: true })
    ).rejects.toMatchObject({ reason: 'otherAccount' })

    open1.resolve(openedFor('acct-a', 'sess-a'))
    await expect(p1).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a',
      reload: false,
    })
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
  })

  it('preserves legitimate same-ticket retry and zeroes only owned lastOpen copies', async () => {
    const keyA = makeBytes(32, 0x41)
    const originalCopy = new Uint8Array(keyA)
    const seenSigned: (SignedRequest | undefined)[] = []
    let mode: 'fail' | 'succeed' = 'fail'
    let nowValue = 10_000

    const h = makeHarness({
      now: () => nowValue,
      open: async (_ticket, _key, { signed, onSigned }) => {
        seenSigned.push(signed)
        if (mode === 'fail') {
          onSigned({ payload: 'p-retry', signature: 's-retry' })
          throw new HttpError('offline')
        }
        return openedFor('acct-a', 'sess-retry')
      },
    })
    await h.web.start()

    await expect(
      h.web.openWebSessionWithTicket('ticket-retry', keyA)
    ).rejects.toBeInstanceOf(HttpError)

    mode = 'succeed'
    await expect(
      h.web.openWebSessionWithTicket('ticket-retry', keyA)
    ).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-retry',
      reload: false,
    })

    expect(seenSigned).toEqual([
      undefined,
      { payload: 'p-retry', signature: 's-retry' },
    ])
    expect(keyA).toEqual(originalCopy)

    seenSigned.length = 0
    mode = 'fail'
    await expect(
      h.web.openWebSessionWithTicket('ticket-exp', keyA)
    ).rejects.toBeInstanceOf(HttpError)
    nowValue += 3 * 60 * 1000
    mode = 'succeed'
    await h.web.openWebSessionWithTicket('ticket-exp', keyA)
    expect(seenSigned).toEqual([undefined, undefined])
    expect(keyA).toEqual(originalCopy)
  })

  it('does not revoke the live session when an older concurrent same-ticket open resolves late with the same sessionId', async () => {
    const open1 = deferred<OpenedSession>()
    const open2 = deferred<OpenedSession>()
    const keyA = makeBytes(32, 0x44)
    let calls = 0
    const seenSigned: (SignedRequest | undefined)[] = []

    const h = makeHarness({
      open: async (_ticket, _key, { signed, onSigned }) => {
        calls += 1
        seenSigned.push(signed)
        if (calls === 1) {
          onSigned({ payload: 'same-p', signature: 'same-s' })
          return open1.promise
        }
        return open2.promise
      },
    })
    await h.web.start()

    const p1 = h.web.openWebSessionWithTicket('ticket-same', keyA)
    const p2 = h.web.openWebSessionWithTicket('ticket-same', keyA)

    open2.resolve(openedFor('acct-a', 'sess-shared', 'at-2'))
    await expect(p2).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-shared',
      reload: false,
    })

    open1.resolve(openedFor('acct-a', 'sess-shared', 'at-1'))
    await expect(p1).rejects.toMatchObject({ reason: 'cancelled' })

    expect(seenSigned).toEqual([
      undefined,
      { payload: 'same-p', signature: 'same-s' },
    ])
    expect(h.closeOpened).not.toHaveBeenCalled()
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
  })

  it('blocks new opens, signup adoption, and late onSigned key copies during signOut hooks and pending wipe', async () => {
    const hookEntered = deferred<void>()
    const hookDone = deferred<void>()
    const staleOpen = deferred<OpenedSession>()
    let capturedOnSigned: ((signed: SignedRequest) => void) | null = null
    const keyStale = makeBytes(32, 0x51)
    const keyNew = makeBytes(32, 0x52)
    const keyStaleCopy = new Uint8Array(keyStale)
    const keyNewCopy = new Uint8Array(keyNew)

    const h = makeHarness({
      initialOwner: 'acct-initial',
      initialSession: { accountId: 'acct-initial', sessionId: 'sess-0' },
      initialKey: makeBytes(32, 0x50),
      open: async (_ticket, _key, { onSigned }) => {
        capturedOnSigned = onSigned
        return staleOpen.promise
      },
    })
    await h.web.start()

    h.web.beforeSignOut(async () => {
      hookEntered.resolve()
      await hookDone.promise
    })

    const pStale = h.web.openWebSessionWithTicket('ticket-stale', keyStale)
    await vi.waitFor(() => {
      expect(capturedOnSigned).not.toBeNull()
    })

    const signingOut = h.web.signOut()
    await hookEntered.promise
    expect(storage.has(WEB_SIGNED_IN_HINT_KEY)).toBe(false)

    await expect(
      h.web.openWebSessionWithTicket('ticket-during-hook', keyNew)
    ).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.open).toHaveBeenCalledTimes(1)

    await expect(
      h.web.adoptSignupSession(keyNew, openedFor('acct-new', 'sess-new'))
    ).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.closeOpened).toHaveBeenCalledWith('at-sess-new')

    const origUint8Array = Uint8Array
    let copied32Bytes = 0
    const trackedCopy = new Proxy(origUint8Array, {
      construct(target, args, newTarget) {
        if (args[0] instanceof Uint8Array && args[0].byteLength === 32) {
          copied32Bytes += 1
        }
        return Reflect.construct(target, args, newTarget)
      },
    })
    vi.stubGlobal('Uint8Array', trackedCopy)
    try {
      capturedOnSigned!({ payload: 'late-p', signature: 'late-s' })
    } finally {
      vi.stubGlobal('Uint8Array', origUint8Array)
    }
    expect(copied32Bytes).toBe(0)

    const signingOutDup = h.web.signOut()
    hookDone.resolve()
    await Promise.all([signingOut, signingOutDup])
    expect(h.wipe).toHaveBeenCalledTimes(1)
    expect(h.sessions.close).toHaveBeenCalledTimes(1)

    staleOpen.resolve(openedFor('acct-stale', 'sess-stale'))
    await expect(pStale).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.closeOpened).toHaveBeenCalledWith('at-sess-stale')
    expect(keyStale).toEqual(keyStaleCopy)
    expect(keyNew).toEqual(keyNewCopy)
    expect(storage.has(WEB_SIGNED_IN_HINT_KEY)).toBe(false)
  })

  it.each(['decideRevoked', 'wipeAfterDeletion'] as const)(
    'blocks new opens and signup adoption while pending wipe is in flight (%s)',
    async (mode) => {
      const markEntered = deferred<void>()
      const markDone = deferred<void>()
      const key = makeBytes(32, 0x55)

      const h = makeHarness({
        initialOwner: 'acct-initial',
        initialSession: { accountId: 'acct-initial', sessionId: 'sess-0' },
        initialKey: makeBytes(32, 0x54),
        markWipePending: async () => {
          markEntered.resolve()
          await markDone.promise
        },
      })
      await h.web.start()

      const pendingWipe =
        mode === 'decideRevoked'
          ? h.web.decide('revoked', { accountPub: 'pub-0', changedAt: null })
          : h.web.wipeAfterDeletion()
      await markEntered.promise

      await expect(
        h.web.openWebSessionWithTicket('ticket-blocked', key)
      ).rejects.toMatchObject({ reason: 'cancelled' })
      expect(h.open).not.toHaveBeenCalled()

      await expect(
        h.web.adoptSignupSession(key, openedFor('acct-new', 'sess-new'))
      ).rejects.toMatchObject({ reason: 'cancelled' })
      expect(h.closeOpened).toHaveBeenCalledWith('at-sess-new')

      markDone.resolve()
      await pendingWipe
    }
  )

  describe('stale keep() cancellation across every async persistence step', () => {
    type PauseStep =
      | 'sessionsClose'
      | 'ownerRead'
      | 'ownerWrite'
      | 'keySave'
      | 'keySeal'
      | 'sessionsAdopt'
      | 'onStored'

    type Trigger = 'signOut' | 'ended' | 'rekeyed' | 'tabWiped'

    const steps: PauseStep[] = [
      'sessionsClose',
      'ownerRead',
      'ownerWrite',
      'keySave',
      'keySeal',
      'sessionsAdopt',
      'onStored',
    ]
    const triggers: Trigger[] = ['signOut', 'ended', 'rekeyed', 'tabWiped']

    const cases: { step: PauseStep; trigger: Trigger }[] = []
    for (const step of steps) {
      for (const trigger of triggers) {
        cases.push({ step, trigger })
      }
    }

    it.each(cases)(
      'cancels stale keep() paused at $step after $trigger without overwriting state, publishing signedIn, writing hint, or invoking onSignedIn',
      async ({ step, trigger }) => {
        const switching = step === 'sessionsClose' || step === 'keySeal'
        const stepEntered = deferred<void>()
        const stepResume = deferred<void>()
        const onStoredEntered = deferred<void>()
        const onStoredResume = deferred<void>()

        let ownerReadCount = 0
        const keyNew = makeBytes(32, 0x62)

        const h = makeHarness({
          initialOwner: switching ? 'acct-old' : null,
          initialSession: switching
            ? { accountId: 'acct-old', sessionId: 'sess-old' }
            : null,
          initialKey: switching ? makeBytes(32, 0x61) : null,
          sessionsClose:
            step === 'sessionsClose'
              ? async () => {
                  if (h.sessions.close.mock.calls.length === 1) {
                    stepEntered.resolve()
                    await stepResume.promise
                  }
                }
              : undefined,
          ownerRead:
            step === 'ownerRead'
              ? async () => {
                  ownerReadCount += 1
                  if (ownerReadCount === 2) {
                    stepEntered.resolve()
                    await stepResume.promise
                  }
                  return h.getOwner()
                }
              : undefined,
          ownerWrite:
            step === 'ownerWrite'
              ? async (next) => {
                  h.setOwner(next)
                  if (next === 'acct-new') {
                    stepEntered.resolve()
                    await stepResume.promise
                  }
                }
              : undefined,
          accountKeySave:
            step === 'keySave'
              ? async () => {
                  stepEntered.resolve()
                  await stepResume.promise
                }
              : undefined,
          accountKeySeal:
            step === 'keySeal'
              ? async () => {
                  stepEntered.resolve()
                  await stepResume.promise
                }
              : undefined,
          sessionsAdopt:
            step === 'sessionsAdopt'
              ? async (_k, opened) => {
                  h.setSession({
                    accountId: opened.accountId,
                    sessionId: opened.sessionId,
                  })
                  stepEntered.resolve()
                  await stepResume.promise
                  return 'saved' as const
                }
              : undefined,
          open: async () => openedFor('acct-new', 'sess-new'),
          closeWaitMs: step === 'onStored' ? 5_000 : 30,
        })

        await h.web.start()
        h.tabs.publish.mockClear()
        h.onSignedIn.mockClear()
        h.ownerWrite.mockClear()
        h.accountKey.save.mockClear()
        h.accountKey.seal.mockClear()
        h.sessions.adopt.mockClear()

        const pKeep = h.web.openWebSessionWithTicket('ticket-new', keyNew, {
          onStored:
            step === 'onStored'
              ? async () => {
                  onStoredEntered.resolve()
                  await onStoredResume.promise
                }
              : undefined,
        })

        if (step === 'onStored') await onStoredEntered.promise
        else await stepEntered.promise

        if (trigger === 'signOut') {
          await h.web.signOut()
        } else if (trigger === 'ended') {
          h.web.ended('expired', { fromTab: false })
          await vi.waitFor(() => {
            expect(h.web.state()).toMatchObject({
              status: 'signedOut',
              ended: 'expired',
            })
          })
        } else if (trigger === 'rekeyed') {
          h.web.rekeyed()
        } else {
          h.deliverTab({ type: 'wiped' })
        }

        const ownerWritesBeforeResume = h.ownerWrite.mock.calls.length
        const saveCallsBeforeResume = h.accountKey.save.mock.calls.length
        const sealCallsBeforeResume = h.accountKey.seal.mock.calls.length
        const adoptCallsBeforeResume = h.sessions.adopt.mock.calls.length
        const signedInPublishesBefore = h.tabs.publish.mock.calls.filter(
          ([msg]) => msg.type === 'signedIn'
        ).length
        const stateBeforeResume = h.web.state()
        const hintBeforeResume = storage.get(WEB_SIGNED_IN_HINT_KEY) ?? null

        if (step === 'onStored') onStoredResume.resolve()
        else stepResume.resolve()

        await expect(pKeep).rejects.toMatchObject({ reason: 'cancelled' })

        const postResumeOwnerWrites = h.ownerWrite.mock.calls.slice(
          ownerWritesBeforeResume
        )
        expect(postResumeOwnerWrites.every(([value]) => value === null)).toBe(
          true
        )
        if (postResumeOwnerWrites.length > 0) {
          expect(h.getOwner()).toBeNull()
        }
        expect(h.accountKey.save.mock.calls.length).toBe(saveCallsBeforeResume)
        expect(h.accountKey.seal.mock.calls.length).toBe(sealCallsBeforeResume)
        expect(h.sessions.adopt.mock.calls.length).toBe(adoptCallsBeforeResume)
        expect(
          h.tabs.publish.mock.calls.filter(([msg]) => msg.type === 'signedIn')
            .length
        ).toBe(signedInPublishesBefore)
        expect(h.onSignedIn).not.toHaveBeenCalled()
        expect(h.web.state()).toEqual(stateBeforeResume)
        expect(storage.get(WEB_SIGNED_IN_HINT_KEY) ?? null).toBe(
          hintBeforeResume
        )
        if (trigger === 'signOut' && step === 'onStored') {
          expect(h.sessions.close).toHaveBeenCalled()
          expect(h.closeOpened).not.toHaveBeenCalled()
        } else if (
          trigger === 'rekeyed' &&
          (step === 'sessionsAdopt' || step === 'onStored')
        ) {
          expect(h.getSession()?.sessionId).toBe('sess-new')
          expect(h.closeOpened).not.toHaveBeenCalled()
        } else {
          expect(h.closeOpened).toHaveBeenCalledWith('at-sess-new')
        }

        if (trigger === 'signOut') {
          expect(h.getSession()).toBeNull()
          expect(h.getKey()).toBeNull()
        }
        if (trigger === 'tabWiped') {
          expect(h.getKey()).toBeNull()
          expect(h.sessions.forget).not.toHaveBeenCalled()
        }
        if (trigger === 'ended' && step === 'sessionsAdopt') {
          expect(h.getSession()).toBeNull()
        }
      }
    )
  })

  it('rejects with cancelled when sessions.adopt returns skipped without publishing signedIn or writing hint', async () => {
    const keyA = makeBytes(32, 0x67)
    const h = makeHarness({
      initialOwner: '',
      sessionsAdopt: async () => 'skipped' as const,
    })
    await h.web.start()
    storage.delete(WEB_SIGNED_IN_HINT_KEY)

    await expect(
      h.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-skipped'))
    ).rejects.toMatchObject({ reason: 'cancelled' })

    expect(h.getOwner()).toBe('')
    expect(
      h.tabs.publish.mock.calls.filter(([msg]) => msg.type === 'signedIn')
    ).toHaveLength(0)
    expect(h.onSignedIn).not.toHaveBeenCalled()
    expect(h.web.state().status).toBe('signedOut')
    expect(storage.has(WEB_SIGNED_IN_HINT_KEY)).toBe(false)
  })

  it('never resurrects old owner or wipes new owner when a cancelled keep() rejects during persistence', async () => {
    const adoptEntered1 = deferred<void>()
    const adoptReject1 = deferred<'saved'>()
    const keyA = makeBytes(32, 0x71)
    const h1 = makeHarness({
      initialOwner: '',
      sessionsAdopt: async () => {
        adoptEntered1.resolve()
        return adoptReject1.promise
      },
    })
    await h1.web.start()

    const p1 = h1.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-a'))
    await adoptEntered1.promise
    expect(h1.getOwner()).toBe('acct-a')

    await h1.web.signOut()
    expect(h1.getOwner()).toBeNull()

    adoptReject1.reject(new Error('quota'))
    await expect(p1).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h1.getOwner()).toBeNull()

    const adoptEntered2 = deferred<void>()
    const adoptReject2 = deferred<'saved'>()
    const keyB = makeBytes(32, 0x72)
    let adoptCalls = 0
    const h2 = makeHarness({
      initialOwner: '',
      sessionsAdopt: async (_k, opened) => {
        adoptCalls += 1
        if (adoptCalls === 1) {
          adoptEntered2.resolve()
          return adoptReject2.promise
        }
        h2.setSession({
          accountId: opened.accountId,
          sessionId: opened.sessionId,
        })
        return 'saved' as const
      },
    })
    await h2.web.start()

    const pOld = h2.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-a'))
    await adoptEntered2.promise

    const pNew = h2.web.adoptSignupSession(keyB, openedFor('acct-b', 'sess-b'))
    await Promise.resolve()
    adoptReject2.reject(new Error('late disk failure'))

    const [oldResult, resNew] = await Promise.all([
      pOld.catch((error: unknown) => error),
      pNew,
    ])
    expect(oldResult).toMatchObject({ reason: 'cancelled' })
    expect(resNew).toEqual({
      accountId: 'acct-b',
      sessionId: 'sess-b',
      reload: false,
    })
    expect(h2.getOwner()).toBe('acct-b')
    expect(h2.getSession()).toEqual({
      accountId: 'acct-b',
      sessionId: 'sess-b',
    })
  })

  it('keeps reload semantics when a superseded switching keep() already wiped before a newer sign-in runs', async () => {
    const afterWipeEntered = deferred<void>()
    const afterWipeResume = deferred<void>()
    let afterWipeCalls = 0
    const keyB = makeBytes(32, 0x75)
    const keyC = makeBytes(32, 0x76)

    const h = makeHarness({
      initialOwner: 'acct-a',
      initialSession: { accountId: 'acct-a', sessionId: 'sess-a' },
      initialKey: makeBytes(32, 0x74),
      afterSignInWipe: async () => {
        afterWipeCalls += 1
        if (afterWipeCalls === 1) {
          afterWipeEntered.resolve()
          await afterWipeResume.promise
        }
      },
    })
    await h.web.start()

    const pFirst = h.web.adoptSignupSession(keyB, openedFor('acct-b', 'sess-b'))
    await afterWipeEntered.promise

    const pSecond = h.web.adoptSignupSession(
      keyC,
      openedFor('acct-c', 'sess-c')
    )
    await Promise.resolve()
    afterWipeResume.resolve()

    const [firstErr, resSecond] = await Promise.all([
      pFirst.catch((error: unknown) => error),
      pSecond,
    ])
    expect(firstErr).toMatchObject({ reason: 'cancelled' })
    expect(resSecond).toEqual({
      accountId: 'acct-c',
      sessionId: 'sess-c',
      reload: true,
    })
    expect(h.getOwner()).toBe('acct-c')
    expect(h.getKey()).toEqual(keyC)
    expect(h.reload).toHaveBeenCalledTimes(1)
  })

  it('handles same-account tab signedIn without spuriously signing out valid sessions while cancelling stale opens', async () => {
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => null,
    })
    const openGate = deferred<OpenedSession>()
    const keyA = makeBytes(32, 0x81)
    let openCalls = 0

    const h = makeHarness({
      initialOwner: 'acct-a',
      initialSession: { accountId: 'acct-a', sessionId: 'sess-live' },
      initialKey: keyA,
      commitmentLifecycle: lifecycle,
      open: async () => {
        openCalls += 1
        if (openCalls === 1) return openGate.promise
        return openedFor('acct-a', 'sess-after')
      },
    })
    await h.web.start()

    const staleOpen = h.web.openWebSessionWithTicket('ticket-stale', keyA)
    h.deliverTab({ type: 'signedIn', sessionId: 'sess-other-tab' })

    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.sessions.forget).not.toHaveBeenCalled()
    expect(h.accountKey.forget).not.toHaveBeenCalled()

    openGate.resolve(openedFor('acct-a', 'sess-stale'))
    await expect(staleOpen).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.closeOpened).toHaveBeenCalledWith('at-sess-stale')
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })

    await expect(lifecycle.load()).resolves.toBeNull()
    await expect(
      h.web.openWebSessionWithTicket('ticket-after', keyA)
    ).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-after',
      reload: false,
    })
  })

  it('preserves session-specific tab ended handling without cancelling unrelated opens', async () => {
    const openGate = deferred<OpenedSession>()
    const keyA = makeBytes(32, 0x83)
    const h = makeHarness({
      initialOwner: 'acct-a',
      initialSession: { accountId: 'acct-a', sessionId: 'sess-live' },
      initialKey: keyA,
      open: async () => openGate.promise,
    })
    await h.web.start()

    const inFlight = h.web.openWebSessionWithTicket('ticket-next', keyA)
    h.deliverTab({
      type: 'ended',
      sessionId: 'sess-unmatched',
      reason: 'revoked',
    })

    expect(h.sessions.receive).toHaveBeenCalledWith({
      type: 'ended',
      sessionId: 'sess-unmatched',
      reason: 'revoked',
    })
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
    expect(h.reload).not.toHaveBeenCalled()

    openGate.resolve(openedFor('acct-a', 'sess-next'))
    await expect(inFlight).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-next',
      reload: false,
    })
  })

  it('does not let stale ended() owner.read or stale start() overwrite a newer signedIn state', async () => {
    const endedOwnerRead = deferred<string | null>()
    const keyA = makeBytes(32, 0x85)
    let blockNextOwnerRead = false

    const h = makeHarness({
      initialOwner: 'acct-a',
      initialSession: { accountId: 'acct-a', sessionId: 'sess-1' },
      initialKey: keyA,
      ownerRead: async () => {
        if (blockNextOwnerRead) {
          blockNextOwnerRead = false
          return endedOwnerRead.promise
        }
        return h.getOwner()
      },
    })
    await h.web.start()

    blockNextOwnerRead = true
    h.web.ended('expired', { fromTab: false })

    await h.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-2'))
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
    expect(storage.get(WEB_SIGNED_IN_HINT_KEY)).toBe('1')

    endedOwnerRead.resolve('acct-a')
    await Promise.resolve()
    await Promise.resolve()

    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
    expect(storage.get(WEB_SIGNED_IN_HINT_KEY)).toBe('1')
  })

  it.each([true, false])(
    'coordinates gates and teardown without deadlock when commitmentLifecycle present=%s and prevents late finish invalidation',
    async (withGate) => {
      const snapshot: AuthoritativeCommittedAccountSnapshot = {
        accountId: encodeBase64Url(makeBytes(16, 0x90)),
        keyEpoch: 1,
        keyGeneration: 1,
        publicKey: encodeBase64Url(
          makeBytes(PQ_PROOF_SIZES.publicKeyBytes, 0x91)
        ),
      }
      const loadCalls: number[] = []
      const lifecycle = withGate
        ? createAccountCommitmentLifecycle({
            loadCommitment: async () => {
              loadCalls.push(1)
              return snapshot
            },
          })
        : undefined

      const onStored1Entered = deferred<void>()
      const onStored1Resume = deferred<void>()
      const keyA = makeBytes(32, 0x91)
      const keyB = makeBytes(32, 0x92)

      const h = makeHarness({
        ...(lifecycle ? { commitmentLifecycle: lifecycle } : {}),
        closeWaitMs: 500,
        open: async (ticket) =>
          ticket === 'ticket-1'
            ? openedFor('acct-a', 'sess-a')
            : openedFor('acct-b', 'sess-b'),
      })
      await h.web.start()

      const p1 = h.web.openWebSessionWithTicket('ticket-1', keyA, {
        onStored: async () => {
          onStored1Entered.resolve()
          await onStored1Resume.promise
        },
      })
      await onStored1Entered.promise

      if (lifecycle) {
        await expect(lifecycle.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })
      }

      const p2 = await h.web.adoptSignupSession(
        keyA,
        openedFor('acct-a', 'sess-a2')
      )
      expect(p2).toEqual({
        accountId: 'acct-a',
        sessionId: 'sess-a2',
        reload: false,
      })

      const loadedAfterP2 = lifecycle ? await lifecycle.load() : null
      if (lifecycle) {
        expect(loadedAfterP2).not.toBeNull()
        expect(lifecycle.getCurrentCommitment()?.revision).toBe(
          loadedAfterP2?.revision
        )
      }

      onStored1Resume.resolve()
      await expect(p1).rejects.toMatchObject({ reason: 'cancelled' })

      if (lifecycle) {
        expect(lifecycle.getCurrentCommitment()?.revision).toBe(
          loadedAfterP2?.revision
        )
        expect(loadCalls.length).toBe(1)
      }

      const onStoredEntered = deferred<void>()
      const pReEntrant = h.web.openWebSessionWithTicket('ticket-re', keyB, {
        onStored: async () => {
          onStoredEntered.resolve()
          await h.web.signOut()
        },
      })
      await onStoredEntered.promise
      await expect(pReEntrant).rejects.toMatchObject({ reason: 'cancelled' })
      expect(h.reload).toHaveBeenCalled()
      if (lifecycle) {
        await expect(lifecycle.load()).rejects.toMatchObject({
          code: 'disposed',
        })
      }
    }
  )

  it('does not let stale start() overwrite state after signOut or tab wipe', async () => {
    const loadGate = deferred<Uint8Array | null>()
    const keyA = makeBytes(32, 0x94)
    const h = makeHarness({
      initialOwner: 'acct-a',
      initialSession: { accountId: 'acct-a', sessionId: 'sess-a' },
      initialKey: keyA,
      accountKeyLoad: () => loadGate.promise,
    })

    const starting = h.web.start()
    await h.web.signOut()
    expect(storage.has(WEB_SIGNED_IN_HINT_KEY)).toBe(false)

    loadGate.resolve(keyA)
    await starting
    expect(h.web.state().status).not.toBe('signedIn')
    expect(storage.has(WEB_SIGNED_IN_HINT_KEY)).toBe(false)
  })

  it('keeps live session intact when same-account tab signedIn cancels keep() paused in onStored', async () => {
    const onStoredEntered = deferred<void>()
    const onStoredResume = deferred<void>()
    const keyA = makeBytes(32, 0x96)
    const h = makeHarness({
      initialOwner: 'acct-a',
      initialSession: { accountId: 'acct-a', sessionId: 'sess-1' },
      initialKey: keyA,
      open: async () => openedFor('acct-a', 'sess-2'),
      closeWaitMs: 5_000,
    })
    await h.web.start()
    h.tabs.publish.mockClear()
    h.onSignedIn.mockClear()

    const pKeep = h.web.openWebSessionWithTicket('ticket-a2', keyA, {
      onStored: async () => {
        onStoredEntered.resolve()
        await onStoredResume.promise
      },
    })
    await onStoredEntered.promise

    h.deliverTab({ type: 'signedIn', sessionId: 'sess-other-tab' })
    onStoredResume.resolve()

    await expect(pKeep).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
    expect(h.sessions.forget).not.toHaveBeenCalled()
    expect(h.accountKey.forget).not.toHaveBeenCalled()
    expect(h.closeOpened).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.onSignedIn).not.toHaveBeenCalled()
    expect(
      h.tabs.publish.mock.calls.filter(([msg]) => msg.type === 'signedIn')
    ).toHaveLength(0)
  })

  it('preserves onStored timeout, signOut flush timeout, and WebSignInError failure mapping', async () => {
    const keyA = makeBytes(32, 0x97)
    const h = makeHarness({
      closeWaitMs: 15,
      flushWaitMs: 15,
      signUpKeyHeld: async () => 'keyHeld',
    })
    await h.web.start()

    await expect(
      h.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-held'))
    ).rejects.toEqual(new WebSignInError('keyHeld'))

    const hTimeout = makeHarness({
      closeWaitMs: 15,
      flushWaitMs: 15,
    })
    await hTimeout.web.start()
    const res = await hTimeout.web.openWebSessionWithTicket('ticket-ok', keyA, {
      onStored: () => new Promise<void>(() => {}),
    })
    expect(res.reload).toBe(false)
    expect(hTimeout.web.state()).toEqual({
      status: 'signedIn',
      accountId: 'acct-ticket-ok',
    })

    hTimeout.web.beforeSignOut(() => new Promise<void>(() => {}))
    await expect(hTimeout.web.signOut()).resolves.toBeUndefined()
    expect(hTimeout.wipe).toHaveBeenCalledTimes(1)
    expect(hTimeout.reload).toHaveBeenCalledTimes(1)
  })

  it('holds forward transition during in-flight adopt mutation and releases it once the cancelled mutation settles', async () => {
    const snapshot: AuthoritativeCommittedAccountSnapshot = {
      accountId: encodeBase64Url(makeBytes(16, 0x98)),
      keyEpoch: 1,
      keyGeneration: 1,
      publicKey: encodeBase64Url(
        makeBytes(PQ_PROOF_SIZES.publicKeyBytes, 0x99)
      ),
    }
    const adoptEntered = deferred<void>()
    const adoptResume = deferred<'saved'>()
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => snapshot,
    })
    const keyA = makeBytes(32, 0x95)

    const h = makeHarness({
      commitmentLifecycle: lifecycle,
      sessionsAdopt: async () => {
        adoptEntered.resolve()
        return adoptResume.promise
      },
    })
    await h.web.start()

    const p1 = h.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-a'))
    await adoptEntered.promise

    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })

    h.web.rekeyed()
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })

    adoptResume.resolve('saved')
    await expect(p1).rejects.toMatchObject({ reason: 'cancelled' })
    const loadedAfterSettle = await lifecycle.load()
    expect(loadedAfterSettle).not.toBeNull()
    expect(lifecycle.getCurrentCommitment()?.revision).toBe(
      loadedAfterSettle?.revision
    )
  })

  it('never clears the newer session or key when an earlier onStored settles after a newer successful account switch', async () => {
    const enter = deferred<void>()
    const resume = deferred<void>()
    const keyA = makeBytes(32, 0xa1)
    const keyB = makeBytes(32, 0xa2)
    const h = makeHarness({ closeWaitMs: 500 })
    await h.web.start()

    const old = h.web.openWebSessionWithTicket('a', keyA, {
      onStored: async () => {
        enter.resolve()
        await resume.promise
      },
    })
    await enter.promise

    const newer = h.web.adoptSignupSession(
      keyB,
      openedFor('acct-b', 'session-b')
    )
    await expect(newer).resolves.toEqual({
      accountId: 'acct-b',
      sessionId: 'session-b',
      reload: true,
    })

    resume.resolve()
    await expect(old).rejects.toMatchObject({ reason: 'cancelled' })

    expect(h.getSession()).toEqual({
      accountId: 'acct-b',
      sessionId: 'session-b',
    })
    expect(h.getOwner()).toBe('acct-b')
    expect(h.getKey()).toEqual(keyB)
    expect(h.sessions.forget).not.toHaveBeenCalled()
    expect(h.closeOpened).not.toHaveBeenCalled()
  })

  it.each([
    'ownerWrite',
    'keySave',
    'keySeal',
    'sessionsAdopt',
    'switchWipe',
    'rollback',
  ] as const)(
    'orders actual post-await persistence for %s so older writes cannot clobber a newer adoption',
    async (kind) => {
      const enter = deferred<void>()
      const resume = deferred<void>()
      const keyA = makeBytes(32, 0xb1)
      const keyB = makeBytes(32, 0xb2)
      let rollbackPaused = false

      const h = makeHarness({
        initialOwner:
          kind === 'keySeal' || kind === 'switchWipe' ? 'acct-initial' : null,
        initialSession:
          kind === 'keySeal' || kind === 'switchWipe'
            ? { accountId: 'acct-initial', sessionId: 'sess-initial' }
            : null,
        initialKey:
          kind === 'keySeal' || kind === 'switchWipe'
            ? makeBytes(32, 0xb0)
            : null,
        ownerWrite:
          kind === 'ownerWrite'
            ? async (id) => {
                if (id === 'acct-a') {
                  enter.resolve()
                  await resume.promise
                }
                h.setOwner(id)
              }
            : kind === 'rollback'
              ? async (id) => {
                  if (id === null && !rollbackPaused) {
                    rollbackPaused = true
                    enter.resolve()
                    await resume.promise
                  }
                  h.setOwner(id)
                }
              : undefined,
        accountKeySave:
          kind === 'keySave'
            ? async (next) => {
                if (sameBytes(next, keyA)) {
                  enter.resolve()
                  await resume.promise
                }
                h.setKey(next)
              }
            : undefined,
        accountKeySeal:
          kind === 'keySeal'
            ? async (next) => {
                if (sameBytes(next, keyA)) {
                  enter.resolve()
                  await resume.promise
                }
                h.setKey(next)
              }
            : undefined,
        sessionsAdopt:
          kind === 'sessionsAdopt'
            ? async (_k, opened) => {
                if (opened.accountId === 'acct-a') {
                  enter.resolve()
                  await resume.promise
                }
                h.setSession({
                  accountId: opened.accountId,
                  sessionId: opened.sessionId,
                })
                return 'saved' as const
              }
            : kind === 'rollback'
              ? async (_k, opened) => {
                  if (opened.accountId === 'acct-a') {
                    return 'failed' as const
                  }
                  h.setSession({
                    accountId: opened.accountId,
                    sessionId: opened.sessionId,
                  })
                  return 'saved' as const
                }
              : undefined,
        wipe:
          kind === 'switchWipe'
            ? async () => {
                if (h.wipe.mock.calls.length === 1) {
                  enter.resolve()
                  await resume.promise
                }
                h.setOwner(null)
                h.setSession(null)
                h.setKey(null)
              }
            : undefined,
        open: async () => openedFor('acct-a', 'sess-a'),
      })
      await h.web.start()

      const old = h.web.openWebSessionWithTicket('a', keyA)
      await enter.promise

      const newer = h.web.adoptSignupSession(
        keyB,
        openedFor('acct-b', 'session-b')
      )
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      resume.resolve()

      const [oldErr, newerRes] = await Promise.all([
        old.catch((error: unknown) => error),
        newer,
      ])
      expect(oldErr).toMatchObject({
        reason: kind === 'rollback' ? 'storage' : 'cancelled',
      })
      expect(newerRes).toMatchObject({
        accountId: 'acct-b',
        sessionId: 'session-b',
      })
      expect(h.getOwner()).toBe('acct-b')
      expect(h.getSession()).toEqual({
        accountId: 'acct-b',
        sessionId: 'session-b',
      })
      expect(h.getKey()).toEqual(keyB)
    }
  )

  it('orders slow post-await owner.write before signOut wipe and bounds hung writes without deadlocking signOut', async () => {
    const enter = deferred<void>()
    const resume = deferred<void>()
    const keyA = makeBytes(32, 0xb5)
    const h = makeHarness({
      closeWaitMs: 200,
      ownerWrite: async (id) => {
        if (id === 'acct-a') {
          enter.resolve()
          await resume.promise
        }
        h.setOwner(id)
      },
      open: async () => openedFor('acct-a', 'sess-a'),
    })
    await h.web.start()

    const old = h.web.openWebSessionWithTicket('a', keyA)
    await enter.promise

    const signingOut = h.web.signOut()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    resume.resolve()

    const [oldErr] = await Promise.all([
      old.catch((error: unknown) => error),
      signingOut,
    ])
    expect(oldErr).toMatchObject({ reason: 'cancelled' })
    expect(h.getOwner()).toBeNull()
    expect(h.getSession()).toBeNull()
    expect(h.wipe).toHaveBeenCalledTimes(1)

    const hungEnter = deferred<void>()
    const hHung = makeHarness({
      closeWaitMs: 20,
      ownerWrite: async () => {
        hungEnter.resolve()
        return new Promise<void>(() => {})
      },
      open: async () => openedFor('acct-a', 'sess-hung'),
    })
    await hHung.web.start()
    void hHung.web.openWebSessionWithTicket('a', keyA).catch(() => undefined)
    await hungEnter.promise
    await expect(hHung.web.signOut()).resolves.toBeUndefined()
    expect(hHung.wipe).toHaveBeenCalledTimes(1)
    expect(hHung.reload).toHaveBeenCalledTimes(1)
  })

  it('completes wipe even when a beforeSignOut hook throws synchronously or sessions.close rejects', async () => {
    const keyA = makeBytes(32, 0xc1)
    const secondHook = vi.fn(async () => undefined)
    const hHook = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-a' },
    })
    await hHook.web.start()
    hHook.web.beforeSignOut(() => {
      throw new Error('sync hook boom')
    })
    hHook.web.beforeSignOut(secondHook)

    await expect(hHook.web.signOut()).resolves.toBeUndefined()
    expect(secondHook).toHaveBeenCalledTimes(1)
    expect(hHook.sessions.close).toHaveBeenCalledTimes(1)
    expect(hHook.wipe).toHaveBeenCalledTimes(1)
    expect(hHook.reload).toHaveBeenCalledTimes(1)
    expect(hHook.getSession()).toBeNull()

    const hClose = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-a' },
      sessionsClose: async () => {
        throw new Error('close failed')
      },
    })
    await hClose.web.start()

    await expect(hClose.web.signOut()).resolves.toBeUndefined()
    expect(hClose.wipe).toHaveBeenCalledTimes(1)
    expect(hClose.reload).toHaveBeenCalledTimes(1)
    expect(hClose.getSession()).toBeNull()
  })

  it('does not invoke onSignedIn or double-close when a subscribe listener signs out on set(signedIn)', async () => {
    const keyA = makeBytes(32, 0xc5)
    const h = makeHarness({
      open: async () => openedFor('acct-a', 'sess-a'),
    })
    await h.web.start()
    h.web.subscribe(() => {
      if (h.web.state().status === 'signedIn') void h.web.signOut()
    })

    await expect(
      h.web.openWebSessionWithTicket('a', keyA)
    ).rejects.toMatchObject({ reason: 'cancelled' })
    await h.web.signOut()

    expect(h.onSignedIn).not.toHaveBeenCalled()
    expect(h.sessions.close).toHaveBeenCalledTimes(1)
    expect(h.closeOpened).not.toHaveBeenCalled()
    expect(h.wipe).toHaveBeenCalledTimes(1)
    expect(h.getSession()).toBeNull()
  })

  it('never stores or revokes a stale shared same-ticket session when a newer retry is in flight or already revoked it', async () => {
    const open1 = deferred<OpenedSession>()
    const open2 = deferred<OpenedSession>()
    const keyA = makeBytes(32, 0xd1)
    let calls = 0

    const h1 = makeHarness({
      open: async (_ticket, _key, { onSigned }) => {
        calls += 1
        if (calls === 1) {
          onSigned({ payload: 'shared-p', signature: 'shared-s' })
          return open1.promise
        }
        return open2.promise
      },
    })
    await h1.web.start()

    const p1 = h1.web.openWebSessionWithTicket('ticket-shared', keyA)
    const p2 = h1.web.openWebSessionWithTicket('ticket-shared', keyA)

    open1.resolve(openedFor('acct-a', 'sess-shared', 'at-1'))
    await expect(p1).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h1.closeOpened).not.toHaveBeenCalled()
    expect(h1.sessions.adopt).not.toHaveBeenCalled()

    open2.resolve(openedFor('acct-a', 'sess-shared', 'at-2'))
    await expect(p2).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-shared',
      reload: false,
    })
    expect(h1.closeOpened).not.toHaveBeenCalled()
    expect(h1.onSignedIn).toHaveBeenCalledTimes(1)

    const revoked1 = deferred<OpenedSession>()
    const revoked2 = deferred<OpenedSession>()
    let revokedCalls = 0
    const h2 = makeHarness({
      open: async (_ticket, _key, { onSigned }) => {
        revokedCalls += 1
        if (revokedCalls === 1) {
          onSigned({ payload: 'rev-p', signature: 'rev-s' })
          return revoked1.promise
        }
        return revoked2.promise
      },
    })
    await h2.web.start()

    const pr1 = h2.web.openWebSessionWithTicket('ticket-rev', keyA)
    const pr2 = h2.web.openWebSessionWithTicket('ticket-rev', keyA, {
      expectAccountId: 'acct-expected',
    })

    revoked2.resolve(openedFor('acct-wrong', 'sess-revoked', 'at-rev-2'))
    await expect(pr2).rejects.toMatchObject({ reason: 'wrongAccount' })
    expect(h2.closeOpened).toHaveBeenCalledTimes(1)

    revoked1.resolve(openedFor('acct-wrong', 'sess-revoked', 'at-rev-1'))
    await expect(pr1).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h2.closeOpened).toHaveBeenCalledTimes(1)
    expect(h2.sessions.adopt).not.toHaveBeenCalled()
  })

  it('does not revoke live adopted replacement on rekeyed during onStored', async () => {
    const enter = deferred<void>()
    const resume = deferred<void>()
    const keyA = makeBytes(32, 0xd4)
    const h = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-previous' },
      closeWaitMs: 500,
    })
    await h.web.start()

    const first = h.web.openWebSessionWithTicket('a', keyA, {
      onStored: async () => {
        enter.resolve()
        await resume.promise
      },
    })
    await enter.promise
    h.web.rekeyed()
    resume.resolve()

    await expect(first).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.getSession()?.sessionId).toBe('sess-a')
    expect(h.closeOpened).not.toHaveBeenCalledWith('at-a')
  })

  it('reloads and publishes wiped on cross-tab signedIn during dirty switching so UI never mixes old and new accounts', async () => {
    const enter = deferred<void>()
    const resume = deferred<void>()
    const keyA = makeBytes(32, 0xd6)
    const keyB = makeBytes(32, 0xd7)
    const h = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-previous' },
      closeWaitMs: 500,
    })
    await h.web.start()

    const first = h.web.openWebSessionWithTicket('b', keyB, {
      onStored: async () => {
        enter.resolve()
        await resume.promise
      },
    })
    await enter.promise

    h.deliverTab({ type: 'signedIn', sessionId: 'sess-other' })
    resume.resolve()
    await expect(first).rejects.toMatchObject({ reason: 'cancelled' })

    expect(h.reload).toHaveBeenCalled()
    expect(h.tabs.publish).toHaveBeenCalledWith({ type: 'wiped' })
    expect(h.web.state()).toEqual({ status: 'loading' })
  })

  it('snapshots owned key and opened fields before first await without zeroing caller input', async () => {
    const keyA = makeBytes(32, 0xd8)
    const callerKey = new Uint8Array(keyA)
    const h1 = makeHarness()
    await h1.web.start()

    const pKey = h1.web.adoptSignupSession(
      callerKey,
      openedFor('acct-a', 'sess-a')
    )
    callerKey.fill(0)
    await expect(pKey).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a',
      reload: false,
    })
    expect(h1.getKey()).toEqual(keyA)
    expect(h1.onSignedIn).toHaveBeenCalledWith(keyA, 'acct-a')

    const untouchedKey = new Uint8Array(keyA)
    const hUntouched = makeHarness()
    await hUntouched.web.start()
    await hUntouched.web.openWebSessionWithTicket('a', untouchedKey)
    expect(untouchedKey).toEqual(keyA)

    const enter = deferred<void>()
    const resume = deferred<void>()
    const opened = openedFor('acct-a', 'sess-a')
    const h2 = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-prev' },
      ownerRead: async () => {
        enter.resolve()
        await resume.promise
        return 'acct-a'
      },
    })
    await h2.web.start()

    const pOpened = h2.web.adoptSignupSession(keyA, opened)
    await enter.promise
    opened.accountId = 'acct-b'
    opened.sessionId = 'sess-mutated'
    resume.resolve()

    await expect(pOpened).resolves.toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a',
      reload: false,
    })
    expect(h2.getOwner()).toBe('acct-a')
    expect(h2.getSession()).toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a',
    })
  })

  it('durably cleans up late owner and real disk key writes that finish after signOut settleWithin timeout without clobbering other tabs', async () => {
    const enterOwner = deferred<void>()
    const resumeOwner = deferred<void>()
    const keyA = makeBytes(32, 0xe1)
    const hOwner = makeHarness({
      closeWaitMs: 3,
      ownerWrite: async (id) => {
        if (id === 'acct-a') {
          enterOwner.resolve()
          await resumeOwner.promise
        }
        hOwner.setOwner(id)
      },
    })
    await hOwner.web.start()

    const pOwner = hOwner.web.openWebSessionWithTicket('a', keyA)
    await enterOwner.promise
    const outOwner = hOwner.web.signOut()
    await new Promise((resolve) => setTimeout(resolve, 40))
    resumeOwner.resolve()

    const [ownerErr] = await Promise.all([
      pOwner.catch((error: unknown) => error),
      outOwner,
    ])
    expect(ownerErr).toMatchObject({ reason: 'cancelled' })
    expect(hOwner.getOwner()).toBeNull()
    expect(hOwner.markWipePending.mock.calls.length).toBeGreaterThanOrEqual(2)

    const diskSecrets = new Map<string, Uint8Array>()
    const enterKey = deferred<void>()
    const resumeKey = deferred<void>()
    let owner: string | null = null
    let session: { accountId: string; sessionId: string } | null = null
    const markWipePending = vi.fn(async () => undefined)
    const realKey = createWebAccountKey({
      secrets: {
        read: async (name) => diskSecrets.get(name) ?? null,
        write: async (name, value) => {
          if (value) {
            enterKey.resolve()
            await resumeKey.promise
            diskSecrets.set(name, new Uint8Array(value))
          } else {
            diskSecrets.delete(name)
          }
        },
      },
      randomBytes: (n) => makeBytes(n, 0xe2),
      publicKeyOf: accountPubOf,
    })

    const web = createWebAccount({
      sessions: {
        adopt: vi.fn(async (_k, opened) => {
          session = { accountId: opened.accountId, sessionId: opened.sessionId }
          return 'saved' as const
        }),
        close: vi.fn(async () => {
          session = null
        }),
        forget: vi.fn(() => {
          session = null
        }),
        receive: vi.fn(),
        ready: vi.fn(async () => undefined),
        snapshot: vi.fn(() => session),
      },
      accountKey: realKey,
      tabs: { publish: vi.fn(), subscribe: vi.fn(() => () => undefined) },
      owner: {
        read: vi.fn(async () => owner),
        write: vi.fn(async (next) => {
          owner = next
        }),
      },
      hasLocalData: () => false,
      open: async () => openedFor('acct-a', 'sess-a'),
      closeOpened: vi.fn(async () => undefined),
      markWipePending,
      wipe: vi.fn(async () => {
        owner = null
        session = null
        diskSecrets.clear()
      }),
      reload: vi.fn(),
      keyRetiredPending: {
        read: vi.fn(async () => null),
        write: vi.fn(async () => undefined),
      },
      closeWaitMs: 3,
      flushWaitMs: 10,
    })
    await web.start()

    const pKey = web.openWebSessionWithTicket('a', keyA)
    await enterKey.promise
    const outKey = web.signOut()
    await new Promise((resolve) => setTimeout(resolve, 40))
    resumeKey.resolve()

    const [keyErr] = await Promise.all([
      pKey.catch((error: unknown) => error),
      outKey,
    ])
    expect(keyErr).toMatchObject({ reason: 'cancelled' })
    expect(diskSecrets.has('account-key')).toBe(false)
    expect(realKey.current()).toBeNull()
    expect(owner).toBeNull()
    expect(markWipePending.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('prevents stranded wipe-pending after superseded markWipePending and retires stranded sealed key on failed or skipped adoption', async () => {
    const markEntered = deferred<void>()
    const markResume = deferred<void>()
    let markCalls = 0
    const keyA = makeBytes(32, 0xe4)
    const keyB = makeBytes(32, 0xe5)
    let wipePendingOnDisk = false

    const hMark = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-a' },
      markWipePending: async () => {
        markCalls += 1
        wipePendingOnDisk = true
        if (markCalls === 1) {
          markEntered.resolve()
          await markResume.promise
        }
      },
      wipe: async () => {
        wipePendingOnDisk = false
        hMark.setOwner(null)
        hMark.setSession(null)
        hMark.setKey(null)
      },
    })
    await hMark.web.start()

    const pSwitch = hMark.web.adoptSignupSession(
      keyB,
      openedFor('acct-b', 'sess-b')
    )
    await markEntered.promise
    const pSame = hMark.web.adoptSignupSession(
      keyA,
      openedFor('acct-a', 'sess-a2')
    )
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    markResume.resolve()

    const [switchErr, sameRes] = await Promise.all([
      pSwitch.catch((error: unknown) => error),
      pSame,
    ])
    expect(switchErr).toMatchObject({ reason: 'cancelled' })
    expect(sameRes).toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a2',
      reload: true,
    })
    expect(wipePendingOnDisk).toBe(false)
    expect(hMark.wipe).toHaveBeenCalledTimes(1)

    for (const adoptResult of ['failed', 'skipped'] as const) {
      const diskSecrets = new Map<string, Uint8Array>([
        ['account-key', new Uint8Array(keyA)],
      ])
      let owner: string | null = 'acct-a'
      let session: { accountId: string; sessionId: string } | null = {
        accountId: 'acct-a',
        sessionId: 'sess-a',
      }
      const realKey = createWebAccountKey({
        secrets: {
          read: async (name) => diskSecrets.get(name) ?? null,
          write: async (name, value) => {
            if (value) diskSecrets.set(name, new Uint8Array(value))
            else diskSecrets.delete(name)
          },
        },
        randomBytes: (n) => makeBytes(n, 0xe6),
        publicKeyOf: accountPubOf,
      })

      const web = createWebAccount({
        sessions: {
          adopt: vi.fn(async () => adoptResult),
          close: vi.fn(async () => {
            session = null
          }),
          forget: vi.fn(() => {
            session = null
          }),
          receive: vi.fn(),
          ready: vi.fn(async () => undefined),
          snapshot: vi.fn(() => session),
        },
        accountKey: realKey,
        tabs: { publish: vi.fn(), subscribe: vi.fn(() => () => undefined) },
        owner: {
          read: vi.fn(async () => owner),
          write: vi.fn(async (next) => {
            owner = next
          }),
        },
        hasLocalData: () => false,
        open: async () => openedFor('acct-b', 'sess-b'),
        closeOpened: vi.fn(async () => undefined),
        markWipePending: vi.fn(async () => undefined),
        wipe: vi.fn(async () => {
          owner = null
          session = null
          diskSecrets.clear()
        }),
        reload: vi.fn(),
        keyRetiredPending: {
          read: vi.fn(async () => null),
          write: vi.fn(async () => undefined),
        },
      })
      await web.start()

      await expect(
        web.adoptSignupSession(keyB, openedFor('acct-b', 'sess-b'))
      ).rejects.toMatchObject({
        reason: adoptResult === 'failed' ? 'storage' : 'cancelled',
      })
      expect(diskSecrets.has('account-key')).toBe(false)
      expect(owner).toBeNull()
    }
  })

  it('guards all keyChanged retirement steps by epoch so stale rejections after later rekeyed never wipe the browser', async () => {
    const secondReadEntered = deferred<void>()
    const secondReadReject = deferred<KeyRetiredPending | null>()
    const keyA = makeBytes(32, 0xe8)
    const h = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-a' },
    })
    let readCalls = 0
    const keyRetiredRead = vi.fn(async () => {
      readCalls += 1
      if (readCalls === 1) return null
      secondReadEntered.resolve()
      return secondReadReject.promise
    })
    const web = createWebAccount({
      sessions: h.sessions,
      accountKey: h.accountKey,
      tabs: h.tabs,
      owner: { read: h.ownerRead, write: h.ownerWrite },
      hasLocalData: () => false,
      open: h.open,
      closeOpened: h.closeOpened,
      markWipePending: h.markWipePending,
      wipe: h.wipe,
      reload: h.reload,
      onEnded: h.onEnded,
      keyRetiredPending: {
        read: keyRetiredRead,
        write: h.keyRetiredPendingWrite,
      },
    })
    await web.start()

    web.ended('key_changed', { fromTab: false })
    await secondReadEntered.promise

    web.rekeyed()
    secondReadReject.reject(new Error('stale idb error'))
    await new Promise<void>((resolve) => setTimeout(resolve, 10))

    expect(h.wipe).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.onEnded).not.toHaveBeenCalled()
  })

  it('releases superseded teardown read handles without blocking newer sign-in loads while preserving active mutation gates', async () => {
    const snapshot: AuthoritativeCommittedAccountSnapshot = {
      accountId: encodeBase64Url(makeBytes(16, 0xec)),
      keyEpoch: 1,
      keyGeneration: 1,
      publicKey: encodeBase64Url(
        makeBytes(PQ_PROOF_SIZES.publicKeyBytes, 0xed)
      ),
    }
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => snapshot,
    })
    const endedReadEntered = deferred<void>()
    const endedReadResume = deferred<string | null>()
    let holdEndedRead = false
    const keyA = makeBytes(32, 0xee)

    const h = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-1' },
      commitmentLifecycle: lifecycle,
      ownerRead: async () => {
        if (holdEndedRead) {
          holdEndedRead = false
          endedReadEntered.resolve()
          return endedReadResume.promise
        }
        return h.getOwner()
      },
    })
    await h.web.start()

    holdEndedRead = true
    h.web.ended('expired', { fromTab: false })
    await endedReadEntered.promise

    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })

    await h.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-2'))
    const loaded = await lifecycle.load()
    expect(loaded).not.toBeNull()

    endedReadResume.resolve('acct-a')
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    expect(lifecycle.getCurrentCommitment()?.revision).toBe(loaded?.revision)

    const writeEntered = deferred<void>()
    const writeResume = deferred<void>()
    const mutationLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => snapshot,
    })
    const hMut = makeHarness({
      initialOwner: 'acct-a',
      initialKey: keyA,
      initialSession: { accountId: 'acct-a', sessionId: 'sess-1' },
      commitmentLifecycle: mutationLifecycle,
      keyRetiredPendingWrite: async () => {
        writeEntered.resolve()
        await writeResume.promise
      },
    })
    await hMut.web.start()

    const deciding = hMut.web.decide('key_changed', {
      accountPub: accountPubOf(keyA),
      changedAt: 100,
    })
    await writeEntered.promise
    hMut.web.rekeyed()
    await expect(mutationLifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })

    writeResume.resolve()
    await deciding
    await expect(mutationLifecycle.load()).resolves.not.toBeNull()
  })

  it('keeps forward commitment transition fenced during active storage mutations and rollback while releasing post-mutation waits', async () => {
    const snapshot: AuthoritativeCommittedAccountSnapshot = {
      accountId: encodeBase64Url(makeBytes(16, 0xf1)),
      keyEpoch: 1,
      keyGeneration: 1,
      publicKey: encodeBase64Url(
        makeBytes(PQ_PROOF_SIZES.publicKeyBytes, 0xf2)
      ),
    }

    for (const step of ['keySave', 'sessionsAdopt'] as const) {
      for (const trigger of ['rekeyed', 'ended'] as const) {
        const stepEntered = deferred<void>()
        const stepResume = deferred<void>()
        const rollbackEntered = deferred<void>()
        const rollbackResume = deferred<void>()
        const lifecycle = createAccountCommitmentLifecycle({
          loadCommitment: async () => snapshot,
        })
        const keyA = makeBytes(32, 0xf3)

        const h = makeHarness({
          commitmentLifecycle: lifecycle,
          ownerWrite: async (next) => {
            if (next === null && step === 'keySave') {
              rollbackEntered.resolve()
              await rollbackResume.promise
            }
            h.setOwner(next)
          },
          accountKeySave:
            step === 'keySave'
              ? async (next) => {
                  stepEntered.resolve()
                  await stepResume.promise
                  h.setKey(next)
                }
              : undefined,
          sessionsAdopt:
            step === 'sessionsAdopt'
              ? async (_k, opened) => {
                  stepEntered.resolve()
                  await stepResume.promise
                  h.setSession({
                    accountId: opened.accountId,
                    sessionId: opened.sessionId,
                  })
                  return 'saved' as const
                }
              : undefined,
        })
        await h.web.start()

        const p1 = h.web.adoptSignupSession(keyA, openedFor('acct-a', 'sess-a'))
        await stepEntered.promise

        if (trigger === 'rekeyed') {
          h.web.rekeyed()
        } else {
          h.web.ended('expired', { fromTab: false })
          await vi.waitFor(() => {
            expect(h.web.state()).toMatchObject({
              status: 'signedOut',
              ended: 'expired',
            })
          })
        }

        await expect(lifecycle.load()).rejects.toMatchObject({
          code: 'transition_in_progress',
        })

        stepResume.resolve()
        if (step === 'keySave') {
          await rollbackEntered.promise
          await expect(lifecycle.load()).rejects.toMatchObject({
            code: 'transition_in_progress',
          })
          rollbackResume.resolve()
        }

        await expect(p1).rejects.toMatchObject({ reason: 'cancelled' })
        expect(lifecycle.getCurrentCommitment()).toBeNull()
        await expect(lifecycle.load()).resolves.not.toBeNull()
      }
    }

    const onStoredEntered = deferred<void>()
    const onStoredResume = deferred<void>()
    const postMutationLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => snapshot,
    })
    const keyB = makeBytes(32, 0xf4)
    const hPost = makeHarness({
      commitmentLifecycle: postMutationLifecycle,
      open: async () => openedFor('acct-b', 'sess-b'),
    })
    await hPost.web.start()

    const pPost = hPost.web.openWebSessionWithTicket('b', keyB, {
      onStored: async () => {
        onStoredEntered.resolve()
        await onStoredResume.promise
      },
    })
    await onStoredEntered.promise

    hPost.web.rekeyed()
    const loaded = await postMutationLifecycle.load()
    expect(loaded).not.toBeNull()

    onStoredResume.resolve()
    await expect(pPost).rejects.toMatchObject({ reason: 'cancelled' })
    expect(postMutationLifecycle.getCurrentCommitment()?.revision).toBe(
      loaded?.revision
    )
  })

  it('never lets a rejected keepData open or failing transition gate cancel an active valid sign-in and strand state', async () => {
    for (const pauseAt of ['keyRetiredPending', 'onStored'] as const) {
      const aOwnerReadEntered = deferred<void>()
      const aOwnerReadResume = deferred<void>()
      const bHasLocalDataEntered = deferred<void>()
      const bHasLocalDataResume = deferred<boolean>()
      const aPostAdoptEntered = deferred<void>()
      const aPostAdoptResume = deferred<void>()
      const keyA = makeBytes(32, 0xf5)
      const keyB = makeBytes(32, 0xf6)
      let ownerReadCalls = 0
      let hasLocalDataCalls = 0
      let holdAOwnerRead = false

      const h = makeHarness({
        ownerRead: async () => {
          ownerReadCalls += 1
          if (holdAOwnerRead && ownerReadCalls === 3) {
            holdAOwnerRead = false
            aOwnerReadEntered.resolve()
            await aOwnerReadResume.promise
          }
          return h.getOwner()
        },
        hasLocalData: async () => {
          hasLocalDataCalls += 1
          if (hasLocalDataCalls === 2) {
            bHasLocalDataEntered.resolve()
            return bHasLocalDataResume.promise
          }
          return false
        },
        keyRetiredPendingWrite:
          pauseAt === 'keyRetiredPending'
            ? async () => {
                aPostAdoptEntered.resolve()
                await aPostAdoptResume.promise
              }
            : undefined,
        open: async (ticket) =>
          ticket === 'a'
            ? openedFor('acct-a', 'sess-a', 'at-a')
            : openedFor('acct-b', 'sess-b', 'at-b'),
        closeWaitMs: 500,
      })
      await h.web.start()

      holdAOwnerRead = true
      const pA = h.web.openWebSessionWithTicket('a', keyA, {
        onStored:
          pauseAt === 'onStored'
            ? async () => {
                aPostAdoptEntered.resolve()
                await aPostAdoptResume.promise
              }
            : undefined,
      })
      await aOwnerReadEntered.promise

      const pB = h.web
        .openWebSessionWithTicket('b', keyB, { keepData: true })
        .catch((error: unknown) => error)
      await bHasLocalDataEntered.promise

      aOwnerReadResume.resolve()
      await aPostAdoptEntered.promise

      bHasLocalDataResume.resolve(false)
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
      aPostAdoptResume.resolve()

      const [resA, errB] = await Promise.all([pA, pB])
      expect(resA).toEqual({
        accountId: 'acct-a',
        sessionId: 'sess-a',
        reload: false,
      })
      expect(errB).toMatchObject({ reason: 'otherAccount' })
      expect(h.web.state()).toEqual({
        status: 'signedIn',
        accountId: 'acct-a',
      })
      expect(h.getOwner()).toBe('acct-a')
      expect(h.getKey()).toEqual(keyA)
      expect(h.getSession()).toEqual({
        accountId: 'acct-a',
        sessionId: 'sess-a',
      })
      expect(h.onSignedIn).toHaveBeenCalledTimes(1)
      expect(h.closeOpened).toHaveBeenCalledWith('at-b')
      expect(h.closeOpened).not.toHaveBeenCalledWith('at-a')
    }

    const aGateEntered = deferred<void>()
    const aGateResume = deferred<void>()
    let beginCalls = 0
    const keyA = makeBytes(32, 0xf7)
    const keyB = makeBytes(32, 0xf8)
    const hGate = makeHarness({
      commitmentLifecycle: {
        invalidate: vi.fn(),
        dispose: vi.fn(),
        beginTransition: () => {
          beginCalls += 1
          if (beginCalls === 3) {
            throw new Error('broken gate on second sign-in')
          }
          return { finish: vi.fn() }
        },
      },
      keyRetiredPendingWrite: async () => {
        aGateEntered.resolve()
        await aGateResume.promise
      },
      open: async (ticket) =>
        ticket === 'a'
          ? openedFor('acct-a', 'sess-a', 'at-a')
          : openedFor('acct-b', 'sess-b', 'at-b'),
    })
    await hGate.web.start()

    const pA = hGate.web.openWebSessionWithTicket('a', keyA)
    await aGateEntered.promise

    const pB = hGate.web
      .openWebSessionWithTicket('b', keyB)
      .catch((error: unknown) => error)
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
    aGateResume.resolve()

    const [resA, errB] = await Promise.all([pA, pB])
    expect(resA).toEqual({
      accountId: 'acct-a',
      sessionId: 'sess-a',
      reload: false,
    })
    expect(errB).toMatchObject({ code: 'invalidation_failed' })
    expect(hGate.web.state()).toEqual({
      status: 'signedIn',
      accountId: 'acct-a',
    })
    expect(hGate.onSignedIn).toHaveBeenCalledTimes(1)
  })

  it.each(['adopt', 'retirementClear'] as const)(
    'keeps the adopted replacement live when rekeyed during %s on a switch',
    async (step) => {
      const entered = deferred<void>()
      const resume = deferred<void>()
      const pause = () => {
        entered.resolve()
        return resume.promise
      }
      const keyB = makeBytes(32, 0xfa)
      const h = makeHarness({
        initialOwner: 'acct-a',
        initialKey: makeBytes(32, 0xf9),
        initialSession: { accountId: 'acct-a', sessionId: 'sess-prev' },
        sessionsAdopt:
          step === 'adopt'
            ? async (_key, opened) => {
                h.setSession({
                  accountId: opened.accountId,
                  sessionId: opened.sessionId,
                })
                await pause()
                return 'saved' as const
              }
            : undefined,
        keyRetiredPendingWrite: step === 'retirementClear' ? pause : undefined,
      })
      await h.web.start()
      const opening = h.web.openWebSessionWithTicket('b', keyB)
      await entered.promise
      h.web.rekeyed()
      resume.resolve()
      await expect(opening).rejects.toMatchObject({ reason: 'cancelled' })
      expect(h.reload).toHaveBeenCalledTimes(1)
      expect(h.closeOpened).not.toHaveBeenCalledWith('at-b')
      expect(h.getSession()?.sessionId).toBe('sess-b')
      expect(h.getOwner()).toBe('acct-b')
      expect(h.getKey()).toEqual(keyB)
    }
  )

  it('preserves newly adopted switching session on server and clears dirtyWipe when rekeyed fires during onStored', async () => {
    for (const initialMode of ['signedIn', 'signedOutWithKeptData'] as const) {
      const enter = deferred<void>()
      const resume = deferred<void>()
      const keyA = makeBytes(32, 0xf9)
      const keyB = makeBytes(32, 0xfa)
      const h = makeHarness({
        initialOwner: 'acct-a',
        initialKey: initialMode === 'signedIn' ? keyA : null,
        initialSession:
          initialMode === 'signedIn'
            ? { accountId: 'acct-a', sessionId: 'sess-prev' }
            : null,
        open: async () => openedFor('acct-b', 'sess-b', 'at-b'),
        closeWaitMs: 500,
      })
      await h.web.start()

      const p = h.web.openWebSessionWithTicket('b', keyB, {
        onStored: async () => {
          enter.resolve()
          await resume.promise
        },
      })
      await enter.promise

      h.web.rekeyed()
      resume.resolve()

      await expect(p).rejects.toMatchObject({ reason: 'cancelled' })
      expect(h.reload).toHaveBeenCalledTimes(1)
      expect(h.tabs.publish).toHaveBeenCalledWith({ type: 'wiped' })
      expect(h.closeOpened).not.toHaveBeenCalledWith('at-b')
      expect(h.sessions.forget).not.toHaveBeenCalled()
      expect(h.getOwner()).toBe('acct-b')
      expect(h.getKey()).toEqual(keyB)
      expect(h.getSession()).toEqual({
        accountId: 'acct-b',
        sessionId: 'sess-b',
      })
    }
  })

  it('preserves cross-tab reload guard when rekeyed or ended fires before unload after tabReload', async () => {
    for (const lateEvent of ['rekeyed', 'ended'] as const) {
      const saveEntered = deferred<void>()
      const saveResume = deferred<void>()
      const keyA = makeBytes(32, 0xfb)
      const h = makeHarness({
        accountKeySave: async () => {
          saveEntered.resolve()
          await saveResume.promise
        },
        open: async () => openedFor('acct-a', 'sess-a', 'at-a'),
      })
      await h.web.start()

      const p = h.web.openWebSessionWithTicket('a', keyA)
      await saveEntered.promise
      expect(h.getOwner()).toBe('acct-a')

      h.setOwner('acct-c')
      h.deliverTab({ type: 'signedIn', sessionId: 'sess-tab2' })
      expect(h.reload).toHaveBeenCalledTimes(1)

      if (lateEvent === 'rekeyed') {
        h.web.rekeyed()
      } else {
        h.web.ended('expired', { fromTab: false })
        await new Promise<void>((resolve) => setTimeout(resolve, 10))
      }

      saveResume.resolve()
      await expect(p).rejects.toMatchObject({ reason: 'cancelled' })
      expect(h.getOwner()).toBe('acct-c')
      expect(h.accountKey.retire).not.toHaveBeenCalled()
      expect(h.sessions.forget).not.toHaveBeenCalled()
    }
  })
})

describe('web account switch interruption', () => {
  const signedIn = {
    initialOwner: 'acct-a',
    initialKey: makeBytes(32, 1),
    initialSession: { accountId: 'acct-a', sessionId: 'sess-prev' },
  }

  it.each(['owner', 'seal', 'adopt', 'onStored'] as const)(
    'removes unfinished replacement credentials after cancellation during %s',
    async (step) => {
      const entered = deferred()
      const resume = deferred()
      const pause = () => {
        entered.resolve()
        return resume.promise
      }
      const h = makeHarness({ ...signedIn, closeWaitMs: 1000 })
      await h.web.start()
      if (step === 'owner')
        h.ownerWrite.mockImplementationOnce(async (next) => {
          h.setOwner(next)
          await pause()
        })
      if (step === 'seal')
        h.accountKey.seal.mockImplementationOnce(async (key) => {
          h.setKey(key)
          await pause()
        })
      if (step === 'adopt')
        h.sessions.adopt.mockImplementationOnce(async () => {
          await pause()
          return 'skipped'
        })
      const result = h.web.openWebSessionWithTicket('b', makeBytes(32, 2), {
        onStored: step === 'onStored' ? pause : undefined,
      })
      await entered.promise
      if (step === 'onStored') h.web.ended('expired', { fromTab: false })
      else h.web.rekeyed()
      resume.resolve()
      await expect(result).rejects.toMatchObject({ reason: 'cancelled' })
      await vi.waitFor(() => expect(h.reload).toHaveBeenCalledTimes(1))
      expect(h.getOwner()).toBeNull()
      expect(h.getKey()).toBeNull()
      expect(h.getSession()).toBeNull()
      expect(h.closeOpened).toHaveBeenCalledWith('at-b')
    }
  )

  it.each(['cancelled', 'failed'] as const)(
    'does not overwrite a new tab owner after a %s adoption rolls back',
    async (reason) => {
      const entered = deferred()
      const resume = deferred()
      const h = makeHarness()
      await h.web.start()
      h.sessions.adopt.mockImplementationOnce(async () => {
        if (reason === 'cancelled') h.web.rekeyed()
        return 'failed'
      })
      h.accountKey.retire.mockImplementationOnce(async () => {
        entered.resolve()
        await resume.promise
        return true
      })
      const result = h.web.openWebSessionWithTicket('a', makeBytes(32, 3))
      await entered.promise
      h.setOwner('acct-c')
      h.deliverTab({ type: 'signedIn', sessionId: 'sess-tab2' })
      resume.resolve()
      await expect(result).rejects.toBeInstanceOf(WebSignInError)
      expect(h.getOwner()).toBe('acct-c')
      expect(h.ownerWrite).toHaveBeenCalledTimes(1)
    }
  )

  it.each(['cancelled', 'failed'] as const)(
    'finishes an inherited wipe when the successor is %s before marking it',
    async (reason) => {
      const marked = deferred()
      const resume = deferred()
      const h = makeHarness(signedIn)
      await h.web.start()
      h.markWipePending.mockImplementationOnce(async () => {
        marked.resolve()
        await resume.promise
      })
      h.sessions.close
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(async () => {
          if (reason === 'cancelled') h.web.rekeyed()
          else throw new Error('close failed')
        })
      const first = h.web.adoptSignupSession(
        makeBytes(32, 4),
        openedFor('acct-b', 'sess-b')
      )
      await marked.promise
      const second = h.web.adoptSignupSession(
        makeBytes(32, 5),
        openedFor('acct-c', 'sess-c')
      )
      await new Promise((resolve) => setTimeout(resolve, 0))
      resume.resolve()
      const results = await Promise.allSettled([first, second])
      expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
      await vi.waitFor(() => expect(h.reload).toHaveBeenCalledTimes(1))
      expect(h.wipe).toHaveBeenCalledTimes(1)
      expect(h.getOwner()).toBeNull()
    }
  )

  it('does not apply a prior tab notification to a later local supersession', async () => {
    const entered = deferred()
    const resume = deferred()
    const h = makeHarness(signedIn)
    await h.web.start()
    h.deliverTab({ type: 'signedIn', sessionId: 'sess-tab2' })
    h.accountKey.save.mockImplementationOnce(async (next) => {
      h.setKey(next)
      entered.resolve()
      await resume.promise
    })
    const key = makeBytes(32, 6)
    const older = h.web.adoptSignupSession(
      key,
      openedFor('acct-a', 'sess-older')
    )
    await entered.promise
    const newer = h.web.adoptSignupSession(
      signedIn.initialKey,
      openedFor('acct-a', 'sess-newer')
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    resume.resolve()
    await expect(older).rejects.toMatchObject({ reason: 'cancelled' })
    await newer
    expect(h.accountKey.retire).toHaveBeenCalledWith(accountPubOf(key))
    expect(h.getKey()).toEqual(signedIn.initialKey)
  })

  it('keeps the second retry in flight after a third request rejects', async () => {
    const first = deferred<OpenedSession>()
    const second = deferred<OpenedSession>()
    let calls = 0
    const h = makeHarness({
      open: async (_ticket, _key, { onSigned }) => {
        calls += 1
        if (calls === 1) {
          onSigned({ payload: 'same-p', signature: 'same-s' })
          return first.promise
        }
        if (calls === 2) return second.promise
        throw new Error('offline')
      },
    })
    await h.web.start()
    const key = makeBytes(32, 1)
    const old = h.web.openWebSessionWithTicket('shared', key)
    const current = h.web.openWebSessionWithTicket('shared', key)
    await expect(h.web.openWebSessionWithTicket('shared', key)).rejects.toThrow(
      'offline'
    )
    first.resolve(openedFor('acct-a', 'shared', 'first-token'))
    const result = await old.catch((error: unknown) => error)
    second.resolve(openedFor('acct-a', 'shared', 'second-token'))
    await current
    expect(result).toMatchObject({ reason: 'cancelled' })
    expect(h.closeOpened).not.toHaveBeenCalled()
    expect(h.sessions.adopt).toHaveBeenCalledOnce()
  })

  it('does not adopt a shared session closed during a newer preflight', async () => {
    const oldOpen = deferred<OpenedSession>()
    const retryEntered = deferred()
    const retryResult = deferred<'keyHeld'>()
    const waiting = deferred()
    let retryEnteredOnce = false
    const h = makeHarness({
      open: async (_ticket, _key, { signed, onSigned }) => {
        if (signed) return openedFor('acct-a', 'shared', 'retry-token')
        onSigned({ payload: 'shared-p', signature: 'shared-s' })
        return oldOpen.promise
      },
      signUpKeyHeld: async () => {
        if (retryEnteredOnce) {
          waiting.resolve()
          return null
        }
        retryEnteredOnce = true
        retryEntered.resolve()
        return retryResult.promise
      },
    })
    await h.web.start()
    const key = makeBytes(32, 1)
    const older = h.web.openWebSessionWithTicket('shared', key)
    const retry = h.web.openWebSessionWithTicket('shared', key)
    await retryEntered.promise
    oldOpen.resolve(openedFor('acct-a', 'shared', 'older-token'))
    await waiting.promise
    retryResult.resolve('keyHeld')
    await expect(retry).rejects.toMatchObject({ reason: 'keyHeld' })
    await expect(older).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.closeOpened).toHaveBeenCalledTimes(1)
    expect(h.sessions.adopt).not.toHaveBeenCalled()
    expect(h.accountKey.save).not.toHaveBeenCalled()
  })

  it('does not publish a launch snapshot while reloading into a new account', async () => {
    const entered = deferred()
    const resume = deferred()
    const h = makeHarness({
      ...signedIn,
      accountKeySeal: async () => undefined,
      closeWaitMs: 1000,
    })
    const switching = h.web.openWebSessionWithTicket('b', makeBytes(32, 2), {
      onStored: async () => {
        entered.resolve()
        await resume.promise
      },
    })
    await entered.promise
    const launch = await h.web.start()
    resume.resolve()
    await switching
    expect(launch.status).toBe('loading')
    expect(h.sessions.forget).not.toHaveBeenCalled()
    expect(h.reload).toHaveBeenCalledOnce()
  })

  it.each(['a', 'b'])(
    'remembers expiry across a rekey during adoption of %s',
    async (ticket) => {
      const entered = deferred()
      const resume = deferred()
      const h = makeHarness({ ...signedIn, closeWaitMs: 1000 })
      await h.web.start()
      const opening = h.web.openWebSessionWithTicket(ticket, makeBytes(32, 2), {
        onStored: async () => {
          entered.resolve()
          await resume.promise
        },
      })
      await entered.promise
      h.web.ended('expired', { fromTab: false })
      h.web.rekeyed()
      resume.resolve()
      await expect(opening).rejects.toMatchObject({ reason: 'cancelled' })
      if (ticket === 'b') {
        await vi.waitFor(() => expect(h.reload).toHaveBeenCalledOnce())
        expect(h.getOwner()).toBeNull()
        expect(h.getKey()).toBeNull()
      }
      expect(h.getSession()).toBeNull()
      expect(h.closeOpened).toHaveBeenCalledWith('at-' + ticket)
    }
  )

  it('restores the prior owner on storage failure after closing the opening session', async () => {
    const h = makeHarness(signedIn)
    await h.web.start()
    h.ownerWrite.mockClear()
    h.sessions.adopt.mockResolvedValueOnce('failed')
    await expect(
      h.web.openWebSessionWithTicket('a', signedIn.initialKey)
    ).rejects.toMatchObject({ reason: 'storage' })
    expect(h.closeOpened).toHaveBeenCalledWith('at-a')
    expect(h.ownerWrite.mock.calls).toEqual([['acct-a'], ['acct-a']])
    expect(h.getSession()).toEqual(signedIn.initialSession)
  })

  it('does not publish retained data during an interrupted switch', async () => {
    const entered = deferred()
    const resume = deferred()
    const h = makeHarness({ ...signedIn, closeWaitMs: 1000 })
    await h.web.start()
    const opening = h.web.openWebSessionWithTicket('b', makeBytes(32, 2), {
      onStored: async () => {
        entered.resolve()
        await resume.promise
      },
    })
    await entered.promise
    h.web.ended('expired', { fromTab: false })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const pending = h.web.state()
    resume.resolve()
    await expect(opening).rejects.toMatchObject({ reason: 'cancelled' })
    await vi.waitFor(() => expect(h.reload).toHaveBeenCalledOnce())
    expect(pending).toMatchObject({
      status: 'signedOut',
      ended: 'expired',
      keptData: false,
    })
  })

  it('preserves another tab’s key when a local rekey follows a tab sign-in', async () => {
    const entered = deferred()
    const resume = deferred()
    const h = makeHarness(signedIn)
    await h.web.start()
    h.accountKey.save.mockImplementationOnce(async (next) => {
      h.setKey(next)
      entered.resolve()
      await resume.promise
    })
    const key = makeBytes(32, 6)
    const older = h.web.adoptSignupSession(
      key,
      openedFor('acct-a', 'sess-older')
    )
    await entered.promise
    h.deliverTab({ type: 'signedIn', sessionId: 'sess-tab' })
    h.web.rekeyed()
    resume.resolve()
    await expect(older).rejects.toMatchObject({ reason: 'cancelled' })
    expect(h.accountKey.retire).not.toHaveBeenCalled()
    expect(h.getKey()).toEqual(key)
  })

  it('does not publish a stale signed-out launch snapshot during adoption', async () => {
    const adopting = deferred()
    const resume = deferred()
    const read = deferred<string | null>()
    const h = makeHarness()
    h.sessions.adopt.mockImplementationOnce(async (_key, opened) => {
      adopting.resolve()
      await resume.promise
      h.setSession({ accountId: opened.accountId, sessionId: opened.sessionId })
      return 'saved'
    })
    const opening = h.web.openWebSessionWithTicket('a', makeBytes(32, 8))
    await adopting.promise
    h.ownerRead.mockImplementationOnce(() => read.promise)
    const launch = h.web.start()
    await new Promise((resolve) => setTimeout(resolve, 0))
    resume.resolve()
    await opening
    read.resolve(null)
    await launch
    expect(h.web.state()).toEqual({ status: 'signedIn', accountId: 'acct-a' })
  })

  it.each([
    'late adoption',
    'failed close',
    'failed close after flush',
  ] as const)('revokes a session left by sign-out during %s', async (phase) => {
    const entered = deferred()
    const resume = deferred()
    const wipe = deferred()
    const finishWipe = deferred()
    const flush = deferred()
    const h = makeHarness({
      closeWaitMs: phase === 'late adoption' ? 20 : 1000,
      flushWaitMs: 1000,
    })
    await h.web.start()
    h.markWipePending
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        wipe.resolve()
        await finishWipe.promise
      })
    if (phase === 'late adoption') {
      h.sessions.adopt.mockImplementationOnce(async (_key, opened) => {
        entered.resolve()
        await resume.promise
        h.setSession({
          accountId: opened.accountId,
          sessionId: opened.sessionId,
        })
        return 'saved'
      })
    } else {
      h.sessions.close.mockRejectedValueOnce(new Error('failed close'))
    }
    if (phase === 'failed close after flush')
      h.web.beforeSignOut(() => flush.promise)
    const opening = h.web.openWebSessionWithTicket('a', makeBytes(32, 2), {
      onStored: async () => {
        entered.resolve()
        await resume.promise
      },
    })
    await entered.promise
    const signingOut = h.web.signOut()
    if (phase !== 'failed close after flush') await wipe.promise
    resume.resolve()
    await expect(opening).rejects.toMatchObject({ reason: 'cancelled' })
    if (phase === 'failed close after flush') {
      expect(h.getSession()?.sessionId).toBe('sess-a')
      flush.resolve()
      await wipe.promise
    }
    const sessionBeforeWipe = h.getSession()
    finishWipe.resolve()
    await signingOut
    expect(sessionBeforeWipe).toBeNull()
    expect(h.closeOpened).toHaveBeenCalledExactlyOnceWith('at-a')
    expect(h.reload).toHaveBeenCalledOnce()
  })

  it.each([
    ['a', 'expired', 'first'],
    ['a', 'expired', 'second'],
    ['b', 'expired', 'first'],
    ['b', 'rekeyed', 'first'],
    ['b', 'rekeyed', 'second'],
  ] as const)(
    'revokes the provisional %s session when %s interrupts both sign-ins (%s settles first)',
    async (ticket, event, order) => {
      const stored = deferred()
      const finish = deferred()
      const read = deferred()
      const resume = deferred()
      const h = makeHarness({ ...signedIn, closeWaitMs: 1000 })
      await h.web.start()
      const first = h.web.openWebSessionWithTicket(ticket, makeBytes(32, 2), {
        onStored: async () => {
          stored.resolve()
          await finish.promise
        },
      })
      await stored.promise
      h.ownerRead.mockImplementationOnce(async () => {
        read.resolve()
        await resume.promise
        return h.getOwner()
      })
      const second = h.web.openWebSessionWithTicket('c', makeBytes(32, 3))
      await read.promise
      if (event === 'expired') h.web.ended('expired', { fromTab: false })
      else h.web.rekeyed()
      const settleFirst = async () => {
        finish.resolve()
        await expect(first).rejects.toMatchObject({ reason: 'cancelled' })
      }
      if (order === 'first') await settleFirst()
      resume.resolve()
      await expect(second).rejects.toMatchObject({ reason: 'cancelled' })
      if (order === 'second') await settleFirst()
      if (ticket === 'b')
        await vi.waitFor(() => expect(h.reload).toHaveBeenCalledOnce())
      expect(h.getSession()).toBeNull()
      expect(h.closeOpened).toHaveBeenCalledWith('at-' + ticket)
      expect(h.closeOpened).toHaveBeenCalledWith('at-c')
      expect(h.closeOpened).toHaveBeenCalledTimes(2)
    }
  )

  it('keeps the key available until sign-out hooks have flushed', async () => {
    const entered = deferred()
    const resume = deferred()
    const flush = deferred()
    const h = makeHarness({ ...signedIn, flushWaitMs: 1000 })
    await h.web.start()
    h.web.beforeSignOut(() => flush.promise)
    const opening = h.web.openWebSessionWithTicket('a', signedIn.initialKey, {
      onStored: async () => {
        entered.resolve()
        await resume.promise
      },
    })
    await entered.promise
    const done = h.web.signOut()
    resume.resolve()
    await expect(opening).rejects.toMatchObject({ reason: 'cancelled' })
    const keyDuringFlush = h.getKey()
    flush.resolve()
    await done
    expect(keyDuringFlush).toEqual(signedIn.initialKey)
    expect(h.getKey()).toBeNull()
  })
})
