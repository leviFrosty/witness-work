import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  accountProofContext,
  type AccountProofEnvelope,
  type AccountProofReference,
} from '@shared/pq/accountEnvelope'
import {
  PQ_PROOF_ALGORITHM,
  PQ_PROOF_ML_DSA_CONTEXT,
  PQ_PROOF_PROTOCOL_VERSION,
  encodeBase64Url,
  verifyProof,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'
import { fromB64u, utf8 } from '@/lib/bytes'
import { HttpError } from '@/lib/http/request'
import { deriveAccountProofPublicKey } from '@/lib/serverAccount/accountProofKeys'
import type { WebAccountProofProvider } from '@/lib/serverAccount/accountProofProvider'
import {
  sendSignedAccountOp,
  type SignedRequest,
} from '@/lib/serverAccount/client'
import {
  CommittedAccountLifecycleError,
  classifyCommittedAccountLifecycleError,
  createAccountCommitmentLifecycle,
  type AccountCommitmentLifecycleGate,
  type AuthoritativeCommittedAccountSnapshot,
} from '@/lib/serverAccount/committedAccountLifecycle'
import {
  CommittedAccountSignerError,
  classifyCommittedAccountSignerError,
  createCommittedAccountSigner,
  type CommittedAccountProof,
  type CurrentCommittedAccountState,
} from '@/lib/serverAccount/committedAccountSigner'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import {
  type CachedServerAccount,
  createServerAccount,
  type ServerAccountDeps,
} from '@/lib/serverAccount/serverAccount'
import {
  AccountSessionError,
  type AccountSessionInfo,
} from '@/lib/serverAccount/session'
import type { OpenedSession } from '@/lib/serverAccount/sessionClient'
import {
  createWebAccount,
  type KeyRetiredPending,
  type WebAccountDeps,
  WebSignInError,
} from '@/lib/serverAccount/webAccount'
import type { WebTabMessage } from '@/lib/serverAccount/webTabs'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-modules-core', () => ({
  Platform: { OS: 'ios' },
  requireOptionalNativeModule: () => null,
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/http/online', () => ({
  getOnline: () => true,
  isKnownOffline: () => false,
}))

const realGlobalCrypto = globalThis.crypto

const makeBytes = (length: number, seed: number): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = (seed + i * 29) & 0xff
  }
  return out
}

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function loadRealWebProvider(): Promise<WebAccountProofProvider> {
  const webMod = await import('@/lib/serverAccount/accountProofProvider.web')
  const provider = await webMod.getAccountProofProvider()
  if (!provider || provider.kind !== 'webcrypto') {
    throw new Error('Expected supported WebCrypto ML-DSA-65 provider')
  }
  return provider
}

async function makeFixture(
  seed = 0x31,
  overrides: { keyEpoch?: number; keyGeneration?: number } = {}
) {
  const accountRoot = makeBytes(32, seed)
  const accountId = encodeBase64Url(makeBytes(16, seed + 1))
  const keyEpoch = overrides.keyEpoch ?? 2
  const keyGeneration = overrides.keyGeneration ?? 1
  const reference: AccountProofReference = {
    accountId,
    keyEpoch,
    keyGeneration,
  }
  const provider = await loadRealWebProvider()
  const publicKey = await deriveAccountProofPublicKey(accountRoot, reference, {
    web: {
      deriveKeypair: provider.deriveKeypair,
      signProof: provider.signProof,
    },
  })
  const snapshot: AuthoritativeCommittedAccountSnapshot = {
    accountId,
    keyEpoch,
    keyGeneration,
    publicKey,
  }
  const context = accountProofContext(
    'session/open',
    reference,
    utf8(JSON.stringify({ ticket: `ticket-${seed}`, ts: 1_700_000_000_000 }))
  )
  return {
    accountRoot,
    accountId,
    keyEpoch,
    keyGeneration,
    reference,
    provider,
    publicKey,
    snapshot,
    context,
    getAccountRoot: () => new Uint8Array(accountRoot),
    getProvider: async () => provider,
  }
}

function makeServerAccountHarness(options?: {
  commitmentLifecycle?: AccountCommitmentLifecycleGate
  initialStorage?: CachedServerAccount | null
  initialLastAccountId?: string | null
  ensure?: ServerAccountDeps['sessions']['ensure']
  close?: ServerAccountDeps['sessions']['close']
  changeKey?: ServerAccountDeps['sessions']['changeKey']
  repoint?: NonNullable<ServerAccountDeps['sessions']['repoint']>
  info?: ServerAccountDeps['info']
}) {
  let cached: CachedServerAccount | null = options?.initialStorage ?? null
  let lastAccountId: string | null = options?.initialLastAccountId ?? null
  const order: string[] = []
  const storage = {
    get: vi.fn(() => cached),
    set: vi.fn((next: CachedServerAccount | null) => {
      order.push(next === null ? 'storage:clear' : 'storage:set')
      cached = next
    }),
  }
  const sessions: ServerAccountDeps['sessions'] = {
    ensure: vi.fn(
      options?.ensure ??
        (async (key: Uint8Array): Promise<AccountSessionInfo> => {
          order.push('sessions:ensure')
          const pub = deriveAccountSigningKey(key).publicKey
          return {
            accountId: `acc-${pub.slice(0, 6)}`,
            status: 'active',
            sessionId: 'sess-1',
          }
        })
    ),
    forget: vi.fn(() => {
      order.push('sessions:forget')
    }),
    close: vi.fn(
      options?.close ??
        (async () => {
          order.push('sessions:close')
        })
    ),
    changeKey:
      options?.changeKey ??
      (async <T>(swap: () => Promise<T>): Promise<T> => {
        order.push('sessions:changeKey')
        return swap()
      }),
    repoint: vi.fn(
      options?.repoint ??
        (async () => {
          order.push('sessions:repoint')
          return true
        })
    ),
    noteStatus: vi.fn(() => {
      order.push('sessions:noteStatus')
    }),
  }
  const onKeyChanged = vi.fn(() => {
    order.push('onKeyChanged')
  })
  const account = createServerAccount({
    sessions,
    storage,
    info: options?.info,
    lastAccount: {
      get: () => lastAccountId,
      set: (id) => {
        lastAccountId = id
      },
    },
    now: () => 1_000,
    onKeyChanged,
    ...(options?.commitmentLifecycle !== undefined
      ? { commitmentLifecycle: options.commitmentLifecycle }
      : {}),
  })
  return {
    account,
    sessions,
    storage,
    order,
    onKeyChanged,
    getCached: () => cached,
    setCached: (next: CachedServerAccount | null) => {
      cached = next
    },
  }
}

function makeWebAccountHarness(options?: {
  commitmentLifecycle?: AccountCommitmentLifecycleGate
  initialOwner?: string | null
  initialSession?: { accountId: string } | null
  initialKey?: Uint8Array | null
  initialPending?: KeyRetiredPending | null
  signUpKeyHeld?: WebAccountDeps['signUpKeyHeld']
  open?: WebAccountDeps['open']
  markWipePending?: WebAccountDeps['markWipePending']
  wipe?: WebAccountDeps['wipe']
  adopt?: WebAccountDeps['sessions']['adopt']
  close?: WebAccountDeps['sessions']['close']
  keyRetiredPendingWrite?: WebAccountDeps['keyRetiredPending']['write']
  keyRetiredPendingRead?: WebAccountDeps['keyRetiredPending']['read']
  retire?: WebAccountDeps['accountKey']['retire']
  accountKeyLoad?: WebAccountDeps['accountKey']['load']
  sessionsReady?: WebAccountDeps['sessions']['ready']
  now?: () => number
}) {
  const order: string[] = []
  let owner: string | null =
    options?.initialOwner !== undefined ? options.initialOwner : 'acc-initial'
  let session: { accountId: string } | null =
    options?.initialSession !== undefined
      ? options.initialSession
      : { accountId: 'acc-initial' }
  let storedKey: Uint8Array | null =
    options?.initialKey !== undefined ? options.initialKey : makeBytes(32, 0x71)
  let pending: KeyRetiredPending | null = options?.initialPending ?? null
  let tabListener: ((message: WebTabMessage) => void) | null = null

  const sessions: WebAccountDeps['sessions'] = {
    adopt: vi.fn(
      options?.adopt ??
        (async (_key, opened) => {
          order.push('sessions:adopt')
          session = { accountId: opened.accountId }
          return 'saved' as const
        })
    ),
    close: vi.fn(
      options?.close ??
        (async () => {
          order.push('sessions:close')
          session = null
        })
    ),
    forget: vi.fn(() => {
      order.push('sessions:forget')
      session = null
    }),
    receive: vi.fn((message: WebTabMessage) => {
      order.push(`sessions:receive:${message.type}`)
    }),
    ready: vi.fn(
      options?.sessionsReady ??
        (async () => {
          order.push('sessions:ready')
        })
    ),
    snapshot: vi.fn(() => session),
  }

  const accountKey: WebAccountDeps['accountKey'] = {
    load: vi.fn(options?.accountKeyLoad ?? (async () => storedKey)),
    peek: vi.fn(async () => storedKey),
    save: vi.fn(async (next: Uint8Array) => {
      order.push('accountKey:save')
      storedKey = new Uint8Array(next)
    }),
    seal: vi.fn(async (next: Uint8Array) => {
      order.push('accountKey:seal')
      storedKey = new Uint8Array(next)
    }),
    forget: vi.fn(() => {
      order.push('accountKey:forget')
      storedKey = null
    }),
    retire: vi.fn(
      options?.retire ??
        (async () => {
          order.push('accountKey:retire')
          storedKey = null
          return true
        })
    ),
  }

  const tabs: WebAccountDeps['tabs'] = {
    publish: vi.fn((message: WebTabMessage) => {
      order.push(`tabs:publish:${message.type}`)
    }),
    subscribe: vi.fn((listener: (message: WebTabMessage) => void) => {
      tabListener = listener
      return () => {
        if (tabListener === listener) tabListener = null
      }
    }),
  }

  const reload = vi.fn(() => {
    order.push('reload')
  })

  const closeOpened = vi.fn(async () => {
    order.push('closeOpened')
  })

  const web = createWebAccount({
    sessions,
    accountKey,
    tabs,
    owner: {
      read: vi.fn(async () => owner),
      write: vi.fn(async (next: string | null) => {
        order.push(`owner:write:${next ?? 'null'}`)
        owner = next
      }),
    },
    ...(options?.signUpKeyHeld ? { signUpKeyHeld: options.signUpKeyHeld } : {}),
    hasLocalData: vi.fn(() => false),
    open: vi.fn(
      options?.open ??
        (async () => ({
          accountId: 'acc-next',
          status: 'active' as const,
          sessionId: 'sess-next',
          accessToken: 'at-next',
          accessExpiresAt: 60_000,
          refreshToken: 'rt-next',
          sessionExpiresAt: 360_000,
        }))
    ),
    closeOpened,
    markWipePending: vi.fn(
      options?.markWipePending ??
        (async () => {
          order.push('markWipePending')
        })
    ),
    wipe: vi.fn(
      options?.wipe ??
        (async () => {
          order.push('wipe')
          owner = null
          session = null
          storedKey = null
        })
    ),
    reload,
    keyRetiredPending: {
      read: vi.fn(options?.keyRetiredPendingRead ?? (async () => pending)),
      write: vi.fn(
        options?.keyRetiredPendingWrite ??
          (async (next: KeyRetiredPending | null) => {
            order.push(`keyRetiredPending:write:${next ? 'set' : 'clear'}`)
            pending = next
          })
      ),
    },
    onKeyRetired: vi.fn(async () => {
      order.push('onKeyRetired')
    }),
    onSignedIn: vi.fn(() => {
      order.push('onSignedIn')
    }),
    now: options?.now ?? (() => 1_000),
    closeWaitMs: 50,
    flushWaitMs: 50,
    ...(options?.commitmentLifecycle !== undefined
      ? { commitmentLifecycle: options.commitmentLifecycle }
      : {}),
  })

  return {
    web,
    sessions,
    accountKey,
    tabs,
    reload,
    closeOpened,
    order,
    deliverTab: (message: WebTabMessage) => {
      tabListener?.(message)
    },
    setSession: (next: { accountId: string } | null) => {
      session = next
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createAccountCommitmentLifecycle', () => {
  it('provides synchronous frozen commitment state and pins revision with the real signer factory', async () => {
    const fixture = await makeFixture(0x11)
    const mutableInput = {
      ...fixture.snapshot,
      revision: 'untrusted-caller-revision',
    }
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => mutableInput,
    })

    expect(lifecycle.getCurrentCommitment()).toBeNull()

    const loaded = await lifecycle.load()
    expect(loaded).not.toBeNull()
    expect(Object.isFrozen(loaded)).toBe(true)
    expect(loaded!.accountId).toBe(fixture.accountId)
    expect(loaded!.keyEpoch).toBe(fixture.keyEpoch)
    expect(loaded!.keyGeneration).toBe(fixture.keyGeneration)
    expect(loaded!.publicKey).toBe(fixture.publicKey)
    expect(loaded!.revision).not.toBe('untrusted-caller-revision')

    mutableInput.accountId = 'MUTATED_SHOULD_NOT_AFFECT'
    mutableInput.keyEpoch = 999

    const read1 = lifecycle.getCurrentCommitment()
    const read2 = lifecycle.getCurrentCommitment()
    expect(read1).toEqual(loaded)
    expect(read2).toEqual(loaded)
    expect(read1).not.toBe(read2)
    expect(Object.isFrozen(read1)).toBe(true)
    expect(() => {
      ;(read1 as { accountId: string }).accountId = 'nope'
    }).toThrow(TypeError)

    const signerViaLifecycle = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })
    const proof1 = await signerViaLifecycle.sign(fixture.context)
    const verified1 = await verifyProof(
      proof1,
      fixture.context,
      fixture.publicKey,
      { subtle: realGlobalCrypto.subtle as unknown as PqSubtleCrypto }
    )
    expect(verified1.ok).toBe(true)

    const signerDirect = await createCommittedAccountSigner({
      committed: read1!,
      getAccountRoot: fixture.getAccountRoot,
      getCurrentCommitment: lifecycle.getCurrentCommitment,
      getProvider: fixture.getProvider,
    })
    const proof2 = await signerDirect.sign(fixture.context)
    const verified2 = await verifyProof(
      proof2,
      fixture.context,
      fixture.publicKey,
      { subtle: realGlobalCrypto.subtle as unknown as PqSubtleCrypto }
    )
    expect(verified2.ok).toBe(true)
  })

  it('never trusts caller revision across invalidation and same-identity ABA reloads', async () => {
    const fixture = await makeFixture(0x15)
    const withFixedCallerRevision: CommittedAccountProof = {
      ...fixture.snapshot,
      revision: 'constant-caller-rev',
    }
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => ({ ...withFixedCallerRevision }),
    })

    const first = await lifecycle.load()
    expect(first).not.toBeNull()
    expect(first!.revision).not.toBe('constant-caller-rev')

    const rootSpy = vi.fn(fixture.getAccountRoot)
    const lifecycleSigner = await lifecycle.createSigner({
      getAccountRoot: rootSpy,
      getProvider: fixture.getProvider,
    })
    const directSigner = await createCommittedAccountSigner({
      committed: first!,
      getAccountRoot: rootSpy,
      getCurrentCommitment: lifecycle.getCurrentCommitment,
      getProvider: fixture.getProvider,
    })

    lifecycle.invalidate()
    expect(lifecycle.getCurrentCommitment()).toBeNull()

    const second = await lifecycle.load()
    expect(second).not.toBeNull()
    expect(second!.accountId).toBe(first!.accountId)
    expect(second!.publicKey).toBe(first!.publicKey)
    expect(second!.revision).not.toBe('constant-caller-rev')
    expect(second!.revision).not.toBe(first!.revision)

    rootSpy.mockClear()
    await expect(lifecycleSigner.sign(fixture.context)).rejects.toMatchObject({
      code: 'stale_commitment',
    })
    await expect(directSigner.sign(fixture.context)).rejects.toMatchObject({
      code: 'stale_commitment',
    })
    expect(() => lifecycleSigner.assertCurrentCommitment()).toThrowError(
      CommittedAccountSignerError
    )
    expect(rootSpy).not.toHaveBeenCalled()

    const freshSigner = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })
    const proof = await freshSigner.sign(fixture.context)
    expect(proof.publicKey).toBe(fixture.publicKey)
  })

  it('fences concurrent loads and signer creation across overlapping beginTransition handles', async () => {
    const fixture = await makeFixture(0x19)
    const loader = vi.fn(async () => fixture.snapshot)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: loader,
    })

    const initial = await lifecycle.load()
    const signer = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })
    loader.mockClear()

    const h1 = lifecycle.beginTransition()
    const h2 = lifecycle.beginTransition()
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    expect(() => signer.assertCurrentCommitment()).toThrowError(
      CommittedAccountSignerError
    )
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    await expect(
      lifecycle.createSigner({
        getAccountRoot: fixture.getAccountRoot,
        getProvider: fixture.getProvider,
      })
    ).rejects.toMatchObject({ code: 'transition_in_progress' })
    expect(loader).not.toHaveBeenCalled()

    h1.finish()
    h1.finish()
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })

    h2.finish()
    const reloaded = await lifecycle.load()
    expect(reloaded).not.toBeNull()
    expect(reloaded!.revision).not.toBe(initial!.revision)
    await expect(signer.sign(fixture.context)).rejects.toMatchObject({
      code: 'stale_commitment',
    })
  })

  it('validates authoritative snapshots with existing proof validators and rejects unexpected or malformed inputs', async () => {
    const fixture = await makeFixture(0x22, { keyEpoch: 0, keyGeneration: 1 })
    const consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ]

    expect(() => createAccountCommitmentLifecycle(null as never)).toThrowError(
      CommittedAccountLifecycleError
    )
    expect(() =>
      createAccountCommitmentLifecycle({
        loadCommitment: async () => null,
        extra: true,
      } as never)
    ).toThrowError(CommittedAccountLifecycleError)
    expect(() =>
      createAccountCommitmentLifecycle({
        loadCommitment: 'not-a-fn',
      } as never)
    ).toThrowError(CommittedAccountLifecycleError)

    const throwingOptions = Object.defineProperty({}, 'loadCommitment', {
      enumerable: true,
      get() {
        throw new Error('SECRET_OPTIONS_LEAK')
      },
    })
    try {
      createAccountCommitmentLifecycle(throwingOptions as never)
      expect.unreachable()
    } catch (error) {
      expect(classifyCommittedAccountLifecycleError(error)).toBe(
        'invalid_input'
      )
      expect(String(error)).not.toContain('SECRET_OPTIONS_LEAK')
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined()
    }

    const negZeroLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => ({
        ...fixture.snapshot,
        keyEpoch: -0,
      }),
    })
    const negZeroState = await negZeroLifecycle.load()
    expect(Object.is(negZeroState!.keyEpoch, 0)).toBe(true)

    const invalidSnapshots: unknown[] = [
      'string',
      123,
      [],
      new Date(),
      { ...fixture.snapshot, accountId: 'short' },
      { ...fixture.snapshot, accountId: `${fixture.accountId.slice(0, 21)}=` },
      { ...fixture.snapshot, keyEpoch: -1 },
      { ...fixture.snapshot, keyEpoch: 1.5 },
      { ...fixture.snapshot, keyEpoch: Number.MAX_SAFE_INTEGER + 1 },
      { ...fixture.snapshot, keyGeneration: 0 },
      { ...fixture.snapshot, keyGeneration: -2 },
      { ...fixture.snapshot, keyGeneration: 1.2 },
      { ...fixture.snapshot, publicKey: 'not-a-public-key' },
      { ...fixture.snapshot, accountRoot: makeBytes(32, 0xaa) },
      { ...fixture.snapshot, unexpectedField: 1 },
    ]

    for (const bad of invalidSnapshots) {
      let mode: 'valid' | 'bad' = 'valid'
      const lifecycle = createAccountCommitmentLifecycle({
        loadCommitment: async () =>
          mode === 'valid'
            ? fixture.snapshot
            : (bad as AuthoritativeCommittedAccountSnapshot),
      })
      await lifecycle.load()
      expect(lifecycle.getCurrentCommitment()).not.toBeNull()

      mode = 'bad'
      await expect(lifecycle.load()).rejects.toMatchObject({
        code: 'invalid_commitment',
      })
      expect(lifecycle.getCurrentCommitment()).toBeNull()
    }

    const revisionGetterNotInvoked = vi.fn(() => {
      throw new Error('SECRET_REVISION_GETTER')
    })
    const withRevisionGetter = Object.defineProperty(
      { ...fixture.snapshot },
      'revision',
      {
        enumerable: true,
        get: revisionGetterNotInvoked,
      }
    )
    const ignoreRevLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () =>
        withRevisionGetter as unknown as CommittedAccountProof,
    })
    const ignoredRevState = await ignoreRevLifecycle.load()
    expect(ignoredRevState).not.toBeNull()
    expect(revisionGetterNotInvoked).not.toHaveBeenCalled()

    const throwingSnapshot = Object.defineProperty(
      { ...fixture.snapshot },
      'publicKey',
      {
        enumerable: true,
        get() {
          throw new Error('SECRET_SNAPSHOT_GETTER_LEAK')
        },
      }
    )
    const throwingLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () =>
        throwingSnapshot as unknown as AuthoritativeCommittedAccountSnapshot,
    })
    try {
      await throwingLifecycle.load()
      expect.unreachable()
    } catch (error) {
      expect(classifyCommittedAccountLifecycleError(error)).toBe(
        'invalid_commitment'
      )
      expect(String(error)).not.toContain('SECRET_SNAPSHOT_GETTER_LEAK')
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined()
    }

    const throwingLoaderLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => {
        throw new Error('SECRET_LOADER_FAILURE_LEAK')
      },
    })
    try {
      await throwingLoaderLifecycle.load()
      expect.unreachable()
    } catch (error) {
      expect(classifyCommittedAccountLifecycleError(error)).toBe('load_failed')
      expect(String(error)).not.toContain('SECRET_LOADER_FAILURE_LEAK')
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined()
    }

    const syncThrowingLoaderLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: () => {
        throw new Error('SECRET_SYNC_LOADER_LEAK')
      },
    })
    try {
      await syncThrowingLoaderLifecycle.load()
      expect.unreachable()
    } catch (error) {
      expect(classifyCommittedAccountLifecycleError(error)).toBe('load_failed')
      expect(String(error)).not.toContain('SECRET_SYNC_LOADER_LEAK')
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined()
    }

    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled()
    }
  })

  it('prevents in-flight loads from republishing after invalidation, overlapping loads, ABA, or re-entrancy', async () => {
    const fixtureA = await makeFixture(0x41)
    const fixtureB = await makeFixture(0x42)

    const d1 = deferred<AuthoritativeCommittedAccountSnapshot | null>()
    const lifecycle1 = createAccountCommitmentLifecycle({
      loadCommitment: () => d1.promise,
    })
    const inFlight1 = lifecycle1.load()
    lifecycle1.invalidate()
    d1.resolve(fixtureA.snapshot)
    await expect(inFlight1).rejects.toMatchObject({ code: 'stale_load' })
    expect(lifecycle1.getCurrentCommitment()).toBeNull()

    const loads: ReturnType<
      typeof deferred<AuthoritativeCommittedAccountSnapshot | null>
    >[] = []
    const lifecycle2 = createAccountCommitmentLifecycle({
      loadCommitment: () => {
        const d = deferred<AuthoritativeCommittedAccountSnapshot | null>()
        loads.push(d)
        return d.promise
      },
    })
    const abaOld = lifecycle2.load()
    lifecycle2.invalidate()
    const abaNew = lifecycle2.load()
    loads[1].resolve(fixtureA.snapshot)
    const publishedNew = await abaNew
    expect(publishedNew).not.toBeNull()
    loads[0].resolve(fixtureA.snapshot)
    await expect(abaOld).rejects.toMatchObject({ code: 'stale_load' })
    expect(lifecycle2.getCurrentCommitment()?.revision).toBe(
      publishedNew!.revision
    )

    const overlapLoads: ReturnType<
      typeof deferred<AuthoritativeCommittedAccountSnapshot | null>
    >[] = []
    const lifecycle3 = createAccountCommitmentLifecycle({
      loadCommitment: () => {
        const d = deferred<AuthoritativeCommittedAccountSnapshot | null>()
        overlapLoads.push(d)
        return d.promise
      },
    })
    const firstOverlap = lifecycle3.load()
    const secondOverlap = lifecycle3.load()
    overlapLoads[0].resolve(fixtureA.snapshot)
    await expect(firstOverlap).rejects.toMatchObject({ code: 'stale_load' })
    expect(lifecycle3.getCurrentCommitment()).toBeNull()
    overlapLoads[1].resolve(fixtureB.snapshot)
    const publishedB = await secondOverlap
    expect(publishedB?.accountId).toBe(fixtureB.accountId)

    const reverseLoads: ReturnType<
      typeof deferred<AuthoritativeCommittedAccountSnapshot | null>
    >[] = []
    const lifecycle4 = createAccountCommitmentLifecycle({
      loadCommitment: () => {
        const d = deferred<AuthoritativeCommittedAccountSnapshot | null>()
        reverseLoads.push(d)
        return d.promise
      },
    })
    const slowLoad = lifecycle4.load()
    const fastLoad = lifecycle4.load()
    reverseLoads[1].resolve(fixtureB.snapshot)
    const fastPublished = await fastLoad
    reverseLoads[0].reject(new Error('SECRET_STALE_ERROR'))
    await expect(slowLoad).rejects.toMatchObject({ code: 'stale_load' })
    expect(lifecycle4.getCurrentCommitment()).toEqual(fastPublished)

    const reentrantLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => {
        reentrantLifecycle.invalidate()
        return fixtureA.snapshot
      },
    })
    await expect(reentrantLifecycle.load()).rejects.toMatchObject({
      code: 'stale_load',
    })
    expect(reentrantLifecycle.getCurrentCommitment()).toBeNull()

    const getterReentrantLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => {
        const tricky: Record<string, unknown> = {
          accountId: fixtureA.accountId,
          keyEpoch: fixtureA.keyEpoch,
          keyGeneration: fixtureA.keyGeneration,
        }
        Object.defineProperty(tricky, 'publicKey', {
          enumerable: true,
          get() {
            getterReentrantLifecycle.invalidate()
            return fixtureA.publicKey
          },
        })
        return tricky as AuthoritativeCommittedAccountSnapshot
      },
    })
    await expect(getterReentrantLifecycle.load()).rejects.toMatchObject({
      code: 'stale_load',
    })
    expect(getterReentrantLifecycle.getCurrentCommitment()).toBeNull()
  })

  it('clears state when authoritative load returns null and enforces permanent disposal', async () => {
    const fixture = await makeFixture(0x49)
    let nextResult: AuthoritativeCommittedAccountSnapshot | null =
      fixture.snapshot
    const loader = vi.fn(async () => nextResult)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: loader,
    })

    const initial = await lifecycle.load()
    expect(initial).not.toBeNull()
    const signer = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })

    nextResult = null
    expect(await lifecycle.load()).toBeNull()
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    await expect(signer.sign(fixture.context)).rejects.toMatchObject({
      code: 'stale_commitment',
    })

    nextResult = fixture.snapshot
    await lifecycle.load()
    expect(lifecycle.getCurrentCommitment()).not.toBeNull()

    lifecycle.dispose()
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    loader.mockClear()
    await expect(lifecycle.load()).rejects.toMatchObject({ code: 'disposed' })
    expect(loader).not.toHaveBeenCalled()
    await expect(
      lifecycle.createSigner({
        getAccountRoot: fixture.getAccountRoot,
        getProvider: fixture.getProvider,
      })
    ).rejects.toMatchObject({ code: 'disposed' })
  })

  it('revokes in-flight signer creation on invalidation including same-identity ABA', async () => {
    const fixture = await makeFixture(0x52)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })

    await expect(
      lifecycle.createSigner({
        getAccountRoot: fixture.getAccountRoot,
        getProvider: fixture.getProvider,
      })
    ).rejects.toMatchObject({ code: 'commitment_unavailable' })

    await lifecycle.load()

    const providerGate = deferred<WebAccountProofProvider>()
    const signerPromise1 = lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: () => providerGate.promise,
    })
    lifecycle.invalidate()
    providerGate.resolve(fixture.provider)
    await expect(signerPromise1).rejects.toMatchObject({
      code: 'stale_commitment',
    })

    await lifecycle.load()
    const rootGate = deferred<Uint8Array>()
    const signerPromise2 = lifecycle.createSigner({
      getAccountRoot: () => rootGate.promise,
      getProvider: fixture.getProvider,
    })
    await Promise.resolve()
    await Promise.resolve()
    lifecycle.invalidate()
    await lifecycle.load()
    rootGate.resolve(new Uint8Array(fixture.accountRoot))
    await expect(signerPromise2).rejects.toMatchObject({
      code: 'stale_commitment',
    })
  })

  it('keeps old readers revoked even across instance recreation and module reload', async () => {
    const fixture = await makeFixture(0x61)

    const lifecycle1 = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const state1 = await lifecycle1.load()
    const oldReader = lifecycle1.getCurrentCommitment
    const signer1 = await createCommittedAccountSigner({
      committed: state1!,
      getAccountRoot: fixture.getAccountRoot,
      getCurrentCommitment: oldReader,
      getProvider: fixture.getProvider,
    })

    lifecycle1.invalidate()
    const lifecycle2 = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const state2 = await lifecycle2.load()

    expect(oldReader()).toBeNull()
    expect(state2!.revision).not.toBe(state1!.revision)
    await expect(signer1.sign(fixture.context)).rejects.toMatchObject({
      code: 'stale_commitment',
    })

    let active = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const dynamicState1 = await active.load()
    const delegatingReader = () => active.getCurrentCommitment()
    const dynamicSigner = await createCommittedAccountSigner({
      committed: dynamicState1!,
      getAccountRoot: fixture.getAccountRoot,
      getCurrentCommitment: delegatingReader,
      getProvider: fixture.getProvider,
    })

    active = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const dynamicState2 = await active.load()
    expect(dynamicState2!.revision).not.toBe(dynamicState1!.revision)
    await expect(dynamicSigner.sign(fixture.context)).rejects.toMatchObject({
      code: 'stale_commitment',
    })

    vi.resetModules()
    const reloadedMod = await import(
      '@/lib/serverAccount/committedAccountLifecycle'
    )
    const lifecycle3 = reloadedMod.createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const state3 = await lifecycle3.load()
    expect(state3!.revision).not.toBe(state1!.revision)
    expect(state3!.revision).not.toBe(state2!.revision)
    expect(state3!.revision).not.toBe(dynamicState2!.revision)
    expect(oldReader()).toBeNull()
  })

  it('never retains account root or leaks thrown values from signer options or root readers', async () => {
    const fixture = await makeFixture(0x67)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    await lifecycle.load()

    await expect(lifecycle.createSigner(null as never)).rejects.toMatchObject({
      code: 'invalid_input',
    })
    await expect(
      lifecycle.createSigner({
        getAccountRoot: fixture.getAccountRoot,
        extra: 1,
      } as never)
    ).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(
      lifecycle.createSigner({
        getAccountRoot: 'bad',
      } as never)
    ).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(
      lifecycle.createSigner({
        getAccountRoot: fixture.getAccountRoot,
        getProvider: 'bad',
      } as never)
    ).rejects.toMatchObject({ code: 'invalid_input' })

    const throwingSignerOptions = Object.defineProperty({}, 'getAccountRoot', {
      enumerable: true,
      get() {
        throw new Error('SECRET_SIGNER_OPT_LEAK')
      },
    })
    try {
      await lifecycle.createSigner(throwingSignerOptions as never)
      expect.unreachable()
    } catch (error) {
      expect(classifyCommittedAccountLifecycleError(error)).toBe(
        'invalid_input'
      )
      expect(String(error)).not.toContain('SECRET_SIGNER_OPT_LEAK')
    }

    try {
      await lifecycle.createSigner({
        getAccountRoot: async () => {
          throw new Error('SECRET_ACCOUNT_ROOT_READ_LEAK')
        },
        getProvider: fixture.getProvider,
      })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(CommittedAccountSignerError)
      expect(classifyCommittedAccountSignerError(error)).toBe(
        'root_unavailable'
      )
      expect(String(error)).not.toContain('SECRET_ACCOUNT_ROOT_READ_LEAK')
    }

    let currentRoot: Uint8Array | null = new Uint8Array(fixture.accountRoot)
    const signer = await lifecycle.createSigner({
      getAccountRoot: () => currentRoot,
      getProvider: fixture.getProvider,
    })
    currentRoot = null
    await expect(signer.sign(fixture.context)).rejects.toMatchObject({
      code: 'root_unavailable',
    })
  })
})

describe('serverAccount commitment lifecycle transition fencing and fail-closed binding', () => {
  it('blocks concurrent loads across changeKey, rekeyed, close, and connect switches including on failure', async () => {
    const fixture = await makeFixture(0x71)
    const key1 = makeBytes(32, 0x81)
    const key2 = makeBytes(32, 0x82)

    const closeGate = deferred<void>()
    const changeKeyGate = deferred<void>()
    const repointGate = deferred<boolean>()
    const ensureGate = deferred<AccountSessionInfo>()
    let failEnsure = false
    let failChangeKey = false
    let failRepoint = false

    const loader = vi.fn(async () => fixture.snapshot)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: loader,
    })

    const events: string[] = []
    const instrumentedGate: AccountCommitmentLifecycleGate = {
      invalidate: () => {
        events.push('gate:invalidate')
        lifecycle.invalidate()
      },
      beginTransition: () => {
        events.push('gate:begin')
        const handle = lifecycle.beginTransition()
        return {
          finish: () => {
            events.push('gate:finish')
            handle.finish()
          },
        }
      },
      dispose: () => {
        events.push('gate:dispose')
        lifecycle.dispose()
      },
    }

    const harness = makeServerAccountHarness({
      commitmentLifecycle: instrumentedGate,
      close: async () => {
        events.push('sessions:close:start')
        await closeGate.promise
      },
      changeKey: async (swap) => {
        events.push('sessions:changeKey:start')
        await changeKeyGate.promise
        if (failChangeKey) throw new Error('changeKey boom')
        return swap()
      },
      repoint: async () => {
        events.push('sessions:repoint:start')
        await repointGate.promise
        if (failRepoint) throw new Error('repoint boom')
        return true
      },
      ensure: async (key) => {
        events.push('sessions:ensure:start')
        if (failEnsure) {
          await ensureGate.promise
          throw new AccountSessionError('keyRetired')
        }
        return {
          accountId: fixture.accountId,
          status: 'active',
          sessionId: `sess-${deriveAccountSigningKey(key).publicKey.slice(0, 6)}`,
        }
      },
    })

    await harness.account.connect(key1)
    await lifecycle.load()
    const signerBeforeRoutine = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })

    events.length = 0
    await harness.account.connect(key1)
    harness.account.noteStatus(
      deriveAccountSigningKey(key1).publicKey,
      'suspended'
    )
    expect(events).toEqual(['sessions:ensure:start'])
    expect(lifecycle.getCurrentCommitment()).not.toBeNull()
    expect((await signerBeforeRoutine.sign(fixture.context)).publicKey).toBe(
      fixture.publicKey
    )

    events.length = 0
    const closing = harness.account.close()
    expect(events).toEqual(['gate:begin', 'sessions:close:start'])
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    await expect(
      signerBeforeRoutine.sign(fixture.context)
    ).rejects.toMatchObject({
      code: 'stale_commitment',
    })
    closeGate.reject(new Error('close network failure'))
    await expect(closing).resolves.toBeUndefined()
    expect(events.at(-1)).toBe('gate:finish')

    await harness.account.connect(key1)
    await lifecycle.load()
    const signerBeforeChangeKey = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })
    events.length = 0
    failChangeKey = true
    const changing = harness.account.changeKey(async () => 'never')
    expect(events).toEqual(['gate:begin', 'sessions:changeKey:start'])
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    await expect(
      signerBeforeChangeKey.sign(fixture.context)
    ).rejects.toMatchObject({ code: 'stale_commitment' })
    changeKeyGate.resolve()
    await expect(changing).rejects.toThrow('changeKey boom')
    expect(events.at(-1)).toBe('gate:finish')

    await harness.account.connect(key1)
    await lifecycle.load()
    events.length = 0
    failRepoint = true
    const rekeying = harness.account.rekeyed(key1, key2, {
      accountId: fixture.accountId,
    })
    expect(events).toEqual(['gate:begin', 'sessions:repoint:start'])
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    repointGate.resolve(true)
    await expect(rekeying).rejects.toThrow('repoint boom')
    expect(events.at(-1)).toBe('gate:finish')

    await lifecycle.load()
    events.length = 0
    await expect(
      harness.account.rekeyed(new Uint8Array(4), key2, {
        accountId: fixture.accountId,
      })
    ).rejects.toThrow()
    expect(events).toEqual(['gate:begin', 'gate:finish'])
    expect(lifecycle.getCurrentCommitment()).toBeNull()

    await harness.account.connect(key1)
    await lifecycle.load()
    events.length = 0
    failEnsure = true
    const switching = harness.account.connect(key2)
    expect(events).toEqual(['gate:begin', 'sessions:ensure:start'])
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    ensureGate.resolve({
      accountId: fixture.accountId,
      status: 'active',
      sessionId: 'unused',
    })
    await expect(switching).rejects.toBeInstanceOf(AccountSessionError)
    expect(events).toContain('gate:finish')
    expect(events).toContain('gate:invalidate')

    failEnsure = false
    await harness.account.connect(key1)
    await lifecycle.load()
    events.length = 0
    harness.storage.set.mockImplementationOnce(() => {
      events.push('storage:throw')
      throw new Error('storage failure')
    })
    expect(() => harness.account.forget()).toThrow('storage failure')
    expect(events).toEqual(['gate:invalidate', 'storage:throw'])
    expect(lifecycle.getCurrentCommitment()).toBeNull()
  })

  it('covers connect with absent/unknown storage or lastAccount, check pubkey drift, and signedOut errors', async () => {
    const fixture = await makeFixture(0x75)
    const key1 = makeBytes(32, 0x85)
    const key2 = makeBytes(32, 0x86)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })

    const absentGate = deferred<AccountSessionInfo>()
    const absentHarness = makeServerAccountHarness({
      commitmentLifecycle: lifecycle,
      initialStorage: null,
      ensure: () => absentGate.promise,
    })
    await lifecycle.load()
    expect(lifecycle.getCurrentCommitment()).not.toBeNull()
    const absentConnecting = absentHarness.account.connect(key1)
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    absentGate.resolve({
      accountId: fixture.accountId,
      status: 'active',
      sessionId: 's-absent',
    })
    await absentConnecting
    await lifecycle.load()
    expect(lifecycle.getCurrentCommitment()).not.toBeNull()

    const unknownAccountIdGate = deferred<AccountSessionInfo>()
    const unknownHarness = makeServerAccountHarness({
      commitmentLifecycle: lifecycle,
      initialStorage: {
        accountPub: deriveAccountSigningKey(key1).publicKey,
        accountId: null,
        unavailableUntil: 0,
      },
      initialLastAccountId: 'acc-previous',
      ensure: () => unknownAccountIdGate.promise,
    })
    const unknownConnecting = unknownHarness.account.connect(key1, {
      retry: true,
      accountId: 'acc-other',
    })
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    await expect(lifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    unknownAccountIdGate.resolve({
      accountId: 'acc-other',
      status: 'active',
      sessionId: 's-unknown',
    })
    await unknownConnecting

    let infoAccountPub = deriveAccountSigningKey(key1).publicKey
    let infoFailure: Error | null = null
    let ensureFailure: Error | null = null
    const driftHarness = makeServerAccountHarness({
      commitmentLifecycle: lifecycle,
      ensure: async () => {
        if (ensureFailure) throw ensureFailure
        return {
          accountId: fixture.accountId,
          status: 'active',
          sessionId: 's-drift',
        }
      },
      info: async () => {
        if (infoFailure) throw infoFailure
        return {
          accountId: fixture.accountId,
          accountPub: infoAccountPub,
          keyEpoch: 1,
          status: 'active',
          createdAt: 100,
          inboxIds: [],
          statusChanges: [],
        }
      },
    })

    await driftHarness.account.connect(key1)
    await lifecycle.load()
    expect(await driftHarness.account.check(key1)).toEqual({
      state: 'active',
      accountId: fixture.accountId,
    })
    expect(lifecycle.getCurrentCommitment()).not.toBeNull()

    infoAccountPub = deriveAccountSigningKey(key2).publicKey
    expect(await driftHarness.account.check(key1)).toEqual({
      state: 'active',
      accountId: fixture.accountId,
    })
    expect(lifecycle.getCurrentCommitment()).toBeNull()

    infoAccountPub = deriveAccountSigningKey(key1).publicKey
    await lifecycle.load()
    infoFailure = new AccountSessionError('signedOut')
    await driftHarness.account.check(key1)
    expect(lifecycle.getCurrentCommitment()).toBeNull()

    infoFailure = null
    await lifecycle.load()
    ensureFailure = new AccountSessionError('signedOut')
    await expect(driftHarness.account.connect(key1)).rejects.toMatchObject({
      failure: 'signedOut',
    })
    expect(lifecycle.getCurrentCommitment()).toBeNull()
  })

  it('fails closed on forward identity changes when gate throws or returns a promise, while teardown still cleans up', async () => {
    const key1 = makeBytes(32, 0x87)
    const key2 = makeBytes(32, 0x88)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      const brokenGates: AccountCommitmentLifecycleGate[] = [
        {
          invalidate: () => {
            throw new Error('SECRET_THROW_INVALIDATE')
          },
          beginTransition: () => {
            throw new Error('SECRET_THROW_BEGIN')
          },
          dispose: () => {
            throw new Error('SECRET_THROW_DISPOSE')
          },
        },
        {
          invalidate: (() =>
            Promise.reject(new Error('SECRET_ASYNC_INVALIDATE'))) as never,
          beginTransition: (() =>
            Promise.reject(new Error('SECRET_ASYNC_BEGIN'))) as never,
          dispose: (() =>
            Promise.reject(new Error('SECRET_ASYNC_DISPOSE'))) as never,
        },
      ]

      for (const brokenGate of brokenGates) {
        const swapSpy = vi.fn(async () => 'should-not-run')
        const repointSpy = vi.fn(async () => true)
        const ensureSpy = vi.fn(async () => ({
          accountId: 'acc-1',
          status: 'active' as const,
          sessionId: 's-1',
        }))
        const harness = makeServerAccountHarness({
          commitmentLifecycle: brokenGate,
          initialStorage: {
            accountPub: deriveAccountSigningKey(key1).publicKey,
            accountId: 'acc-1',
            status: 'active',
          },
          ensure: ensureSpy,
          repoint: repointSpy,
          info: async () => ({
            accountId: 'acc-1',
            accountPub: deriveAccountSigningKey(key2).publicKey,
            keyEpoch: 1,
            status: 'active',
            createdAt: 100,
            inboxIds: [],
            statusChanges: [],
          }),
        })

        for (const action of [
          () => harness.account.changeKey(swapSpy),
          () => harness.account.rekeyed(key1, key2, { accountId: 'acc-1' }),
          () => harness.account.connect(key2),
          () => harness.account.check(key1),
        ]) {
          try {
            await action()
            expect.unreachable()
          } catch (error) {
            expect(classifyCommittedAccountLifecycleError(error)).toBe(
              'invalidation_failed'
            )
            expect(String(error)).not.toContain('SECRET_')
            expect((error as Error & { cause?: unknown }).cause).toBeUndefined()
          }
        }
        expect(swapSpy).not.toHaveBeenCalled()
        expect(repointSpy).not.toHaveBeenCalled()

        expect(() => harness.account.forget()).not.toThrow()
        expect(harness.getCached()).toBeNull()
        expect(harness.sessions.forget).toHaveBeenCalledTimes(1)

        harness.setCached({
          accountPub: deriveAccountSigningKey(key1).publicKey,
          accountId: 'acc-1',
          status: 'active',
        })
        await expect(harness.account.close()).resolves.toBeUndefined()
        expect(harness.sessions.close).toHaveBeenCalledTimes(1)
        expect(harness.getCached()).toBeNull()
      }

      const badFinishGate: AccountCommitmentLifecycleGate = {
        invalidate: () => undefined,
        beginTransition: () => ({
          finish: (() =>
            Promise.reject(new Error('SECRET_ASYNC_FINISH'))) as never,
        }),
        dispose: () => undefined,
      }
      const finishHarness = makeServerAccountHarness({
        commitmentLifecycle: badFinishGate,
      })
      try {
        await finishHarness.account.changeKey(async () => 'done')
        expect.unreachable()
      } catch (error) {
        expect(classifyCommittedAccountLifecycleError(error)).toBe(
          'invalidation_failed'
        )
        expect(String(error)).not.toContain('SECRET_ASYNC_FINISH')
      }

      const legacy = makeServerAccountHarness()
      const connected = await legacy.account.connect(key1)
      expect(connected.accountId).toContain('acc-')
      await legacy.account.changeKey(async () => 'ok')
      expect(legacy.onKeyChanged).toHaveBeenCalledTimes(1)
      await legacy.account.close()
      legacy.account.forget()

      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

describe('webAccount commitment lifecycle fencing, lastOpen hygiene, and tab guards', () => {
  it('blocks concurrent loads across start, signOut, wipeAfterDeletion, decide, ended, keep, and permanently disposes on wipe/eviction', async () => {
    const fixture = await makeFixture(0x91)

    const startGate = deferred<Uint8Array | null>()
    const startLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    await startLifecycle.load()
    const startHarness = makeWebAccountHarness({
      commitmentLifecycle: startLifecycle,
      accountKeyLoad: () => startGate.promise,
    })
    const starting = startHarness.web.start()
    expect(startLifecycle.getCurrentCommitment()).toBeNull()
    await expect(startLifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    startGate.resolve(makeBytes(32, 0x71))
    expect(await starting).toEqual({
      status: 'signedIn',
      accountId: 'acc-initial',
    })
    expect(await startLifecycle.load()).not.toBeNull()

    const signOutGate = deferred<void>()
    const signOutLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const signOutHarness = makeWebAccountHarness({
      commitmentLifecycle: signOutLifecycle,
      markWipePending: () => signOutGate.promise,
    })
    await signOutHarness.web.start()
    await signOutLifecycle.load()
    const signer = await signOutLifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })
    const signingOut = signOutHarness.web.signOut()
    expect(signOutLifecycle.getCurrentCommitment()).toBeNull()
    await expect(signOutLifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    await expect(signer.sign(fixture.context)).rejects.toMatchObject({
      code: 'stale_commitment',
    })
    signOutGate.resolve()
    await signingOut
    await expect(signOutLifecycle.load()).rejects.toMatchObject({
      code: 'disposed',
    })

    const adoptGate = deferred<'saved' | 'failed'>()
    const keepLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const keepHarness = makeWebAccountHarness({
      commitmentLifecycle: keepLifecycle,
      adopt: () => adoptGate.promise,
    })
    await keepHarness.web.start()
    await keepLifecycle.load()
    const adopting = keepHarness.web.adoptSignupSession(makeBytes(32, 0xa3), {
      accountId: 'acc-initial',
      status: 'active',
      sessionId: 'sess-replaced',
      accessToken: 'at-r',
      accessExpiresAt: 60_000,
      refreshToken: 'rt-r',
      sessionExpiresAt: 360_000,
    })
    await vi.waitFor(() => {
      expect(keepHarness.sessions.adopt).toHaveBeenCalled()
    })
    expect(keepLifecycle.getCurrentCommitment()).toBeNull()
    await expect(keepLifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    adoptGate.resolve('failed')
    await expect(adopting).rejects.toMatchObject({ reason: 'storage' })
    expect(await keepLifecycle.load()).not.toBeNull()

    const decideGate = deferred<void>()
    const decideLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const decideHarness = makeWebAccountHarness({
      commitmentLifecycle: decideLifecycle,
      keyRetiredPendingWrite: () => decideGate.promise,
    })
    await decideHarness.web.start()
    await decideLifecycle.load()
    const deciding = decideHarness.web.decide('key_changed', {
      accountPub: 'pub-a',
      changedAt: 500,
    })
    await expect(decideLifecycle.load()).rejects.toMatchObject({
      code: 'transition_in_progress',
    })
    decideGate.reject(new Error('write failed'))
    await expect(deciding).rejects.toThrow('write failed')
    expect(await decideLifecycle.load()).not.toBeNull()

    for (const message of [
      { type: 'wiped' as const },
      { type: 'keyRetired' as const },
      { type: 'rekeyed' as const },
    ]) {
      const evictLifecycle = createAccountCommitmentLifecycle({
        loadCommitment: async () => fixture.snapshot,
      })
      const evictHarness = makeWebAccountHarness({
        commitmentLifecycle: evictLifecycle,
      })
      await evictHarness.web.start()
      await evictLifecycle.load()
      evictHarness.deliverTab(message)
      expect(evictLifecycle.getCurrentCommitment()).toBeNull()
      expect(evictHarness.reload).toHaveBeenCalledTimes(1)
      await expect(evictLifecycle.load()).rejects.toMatchObject({
        code: 'disposed',
      })
    }
  })

  it('invalidates on signedIn even with live snapshot and ended even when sessions.receive is a no-op while preserving reload guards', async () => {
    const fixture = await makeFixture(0x93)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const harness = makeWebAccountHarness({
      commitmentLifecycle: lifecycle,
    })
    await harness.web.start()
    expect(harness.web.state()).toEqual({
      status: 'signedIn',
      accountId: 'acc-initial',
    })

    await lifecycle.load()
    harness.deliverTab({
      type: 'tokens',
      sessionId: 's-1',
      refreshHash: 'h',
      accessToken: 'at',
      accessExpiresAt: 99_999,
    })
    expect(lifecycle.getCurrentCommitment()).not.toBeNull()
    expect(harness.reload).not.toHaveBeenCalled()

    harness.deliverTab({ type: 'signedIn', sessionId: 's-other-tab' })
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    expect(harness.reload).not.toHaveBeenCalled()

    await lifecycle.load()
    harness.deliverTab({
      type: 'ended',
      sessionId: 's-unmatched',
      reason: 'revoked',
    })
    expect(harness.sessions.receive).toHaveBeenCalledWith({
      type: 'ended',
      sessionId: 's-unmatched',
      reason: 'revoked',
    })
    expect(lifecycle.getCurrentCommitment()).toBeNull()
    expect(harness.reload).not.toHaveBeenCalled()

    await lifecycle.load()
    harness.setSession(null)
    harness.deliverTab({ type: 'signedIn', sessionId: 's-new' })
    expect(harness.reload).toHaveBeenCalledTimes(1)
    await expect(lifecycle.load()).rejects.toMatchObject({ code: 'disposed' })
  })

  it('zeroes and clears lastOpen across transitions and guards late onSigned by generation while preserving same-account retry', async () => {
    const fixture = await makeFixture(0x95)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const key1 = makeBytes(32, 0xa1)

    const seenSigned: (SignedRequest | undefined)[] = []
    let capturedOnSigned: ((signed: SignedRequest) => void) | null = null
    let openMode: 'failWithOnSigned' | 'holdAndLateOnSigned' | 'succeed' =
      'failWithOnSigned'
    const lateOpenGate = deferred<never>()

    const harness = makeWebAccountHarness({
      commitmentLifecycle: lifecycle,
      open: async (_ticket, _key, { signed, onSigned }) => {
        seenSigned.push(signed)
        if (openMode === 'failWithOnSigned') {
          onSigned({ payload: 'p1', signature: 's1' })
          throw new HttpError('offline')
        }
        if (openMode === 'holdAndLateOnSigned') {
          capturedOnSigned = onSigned
          return lateOpenGate.promise
        }
        return {
          accountId: 'acc-initial',
          status: 'active',
          sessionId: 'sess-retried',
          accessToken: 'at-r',
          accessExpiresAt: 60_000,
          refreshToken: 'rt-r',
          sessionExpiresAt: 360_000,
        }
      },
    })

    await harness.web.start()

    await expect(
      harness.web.openWebSessionWithTicket('ticket-1', key1)
    ).rejects.toBeInstanceOf(HttpError)
    openMode = 'succeed'
    await harness.web.openWebSessionWithTicket('ticket-1', key1)
    expect(seenSigned).toEqual([undefined, { payload: 'p1', signature: 's1' }])

    seenSigned.length = 0
    openMode = 'failWithOnSigned'
    await expect(
      harness.web.openWebSessionWithTicket('ticket-2', key1)
    ).rejects.toBeInstanceOf(HttpError)
    const zeroedCopies: Uint8Array[] = []
    const origFill = Uint8Array.prototype.fill
    const fillSpy = vi
      .spyOn(Uint8Array.prototype, 'fill')
      .mockImplementation(function (
        this: Uint8Array,
        value: number,
        start?: number,
        end?: number
      ) {
        if (value === 0 && this.byteLength === 32) zeroedCopies.push(this)
        return origFill.call(this, value, start, end)
      })
    harness.web.rekeyed()
    fillSpy.mockRestore()
    expect(zeroedCopies.length).toBeGreaterThanOrEqual(1)
    expect(zeroedCopies.every((buf) => buf.every((b) => b === 0))).toBe(true)
    openMode = 'succeed'
    await harness.web.openWebSessionWithTicket('ticket-2', key1)
    expect(seenSigned).toEqual([undefined, undefined])

    seenSigned.length = 0
    openMode = 'holdAndLateOnSigned'
    const inFlightOpen = harness.web.openWebSessionWithTicket('ticket-3', key1)
    await vi.waitFor(() => {
      expect(capturedOnSigned).not.toBeNull()
    })
    harness.web.rekeyed()
    capturedOnSigned!({ payload: 'stale-late', signature: 'stale-sig' })
    lateOpenGate.reject(new HttpError('offline'))
    await expect(inFlightOpen).rejects.toBeInstanceOf(HttpError)

    openMode = 'succeed'
    await harness.web.openWebSessionWithTicket('ticket-3', key1)
    expect(seenSigned).toEqual([undefined, undefined])
  })

  it.each(['signOut', 'rekeyed', 'tabWiped', 'duringPreflight'] as const)(
    'discards a late successful ticket after %s without restoring the old identity',
    async (action) => {
      const response = deferred<OpenedSession>()
      const entered = deferred<void>()
      const resume = deferred<null>()
      const lifecycle = createAccountCommitmentLifecycle({
        loadCommitment: async () => null,
      })
      const harness = makeWebAccountHarness({
        ...(action === 'signOut' ? {} : { commitmentLifecycle: lifecycle }),
        open: () => response.promise,
        signUpKeyHeld: async () => {
          entered.resolve()
          return resume.promise
        },
      })
      await harness.web.start()
      const pending = harness.web.openWebSessionWithTicket(
        'old-ticket',
        makeBytes(32, 0x83)
      )
      const opened: OpenedSession = {
        accountId: 'acc-initial',
        status: 'active',
        sessionId: 'stale-session',
        accessToken: 'stale-token',
        accessExpiresAt: 60_000,
        refreshToken: 'stale-refresh',
        sessionExpiresAt: 360_000,
      }
      if (action === 'duringPreflight') {
        response.resolve(opened)
        await entered.promise
      }
      if (action === 'signOut') await harness.web.signOut()
      else if (action === 'tabWiped') harness.deliverTab({ type: 'wiped' })
      else harness.web.rekeyed()
      resume.resolve(null)
      response.resolve(opened)
      await expect(pending).rejects.toMatchObject({ reason: 'cancelled' })
      expect(harness.closeOpened).toHaveBeenCalledWith('stale-token')
      expect(harness.accountKey.save).not.toHaveBeenCalled()
      expect(harness.accountKey.seal).not.toHaveBeenCalled()
      expect(harness.sessions.adopt).not.toHaveBeenCalled()
      expect(harness.order).not.toContain('onSignedIn')
      expect(harness.order).not.toContain('owner:write:acc-initial')
    }
  )

  it('fails closed on forward web transitions when gate is broken while teardown still cleans up and legacy defaults hold', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)

    try {
      const brokenGate: AccountCommitmentLifecycleGate = {
        invalidate: (() =>
          Promise.reject(new Error('SECRET_WEB_ASYNC_INVALIDATE'))) as never,
        beginTransition: () => {
          throw new Error('SECRET_WEB_THROW_BEGIN')
        },
        dispose: (() =>
          Promise.reject(new Error('SECRET_WEB_ASYNC_DISPOSE'))) as never,
      }

      const harness = makeWebAccountHarness({
        commitmentLifecycle: brokenGate,
      })
      await harness.web.start()

      try {
        await harness.web.adoptSignupSession(makeBytes(32, 0xb1), {
          accountId: 'acc-initial',
          status: 'active',
          sessionId: 'sess-blocked',
          accessToken: 'at-blocked',
          accessExpiresAt: 60_000,
          refreshToken: 'rt-blocked',
          sessionExpiresAt: 360_000,
        })
        expect.unreachable()
      } catch (error) {
        expect(classifyCommittedAccountLifecycleError(error)).toBe(
          'invalidation_failed'
        )
        expect(String(error)).not.toContain('SECRET_')
        expect((error as Error & { cause?: unknown }).cause).toBeUndefined()
      }
      expect(harness.sessions.adopt).not.toHaveBeenCalled()
      expect(harness.closeOpened).toHaveBeenCalledWith('at-blocked')

      try {
        harness.web.rekeyed()
        expect.unreachable()
      } catch (error) {
        expect(classifyCommittedAccountLifecycleError(error)).toBe(
          'invalidation_failed'
        )
        expect(String(error)).not.toContain('SECRET_')
      }
      expect(harness.tabs.publish).toHaveBeenCalledWith({ type: 'rekeyed' })

      await expect(harness.web.signOut()).resolves.toBeUndefined()
      expect(harness.reload).toHaveBeenCalled()
      expect(harness.accountKey.forget).toHaveBeenCalled()

      const legacy = makeWebAccountHarness()
      expect(await legacy.web.start()).toEqual({
        status: 'signedIn',
        accountId: 'acc-initial',
      })
      await expect(
        legacy.web.openWebSessionWithTicket('t1', makeBytes(32, 0xb2), {
          expectAccountId: 'wrong-account',
        })
      ).rejects.toBeInstanceOf(WebSignInError)
      legacy.web.rekeyed()
      await legacy.web.signOut()
      expect(legacy.reload).toHaveBeenCalled()

      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

describe('combined #1664 client sign, retry, and lifecycle reload integration', () => {
  it('signs real PQ envelopes, retries on stale clock, and aborts retry or pre-fetch on lifecycle invalidation and ABA reload', async () => {
    const fixture = await makeFixture(0xa7)
    const signingKey = deriveAccountSigningKey(fixture.accountRoot)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })

    const serverHarness = makeServerAccountHarness({
      commitmentLifecycle: lifecycle,
    })
    await serverHarness.account.connect(fixture.accountRoot)
    await lifecycle.load()

    const signer1 = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })

    const seenEnvelopes: AccountProofEnvelope[] = []
    const staleRetryFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const envelope = JSON.parse(String(init?.body)) as AccountProofEnvelope
      seenEnvelopes.push(envelope)
      const verified = await verifyProof(
        {
          protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
          publicKey: fixture.publicKey,
          signature: envelope.proof,
        },
        accountProofContext(
          'session/open',
          fixture.reference,
          fromB64u(envelope.payload)
        ),
        fixture.publicKey,
        { subtle: realGlobalCrypto.subtle as unknown as PqSubtleCrypto }
      )
      expect(verified.ok).toBe(true)
      if (seenEnvelopes.length === 1) {
        return Response.json(
          { ok: false, error: 'stale', code: 'stale', serverTime: 9_000 },
          { status: 401 }
        )
      }
      return Response.json({ ok: true })
    })

    await sendSignedAccountOp(
      'session/open',
      { ticket: 'ticket-stale-ok' },
      {
        committedProof: signer1,
        baseUrl: 'https://api.test',
        key: signingKey,
        now: () => 1_000,
        randomBytes: (length) => makeBytes(length, 0x33),
        fetchImpl: staleRetryFetch as unknown as typeof fetch,
      }
    )
    expect(staleRetryFetch).toHaveBeenCalledTimes(2)

    const abortedRetryFetch = vi.fn(async () => {
      void serverHarness.account.changeKey(async () => undefined)
      return Response.json(
        { ok: false, error: 'stale', code: 'stale', serverTime: 9_500 },
        { status: 401 }
      )
    })

    await expect(
      sendSignedAccountOp(
        'session/open',
        { ticket: 'ticket-stale-aborted' },
        {
          committedProof: signer1,
          baseUrl: 'https://api.test',
          key: signingKey,
          now: () => 1_000,
          randomBytes: (length) => makeBytes(length, 0x34),
          fetchImpl: abortedRetryFetch as unknown as typeof fetch,
        }
      )
    ).rejects.toMatchObject({ code: 'stale_commitment' })
    expect(abortedRetryFetch).toHaveBeenCalledTimes(1)

    await serverHarness.account.connect(fixture.accountRoot)
    await lifecycle.load()
    const signer2 = await lifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })

    const blockedPreFetch = vi.fn(async () => Response.json({ ok: true }))
    await expect(
      sendSignedAccountOp(
        'session/open',
        { ticket: 'ticket-before-fetch' },
        {
          committedProof: signer2,
          baseUrl: 'https://api.test',
          key: signingKey,
          now: () => 1_000,
          randomBytes: (length) => makeBytes(length, 0x35),
          fetchImpl: blockedPreFetch as unknown as typeof fetch,
        },
        {
          onSigned: () => {
            lifecycle.invalidate()
          },
        }
      )
    ).rejects.toMatchObject({ code: 'stale_commitment' })
    expect(blockedPreFetch).not.toHaveBeenCalled()

    const webLifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    let activeSigner = await (async () => {
      await webLifecycle.load()
      return webLifecycle.createSigner({
        getAccountRoot: fixture.getAccountRoot,
        getProvider: fixture.getProvider,
      })
    })()

    let attempt = 0
    const webBodies: string[] = []
    let capturedEnvelope: SignedRequest | null = null
    const webHarness = makeWebAccountHarness({
      commitmentLifecycle: webLifecycle,
      open: async (ticket, accountKey, { signed, onSigned }) => {
        attempt += 1
        const key = deriveAccountSigningKey(accountKey)
        const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
          webBodies.push(String(init?.body))
          if (attempt === 1) throw new HttpError('offline')
          return Response.json({
            ok: true,
            accountId: 'acc-initial',
            status: 'active',
            sessionId: `sess-${attempt}`,
            accessToken: `at-${attempt}`,
            accessExpiresAt: 60_000,
            refreshToken: `rt-${attempt}`,
            sessionExpiresAt: 360_000,
          })
        })
        const res = await sendSignedAccountOp<OpenedSession>(
          'session/open',
          { ticket },
          {
            committedProof: activeSigner,
            baseUrl: 'https://api.test',
            key,
            now: () => 2_000,
            randomBytes: (length) => makeBytes(length, 0x36 + attempt),
            fetchImpl: fetchImpl as unknown as typeof fetch,
          },
          {
            signed,
            onSigned: (envelope) => {
              capturedEnvelope = envelope
              onSigned(envelope)
            },
          }
        )
        return res.data
      },
    })

    await webHarness.web.start()
    await webLifecycle.load()
    activeSigner = await webLifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })

    await expect(
      webHarness.web.openWebSessionWithTicket(
        'web-ticket-1',
        fixture.accountRoot
      )
    ).rejects.toBeInstanceOf(HttpError)
    expect(capturedEnvelope).not.toBeNull()

    await webHarness.web.openWebSessionWithTicket(
      'web-ticket-1',
      fixture.accountRoot
    )
    expect(webBodies).toHaveLength(2)
    expect(webBodies[1]).toBe(webBodies[0])

    const oldSigner = activeSigner
    const oldEnvelope = capturedEnvelope!
    webHarness.web.rekeyed()
    await webLifecycle.load()
    const reloadedSigner = await webLifecycle.createSigner({
      getAccountRoot: fixture.getAccountRoot,
      getProvider: fixture.getProvider,
    })

    const replayFetch = vi.fn(async () => Response.json({ ok: true }))
    await expect(
      sendSignedAccountOp(
        'session/open',
        { ticket: 'web-ticket-1' },
        {
          committedProof: oldSigner,
          baseUrl: 'https://api.test',
          key: signingKey,
          now: () => 2_000,
          randomBytes: (length) => makeBytes(length, 0x39),
          fetchImpl: replayFetch as unknown as typeof fetch,
        },
        { signed: oldEnvelope }
      )
    ).rejects.toMatchObject({ code: 'stale_commitment' })

    await expect(
      sendSignedAccountOp(
        'session/open',
        { ticket: 'web-ticket-1' },
        {
          committedProof: reloadedSigner,
          baseUrl: 'https://api.test',
          key: signingKey,
          now: () => 2_000,
          randomBytes: (length) => makeBytes(length, 0x3a),
          fetchImpl: replayFetch as unknown as typeof fetch,
        },
        { signed: oldEnvelope }
      )
    ).rejects.toThrow('Mismatched account proof retry')
    expect(replayFetch).not.toHaveBeenCalled()
  })
})

describe('PQ protocol constants remain unmodified and activation stays dormant', () => {
  it('uses canonical ML-DSA-65 algorithm and context constants without mutating signer behavior', async () => {
    const fixture = await makeFixture(0x99)
    expect(fixture.provider.algorithm).toBe(PQ_PROOF_ALGORITHM)
    expect(fixture.provider.context).toBe(PQ_PROOF_ML_DSA_CONTEXT)
    const lifecycle = createAccountCommitmentLifecycle({
      loadCommitment: async () => fixture.snapshot,
    })
    const current: CurrentCommittedAccountState | null = await lifecycle.load()
    expect(current).not.toBeNull()
  })
})
