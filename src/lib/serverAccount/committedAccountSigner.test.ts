import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_PROOF_MAX_PAYLOAD_BYTES,
  ACCOUNT_PROOF_OPERATIONS,
  accountProofContext,
  type AccountProofEnvelope,
} from '@shared/pq/accountEnvelope'
import {
  PQ_PROOF_ALGORITHM,
  PQ_PROOF_ML_DSA_CONTEXT,
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  encodeBase64Url,
  unwrapMlDsa65PublicKeyFromSpki,
  verifyProof,
  wrapMlDsa65PublicKeyAsSpki,
  wrapMlDsa65SeedAsPkcs8,
  type PqProofContext,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'
import { fromB64u, fromUtf8, utf8 } from '@/lib/bytes'
import { deriveAccountProofPublicKey } from '@/lib/serverAccount/accountProofKeys'
import {
  AccountProofProviderError,
  type AccountProofProvider,
  type NativeAccountProofProvider,
  type WebAccountProofProvider,
} from '@/lib/serverAccount/accountProofProvider'
import {
  sendBearerSignedAccountOp,
  sendSignedAccountOp,
  type CommittedAccountSigner,
  type SignedAccountOptions,
  type SignedRequest,
} from '@/lib/serverAccount/client'
import {
  CommittedAccountSignerError,
  classifyCommittedAccountSignerError,
  createCommittedAccountSigner,
  type CommittedAccountProof,
  type CurrentCommittedAccountState,
} from '@/lib/serverAccount/committedAccountSigner'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import { AccountProofsError } from '../../../modules/account-proofs/errorCodes'
import { AndroidAccountProofsError } from '../../../modules/android-account-proofs/errorCodes'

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

const toOwned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

const makeBytes = (length: number, seed: number): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = (seed + i * 17) & 0xff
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

const getNodeSubtle = (): PqSubtleCrypto =>
  realGlobalCrypto.subtle as unknown as PqSubtleCrypto

const makeRealNativeMlDsaOps = () => {
  const subtle = getNodeSubtle()
  const contextBytes = new TextEncoder().encode(PQ_PROOF_ML_DSA_CONTEXT)
  const importPrivate = async (seed: Uint8Array) => {
    const pkcs8 = wrapMlDsa65SeedAsPkcs8(seed)
    try {
      return await subtle.importKey(
        'pkcs8',
        pkcs8,
        { name: PQ_PROOF_ALGORITHM },
        false,
        ['sign']
      )
    } finally {
      pkcs8.fill(0)
    }
  }
  const importPublic = async (publicKey: Uint8Array) => {
    const spki = wrapMlDsa65PublicKeyAsSpki(publicKey)
    return subtle.importKey('spki', spki, { name: PQ_PROOF_ALGORITHM }, false, [
      'verify',
    ])
  }
  return {
    publicKey: async (seed: Uint8Array): Promise<Uint8Array<ArrayBuffer>> => {
      const privateKey = await importPrivate(seed)
      const publicKeyCrypto = await subtle.getPublicKey!(privateKey, ['verify'])
      const spki = await subtle.exportKey('spki', publicKeyCrypto)
      const raw = unwrapMlDsa65PublicKeyFromSpki(
        new Uint8Array(spki as ArrayBuffer)
      )
      if (!raw) throw new Error('Failed to unwrap SPKI public key')
      return raw
    },
    sign: async (
      seed: Uint8Array,
      signingInput: Uint8Array
    ): Promise<Uint8Array<ArrayBuffer>> => {
      const privateKey = await importPrivate(seed)
      const sig = await subtle.sign(
        { name: PQ_PROOF_ALGORITHM, context: contextBytes },
        privateKey,
        toOwned(signingInput)
      )
      return new Uint8Array(sig)
    },
    verify: async (
      publicKey: Uint8Array,
      signingInput: Uint8Array,
      signature: Uint8Array
    ): Promise<boolean> => {
      const publicKeyCrypto = await importPublic(publicKey)
      return subtle.verify(
        { name: PQ_PROOF_ALGORITHM, context: contextBytes },
        publicKeyCrypto,
        toOwned(signature),
        toOwned(signingInput)
      )
    },
  }
}

async function loadRealWebProvider(): Promise<WebAccountProofProvider> {
  vi.resetModules()
  const webMod = await import('@/lib/serverAccount/accountProofProvider.web')
  const provider = await webMod.getAccountProofProvider()
  if (!provider || provider.kind !== 'webcrypto') {
    throw new Error('Expected supported WebCrypto ML-DSA-65 provider')
  }
  return provider
}

function mockNativeModules(
  platform: 'ios' | 'android',
  overrides?: {
    publicKey?: (seed: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>
    sign?: (
      seed: Uint8Array,
      signingInput: Uint8Array
    ) => Promise<Uint8Array<ArrayBuffer>>
  }
) {
  const realOps = makeRealNativeMlDsaOps()
  const observedSeeds: Uint8Array[] = []
  const publicKeySpy = vi.fn(async (seed: Uint8Array) => {
    observedSeeds.push(seed)
    return overrides?.publicKey
      ? overrides.publicKey(seed)
      : realOps.publicKey(seed)
  })
  const signSpy = vi.fn(async (seed: Uint8Array, input: Uint8Array) => {
    observedSeeds.push(seed)
    return overrides?.sign
      ? overrides.sign(seed, input)
      : realOps.sign(seed, input)
  })
  const verifySpy = vi.fn(realOps.verify)

  vi.doMock('react-native', () => ({
    Platform: { OS: platform },
  }))
  vi.doMock('../../../modules/account-proofs', () => ({
    ACCOUNT_PROOFS_ALGORITHM: PQ_PROOF_ALGORITHM,
    ACCOUNT_PROOFS_ML_DSA_CONTEXT: PQ_PROOF_ML_DSA_CONTEXT,
    AccountProofsError,
    classifyError: (error: unknown) =>
      error instanceof AccountProofsError ? error.code : null,
    getCapability: vi.fn(async () => ({
      available: true as const,
      provider: 'apple-cryptokit' as const,
      algorithm: PQ_PROOF_ALGORITHM,
      context: PQ_PROOF_ML_DSA_CONTEXT,
    })),
    publicKey: publicKeySpy,
    sign: signSpy,
    verify: verifySpy,
  }))
  vi.doMock('../../../modules/android-account-proofs', () => ({
    ANDROID_ACCOUNT_PROOFS_ALGORITHM: PQ_PROOF_ALGORITHM,
    ANDROID_ACCOUNT_PROOFS_CONTEXT: PQ_PROOF_ML_DSA_CONTEXT,
    AndroidAccountProofsError,
    classifyError: (error: unknown) =>
      error instanceof AndroidAccountProofsError ? error.code : null,
    isSupported: vi.fn(() => true),
    derivePublicKey: publicKeySpy,
    sign: signSpy,
    verify: verifySpy,
  }))

  return { observedSeeds, publicKeySpy, signSpy, verifySpy }
}

async function loadRealNativeProvider(
  platform: 'ios' | 'android',
  overrides?: {
    publicKey?: (seed: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>
    sign?: (
      seed: Uint8Array,
      signingInput: Uint8Array
    ) => Promise<Uint8Array<ArrayBuffer>>
  }
): Promise<{
  provider: NativeAccountProofProvider
  observedSeeds: Uint8Array[]
  signSpy: ReturnType<typeof vi.fn>
  publicKeySpy: ReturnType<typeof vi.fn>
}> {
  vi.resetModules()
  const { observedSeeds, publicKeySpy, signSpy } = mockNativeModules(
    platform,
    overrides
  )
  const providerMod = await import('@/lib/serverAccount/accountProofProvider')
  const provider = await providerMod.getAccountProofProvider()
  if (!provider || provider.kind !== 'native') {
    throw new Error(`Expected native ${platform} account proof provider`)
  }
  observedSeeds.length = 0
  publicKeySpy.mockClear()
  signSpy.mockClear()
  return { provider, observedSeeds, signSpy, publicKeySpy }
}

async function makeCommittedFixture(seed = 0x21) {
  const accountRoot = makeBytes(32, seed)
  const accountId = encodeBase64Url(makeBytes(16, seed + 1))
  const keyEpoch = 2
  const keyGeneration = 7
  const publicKey = await deriveAccountProofPublicKey(accountRoot, {
    accountId,
    keyEpoch,
    keyGeneration,
  })
  const committed: CommittedAccountProof = {
    accountId,
    keyEpoch,
    keyGeneration,
    publicKey,
  }
  const currentState: CurrentCommittedAccountState = {
    ...committed,
    revision: 1,
  }
  return { accountRoot, committed, currentState }
}

function makeTransportFixture(
  accountRoot: Uint8Array,
  committedProof?: CommittedAccountSigner
) {
  const key = deriveAccountSigningKey(accountRoot)
  const requests: Record<string, unknown>[] = []
  let counter = 0
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({ ok: true })
  })
  const options: SignedAccountOptions = {
    key,
    baseUrl: 'https://api.test',
    now: () => 1000.875,
    randomBytes: (n) => new Uint8Array(n).fill(++counter),
    fetchImpl,
    committedProof,
  }
  return { key, options, fetchImpl, requests }
}

afterEach(() => {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: realGlobalCrypto,
  })
  vi.doUnmock('@/lib/serverAccount/accountProofProvider')
  vi.doUnmock('../../../modules/account-proofs')
  vi.doUnmock('../../../modules/android-account-proofs')
  vi.doMock('react-native', () => ({ Platform: { OS: 'ios' } }))
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('committedAccountSigner', () => {
  describe('real client transport integration (native stubs and real supported WebCrypto)', () => {
    it.each(['ios', 'android', 'web'] as const)(
      'signs and verifies all committed account operations through client transport on %s',
      async (target) => {
        const { accountRoot, committed, currentState } =
          await makeCommittedFixture(0x31)
        const originalRoot = toOwned(accountRoot)
        const provider: AccountProofProvider =
          target === 'web'
            ? await loadRealWebProvider()
            : (await loadRealNativeProvider(target)).provider

        const signer = await createCommittedAccountSigner({
          committed,
          getAccountRoot: async () => accountRoot,
          getCurrentCommitment: () => ({ ...currentState }),
          getProvider: async () => provider,
        })

        expect(Object.isFrozen(signer)).toBe(true)
        expect(Object.keys(signer).sort()).toEqual([
          'accountId',
          'assertCurrentCommitment',
          'keyEpoch',
          'keyGeneration',
          'sign',
        ])
        expect(signer.accountId).toBe(committed.accountId)
        expect(signer.keyEpoch).toBe(committed.keyEpoch)
        expect(signer.keyGeneration).toBe(committed.keyGeneration)

        const { options, requests, fetchImpl } = makeTransportFixture(
          accountRoot,
          signer
        )

        if (target === 'web') {
          Object.defineProperty(globalThis, 'crypto', {
            configurable: true,
            value: undefined,
          })
        }

        for (const op of ACCOUNT_PROOF_OPERATIONS) {
          const transport =
            op === 'sync/request' ? { body: { requested: true } } : {}
          await sendSignedAccountOp(op, { marker: op }, options, transport)
        }

        expect(fetchImpl).toHaveBeenCalledTimes(ACCOUNT_PROOF_OPERATIONS.length)
        expect(accountRoot).toEqual(originalRoot)

        Object.defineProperty(globalThis, 'crypto', {
          configurable: true,
          value: realGlobalCrypto,
        })

        for (const [index, op] of ACCOUNT_PROOF_OPERATIONS.entries()) {
          const sent = requests[index] as AccountProofEnvelope & {
            requested?: boolean
          }
          expect(sent.protocolVersion).toBe(PQ_PROOF_PROTOCOL_VERSION)
          expect(sent.accountId).toBe(committed.accountId)
          expect(sent.keyEpoch).toBe(committed.keyEpoch)
          expect(sent.keyGeneration).toBe(committed.keyGeneration)
          expect(sent).not.toHaveProperty('signature')
          expect(sent).not.toHaveProperty('publicKey')
          if (op === 'sync/request') {
            expect(sent.requested).toBe(true)
          }
          const payloadBytes = fromB64u(sent.payload)
          const parsedPayload = JSON.parse(fromUtf8(payloadBytes))
          expect(parsedPayload).toMatchObject({
            marker: op,
            accountPub: options.key.publicKey,
            ts: 1000,
          })
          const verified = await verifyProof(
            {
              protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
              publicKey: committed.publicKey,
              signature: sent.proof,
            },
            accountProofContext(op, committed, payloadBytes),
            committed.publicKey
          )
          expect(verified).toEqual({
            ok: true,
            protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
            publicKey: committed.publicKey,
          })
        }
      }
    )

    it('fails closed via default getAccountProofProvider when native bridge is unavailable without touching global crypto', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x45)
      const importKeySpy = vi.spyOn(realGlobalCrypto.subtle, 'importKey')
      const signSpy = vi.spyOn(realGlobalCrypto.subtle, 'sign')
      vi.resetModules()
      const mod = await import('@/lib/serverAccount/committedAccountSigner')
      await expect(
        mod.createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
        })
      ).rejects.toMatchObject({
        name: 'CommittedAccountSignerError',
        code: 'provider_unavailable',
      })
      expect(importKeySpy).not.toHaveBeenCalled()
      expect(signSpy).not.toHaveBeenCalled()
    })

    it.each(['ios', 'android'] as const)(
      'uses the default native getAccountProofProvider module on %s when getProvider is omitted',
      async (platform) => {
        const { accountRoot, committed, currentState } =
          await makeCommittedFixture(0x46)
        vi.resetModules()
        const { signSpy } = mockNativeModules(platform)
        const mod = await import('@/lib/serverAccount/committedAccountSigner')
        const signer = await mod.createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
        })
        signSpy.mockClear()
        const { options, requests } = makeTransportFixture(accountRoot, signer)
        await sendSignedAccountOp(
          'session/open',
          { ticket: `default-${platform}` },
          options
        )
        expect(signSpy).toHaveBeenCalledTimes(1)
        const sent = requests[0] as AccountProofEnvelope
        expect(sent.protocolVersion).toBe(2)
        expect(
          await verifyProof(
            {
              protocolVersion: 2,
              publicKey: committed.publicKey,
              signature: sent.proof,
            },
            accountProofContext(
              'session/open',
              committed,
              fromB64u(sent.payload)
            ),
            committed.publicKey
          )
        ).toMatchObject({ ok: true, publicKey: committed.publicKey })
      }
    )

    it('uses the default web getAccountProofProvider module when getProvider is omitted', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x44)
      const webProvider = await loadRealWebProvider()
      vi.resetModules()
      vi.doMock('@/lib/serverAccount/accountProofProvider', async () => {
        const actual = await vi.importActual<
          typeof import('@/lib/serverAccount/accountProofProviderShared')
        >('@/lib/serverAccount/accountProofProviderShared')
        return {
          ...actual,
          getAccountProofProvider: vi.fn(async () => webProvider),
        }
      })
      const mod = await import('@/lib/serverAccount/committedAccountSigner')
      const signer = await mod.createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
      })
      const { options, requests } = makeTransportFixture(accountRoot, signer)
      await sendSignedAccountOp(
        'session/open',
        { ticket: 'default-web' },
        options
      )
      const sent = requests[0] as AccountProofEnvelope
      expect(sent.protocolVersion).toBe(2)
      expect(
        await verifyProof(
          {
            protocolVersion: 2,
            publicKey: committed.publicKey,
            signature: sent.proof,
          },
          accountProofContext(
            'session/open',
            committed,
            fromB64u(sent.payload)
          ),
          committed.publicKey
        )
      ).toMatchObject({ ok: true, publicKey: committed.publicKey })
    })

    it('handles stale clock recovery, bearer deletion, web retry preservation, and terminal bad_signature without v1 fallback', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x52)
      const webProvider = await loadRealWebProvider()
      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => webProvider,
      })

      const { options, fetchImpl, requests } = makeTransportFixture(
        accountRoot,
        signer
      )
      fetchImpl.mockImplementationOnce(async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)))
        return Response.json(
          { ok: false, code: 'stale', error: 'stale', serverTime: 9000.75 },
          { status: 401 }
        )
      })
      await sendSignedAccountOp('session/open', { ticket: 'clock' }, options)
      expect(requests).toHaveLength(2)
      const firstPayload = JSON.parse(
        fromUtf8(fromB64u(String(requests[0].payload)))
      )
      const secondPayload = JSON.parse(
        fromUtf8(fromB64u(String(requests[1].payload)))
      )
      expect(firstPayload.ts).toBe(1000)
      expect(secondPayload.ts).toBe(9000)
      expect(firstPayload.nonce).not.toBe(secondPayload.nonce)

      await sendBearerSignedAccountOp(
        'account/delete',
        {},
        {
          baseUrl: options.baseUrl,
          sign: options,
          authorize: (run) => run('Bearer synthetic-token'),
        }
      )
      const [deleteUrl, deleteInit] = fetchImpl.mock.calls[2]
      expect(deleteUrl).toBe('https://api.test/accounts/v1/account')
      expect(deleteInit?.method).toBe('DELETE')
      expect(new Headers(deleteInit?.headers).get('authorization')).toBe(
        'Bearer synthetic-token'
      )

      let saved: SignedRequest | undefined
      await sendSignedAccountOp(
        'session/open',
        { ticket: 'retry-ticket' },
        options,
        {
          onSigned: (signed) => {
            saved = signed
          },
        }
      )
      expect(saved).toBeDefined()
      await sendSignedAccountOp(
        'session/open',
        { ticket: 'retry-ticket' },
        options,
        { signed: saved }
      )
      expect(requests[4]).toEqual(requests[3])
      await expect(
        sendSignedAccountOp(
          'session/open',
          { ticket: 'different-ticket' },
          options,
          { signed: saved }
        )
      ).rejects.toThrow()

      fetchImpl.mockResolvedValueOnce(
        Response.json(
          { ok: false, code: 'bad_signature', error: 'bad_signature' },
          { status: 401 }
        )
      )
      const callsBefore = fetchImpl.mock.calls.length
      await expect(
        sendSignedAccountOp('web/recovery', { turnstileToken: 'tok' }, options)
      ).rejects.toMatchObject({ serverCode: 'bad_signature' })
      expect(fetchImpl).toHaveBeenCalledTimes(callsBefore + 1)
    })

    it('keeps uncommitted client transport behavior completely unchanged and never touches proof providers', async () => {
      const accountRoot = makeBytes(32, 0x63)
      const subtleSpy = vi.spyOn(realGlobalCrypto.subtle, 'sign')
      const { options, requests, fetchImpl } = makeTransportFixture(
        accountRoot,
        undefined
      )

      await sendSignedAccountOp('session/open', { ticket: 'legacy' }, options)
      await sendSignedAccountOp('web/signup', { turnstileToken: 't' }, options)
      const newKey = deriveAccountSigningKey(makeBytes(32, 0x64))
      await sendSignedAccountOp(
        'account/rekey',
        { newAccountPub: newKey.publicKey },
        options,
        {
          cosign: [{ field: 'newSignature', op: 'account/rekey', key: newKey }],
        }
      )

      expect(fetchImpl).toHaveBeenCalledTimes(3)
      expect(subtleSpy).not.toHaveBeenCalled()
      for (const req of requests) {
        expect(req).toHaveProperty('payload')
        expect(req).toHaveProperty('signature')
        expect(req).not.toHaveProperty('protocolVersion')
        expect(req).not.toHaveProperty('proof')
        expect(req).not.toHaveProperty('keyGeneration')
      }
      expect(
        JSON.parse(fromUtf8(fromB64u(String(requests[0].payload)))).ts
      ).toBe(1000.875)
      expect(requests[2]).toHaveProperty('newSignature')
    })
  })

  describe('fail-closed validation: required sync commitment reader, scope, generation, and root/public key mismatch', () => {
    it('rejects missing/invalid readers, async Promises in sync commitment contract, and invalid scope before resolving provider or root', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x71)
      const getProvider = vi.fn(loadRealWebProvider)
      const getAccountRoot = vi.fn(() => accountRoot)
      const getCurrentCommitment = vi.fn(() => currentState)

      await expect(
        createCommittedAccountSigner(null as never)
      ).rejects.toMatchObject({
        name: 'CommittedAccountSignerError',
        code: 'invalid_input',
      })
      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: null as never,
          getCurrentCommitment,
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot,
          getCurrentCommitment: undefined as never,
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot,
          getCurrentCommitment: null as never,
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot,
          getCurrentCommitment: 'nope' as never,
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot,
          getCurrentCommitment,
          getProvider: 'nope' as never,
        })
      ).rejects.toMatchObject({ code: 'unsupported_provider' })

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot,
          getCurrentCommitment: (async () =>
            currentState) as unknown as () => CurrentCommittedAccountState,
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'invalid_commitment_reader' })

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot,
          getCurrentCommitment: (() =>
            Promise.reject(
              new Error('async-secret-error')
            )) as unknown as () => CurrentCommittedAccountState,
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'invalid_commitment_reader' })

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot,
          getCurrentCommitment: (() => ({
            then: () => undefined,
          })) as unknown as () => CurrentCommittedAccountState,
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'invalid_commitment_reader' })

      const badScopes: unknown[] = [
        null,
        undefined,
        [],
        { ...committed, accountId: '' },
        { ...committed, accountId: 'not-canonical-base64url!' },
        { ...committed, accountId: `${committed.accountId}=` },
        { ...committed, accountId: encodeBase64Url(new Uint8Array(15)) },
        { ...committed, accountId: `${committed.accountId.slice(0, 21)}B` },
        { ...committed, keyEpoch: -1 },
        { ...committed, keyEpoch: 1.5 },
        { ...committed, keyEpoch: Number.NaN },
        { ...committed, keyEpoch: Number.POSITIVE_INFINITY },
        { ...committed, keyEpoch: Number.MAX_SAFE_INTEGER + 1 },
        { ...committed, keyEpoch: '0' },
        { ...committed, revision: undefined },
        { ...committed, revision: null },
        { ...committed, revision: '' },
        { ...committed, revision: -1 },
        { ...committed, revision: -0 },
        { ...committed, revision: 1.5 },
        { ...committed, revision: Number.NaN },
      ]
      for (const badScope of badScopes) {
        await expect(
          createCommittedAccountSigner({
            committed: badScope as CommittedAccountProof,
            getAccountRoot,
            getCurrentCommitment,
            getProvider,
          })
        ).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'invalid_scope',
        })
      }

      const badPublicKeys: unknown[] = [
        '',
        null,
        123,
        committed.publicKey.slice(0, -1),
        `${committed.publicKey}=`,
        `${committed.publicKey.slice(0, -1)}B`,
        encodeBase64Url(new Uint8Array(PQ_PROOF_SIZES.publicKeyBytes - 1)),
      ]
      for (const badPub of badPublicKeys) {
        await expect(
          createCommittedAccountSigner({
            committed: { ...committed, publicKey: badPub as string },
            getAccountRoot,
            getCurrentCommitment,
            getProvider,
          })
        ).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'invalid_public_key',
        })
      }

      const badCurrentStates: unknown[] = [
        null,
        undefined,
        {
          accountId: committed.accountId,
          keyEpoch: committed.keyEpoch,
          keyGeneration: committed.keyGeneration,
          revision: 1,
        },
        { ...currentState, publicKey: undefined },
        { ...currentState, publicKey: null },
        { ...currentState, revision: undefined },
        { ...currentState, revision: null },
        { ...currentState, revision: '' },
        { ...currentState, revision: -1 },
        { ...currentState, revision: -0 },
        { ...currentState, revision: 1.5 },
        { ...currentState, revision: Number.NaN },
      ]
      for (const badCurrent of badCurrentStates) {
        await expect(
          createCommittedAccountSigner({
            committed,
            getAccountRoot,
            getCurrentCommitment: () =>
              badCurrent as CurrentCommittedAccountState,
            getProvider,
          })
        ).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'stale_commitment',
        })
      }

      await expect(
        createCommittedAccountSigner({
          committed: { ...committed, revision: 'rev-1' },
          getAccountRoot,
          getCurrentCommitment: () => ({ ...committed, revision: 'rev-2' }),
          getProvider,
        })
      ).rejects.toMatchObject({ code: 'stale_commitment' })

      expect(getProvider).not.toHaveBeenCalled()
      expect(getAccountRoot).not.toHaveBeenCalled()
    })

    it('fails closed on uncommitted or invalid generation (0, negative, non-integer)', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x72)
      const getProvider = vi.fn(loadRealWebProvider)
      const badGenerations: unknown[] = [
        0,
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.MAX_SAFE_INTEGER + 1,
        '1',
        null,
        undefined,
      ]
      for (const badGen of badGenerations) {
        await expect(
          createCommittedAccountSigner({
            committed: { ...committed, keyGeneration: badGen as number },
            getAccountRoot: () => accountRoot,
            getCurrentCommitment: () => currentState,
            getProvider,
          })
        ).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'invalid_generation',
        })
      }
      expect(getProvider).not.toHaveBeenCalled()
    })

    it('fails closed on missing, invalid, detached, or mismatched account roots and mismatched pinned public keys', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x73)
      const webProvider = await loadRealWebProvider()

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => null,
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'root_unavailable' })

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => undefined,
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'root_unavailable' })

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => {
            throw new Error('storage read error')
          },
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'root_unavailable' })

      const detachedBuf = new ArrayBuffer(32)
      const detachedRoot = new Uint8Array(detachedBuf)
      structuredClone(detachedBuf, { transfer: [detachedBuf] })

      const badRoots: unknown[] = [
        new Uint8Array(0),
        new Uint8Array(31),
        new Uint8Array(33),
        detachedRoot,
        'not-bytes',
      ]
      for (const badRoot of badRoots) {
        await expect(
          createCommittedAccountSigner({
            committed,
            getAccountRoot: () => badRoot as Uint8Array,
            getCurrentCommitment: () => currentState,
            getProvider: async () => webProvider,
          })
        ).rejects.toMatchObject({ code: 'invalid_account_root' })
      }

      const wrongRoot = makeBytes(32, 0x99)
      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => wrongRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'public_key_mismatch' })

      const legacySigningKey = deriveAccountSigningKey(accountRoot)
      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => legacySigningKey.seed,
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'public_key_mismatch' })

      const bumpedGen = {
        ...committed,
        keyGeneration: committed.keyGeneration + 1,
      }
      await expect(
        createCommittedAccountSigner({
          committed: bumpedGen,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => ({ ...bumpedGen, revision: 1 }),
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'public_key_mismatch' })

      const bumpedEpoch = { ...committed, keyEpoch: committed.keyEpoch + 1 }
      await expect(
        createCommittedAccountSigner({
          committed: bumpedEpoch,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => ({ ...bumpedEpoch, revision: 1 }),
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'public_key_mismatch' })

      const flippedPkBytes = fromB64u(committed.publicKey)
      flippedPkBytes[0] ^= 0x01
      const flippedCommitted = {
        ...committed,
        publicKey: encodeBase64Url(flippedPkBytes),
      }
      await expect(
        createCommittedAccountSigner({
          committed: flippedCommitted,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => ({ ...flippedCommitted, revision: 1 }),
          getProvider: async () => webProvider,
        })
      ).rejects.toMatchObject({ code: 'public_key_mismatch' })
    })

    it('detects root swap at sign time before calling provider sign and rejects tampered proof publicKey', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x74)
      const { provider, signSpy } = await loadRealNativeProvider('ios')
      let activeRoot: Uint8Array = accountRoot

      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => activeRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => provider,
      })

      activeRoot = makeBytes(32, 0xaa)
      const { options, fetchImpl } = makeTransportFixture(accountRoot, signer)
      await expect(
        sendSignedAccountOp('session/open', { ticket: 'swap' }, options)
      ).rejects.toMatchObject({
        name: 'CommittedAccountSignerError',
        code: 'public_key_mismatch',
      })
      expect(signSpy).not.toHaveBeenCalled()
      expect(fetchImpl).not.toHaveBeenCalled()

      const webProvider = await loadRealWebProvider()
      const otherFixture = await makeCommittedFixture(0x75)
      const tamperedWebProvider: WebAccountProofProvider = {
        ...webProvider,
        signProof: async (context, signingKey) => {
          const real = await webProvider.signProof(context, signingKey)
          return { ...real, publicKey: otherFixture.committed.publicKey }
        },
      }
      const signerWithTamperedWeb = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => tamperedWebProvider,
      })
      await expect(
        signerWithTamperedWeb.sign(
          accountProofContext('session/open', committed, utf8('{"ok":true}'))
        )
      ).rejects.toMatchObject({ code: 'public_key_mismatch' })
    })
  })

  describe('fail-closed on unsupported provider with no fallback to global crypto or v1', () => {
    it('fails closed when provider is unavailable, throws, or unsupported without touching globalThis.crypto.subtle', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x81)
      const importKeySpy = vi.spyOn(realGlobalCrypto.subtle, 'importKey')
      const signSpy = vi.spyOn(realGlobalCrypto.subtle, 'sign')

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => null,
        })
      ).rejects.toMatchObject({ code: 'provider_unavailable' })

      await expect(
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => {
            throw new Error('bridge load failure')
          },
        })
      ).rejects.toMatchObject({ code: 'provider_unavailable' })

      const unsupportedProviders: unknown[] = [
        'string-provider',
        [],
        {
          kind: 'software',
          provider: 'custom-js',
          algorithm: PQ_PROOF_ALGORITHM,
          context: PQ_PROOF_ML_DSA_CONTEXT,
          publicKey: vi.fn(),
          sign: vi.fn(),
          verify: vi.fn(),
        },
        {
          kind: 'native',
          provider: 'unknown-native',
          algorithm: PQ_PROOF_ALGORITHM,
          context: PQ_PROOF_ML_DSA_CONTEXT,
          publicKey: vi.fn(),
          sign: vi.fn(),
          verify: vi.fn(),
        },
        {
          kind: 'native',
          provider: 'apple-cryptokit',
          algorithm: 'ML-DSA-87',
          context: PQ_PROOF_ML_DSA_CONTEXT,
          publicKey: vi.fn(),
          sign: vi.fn(),
          verify: vi.fn(),
        },
        {
          kind: 'native',
          provider: 'android-bouncycastle',
          algorithm: PQ_PROOF_ALGORITHM,
          context: 'wrong-context',
          publicKey: vi.fn(),
          sign: vi.fn(),
          verify: vi.fn(),
        },
        {
          kind: 'native',
          provider: 'apple-cryptokit',
          algorithm: PQ_PROOF_ALGORITHM,
          context: PQ_PROOF_ML_DSA_CONTEXT,
          publicKey: vi.fn(),
          sign: vi.fn(),
        },
        {
          kind: 'webcrypto',
          provider: 'custom-web',
          algorithm: PQ_PROOF_ALGORITHM,
          context: PQ_PROOF_ML_DSA_CONTEXT,
          deriveKeypair: vi.fn(),
          signProof: vi.fn(),
          verifyProof: vi.fn(),
        },
        {
          kind: 'webcrypto',
          provider: 'webcrypto',
          algorithm: PQ_PROOF_ALGORITHM,
          context: PQ_PROOF_ML_DSA_CONTEXT,
          deriveKeypair: vi.fn(),
          signProof: vi.fn(),
        },
      ]

      for (const badProvider of unsupportedProviders) {
        await expect(
          createCommittedAccountSigner({
            committed,
            getAccountRoot: () => accountRoot,
            getCurrentCommitment: () => currentState,
            getProvider: async () => badProvider as AccountProofProvider,
          })
        ).rejects.toMatchObject({ code: 'unsupported_provider' })
      }

      expect(importKeySpy).not.toHaveBeenCalled()
      expect(signSpy).not.toHaveBeenCalled()
    })

    it('never falls back to global crypto or v1 after native or web provider refusal during signing', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x82)
      const webProvider = await loadRealWebProvider()
      const importKeySpy = vi.spyOn(realGlobalCrypto.subtle, 'importKey')
      const signSpy = vi.spyOn(realGlobalCrypto.subtle, 'sign')

      const refusingWeb: WebAccountProofProvider = {
        ...webProvider,
        signProof: async () => {
          throw new AccountProofProviderError('unavailable')
        },
      }
      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => refusingWeb,
      })

      importKeySpy.mockClear()
      signSpy.mockClear()

      const { options, fetchImpl } = makeTransportFixture(accountRoot, signer)
      await expect(
        sendSignedAccountOp('session/open', { ticket: 'refused' }, options)
      ).rejects.toMatchObject({ code: 'provider_unavailable' })
      expect(signSpy).not.toHaveBeenCalled()
      expect(fetchImpl).not.toHaveBeenCalled()

      const { provider: baseNative } = await loadRealNativeProvider('ios')
      const pinnedPkBytes = fromB64u(committed.publicKey)
      const refusingNative: NativeAccountProofProvider = {
        ...baseNative,
        publicKey: async () => toOwned(pinnedPkBytes),
        sign: async () => {
          throw new AccountProofProviderError('unavailable')
        },
      }
      const nativeSigner = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => refusingNative,
      })
      importKeySpy.mockClear()
      signSpy.mockClear()
      const nativeTransport = makeTransportFixture(accountRoot, nativeSigner)
      await expect(
        sendSignedAccountOp(
          'session/open',
          { ticket: 'native-refused' },
          nativeTransport.options
        )
      ).rejects.toMatchObject({ code: 'provider_unavailable' })
      expect(importKeySpy).not.toHaveBeenCalled()
      expect(signSpy).not.toHaveBeenCalled()
      expect(nativeTransport.fetchImpl).not.toHaveBeenCalled()
    })
  })

  describe('fail-closed on stale changes mid-await (including deferred final root reads and ABA rotation)', () => {
    it.each(['generation', 'revoke', 'aba-revision'] as const)(
      'fails closed when %s changes while the final async getAccountRoot read is pending during creation',
      async (mutationKind) => {
        const { accountRoot, committed, currentState } =
          await makeCommittedFixture(0x90)
        const webProvider = await loadRealWebProvider()
        let current: CurrentCommittedAccountState | null = { ...currentState }
        let rootReads = 0
        const finalRootStarted = deferred<void>()
        const finalRootGate = deferred<Uint8Array>()

        const pending = createCommittedAccountSigner({
          committed: { ...committed, revision: currentState.revision },
          getAccountRoot: () => {
            rootReads += 1
            if (rootReads === 1) return Promise.resolve(accountRoot)
            finalRootStarted.resolve()
            return finalRootGate.promise
          },
          getCurrentCommitment: () => current,
          getProvider: async () => webProvider,
        })

        await finalRootStarted.promise
        if (mutationKind === 'generation') {
          current = {
            ...currentState,
            keyGeneration: currentState.keyGeneration + 1,
          }
        } else if (mutationKind === 'revoke') {
          current = null
        } else {
          current = { ...currentState, revision: 2 }
        }
        finalRootGate.resolve(accountRoot)

        await expect(pending).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'stale_commitment',
        })
        expect(rootReads).toBe(2)
      }
    )

    it.each(['generation', 'revoke', 'aba-revision'] as const)(
      'fails closed without sending transport when %s changes while the final async getAccountRoot read is pending during sign()',
      async (mutationKind) => {
        const { accountRoot, committed, currentState } =
          await makeCommittedFixture(0x96)
        const webProvider = await loadRealWebProvider()
        let current: CurrentCommittedAccountState | null = { ...currentState }
        let signingPhase = false
        let signRootReads = 0
        const finalRootStarted = deferred<void>()
        const finalRootGate = deferred<Uint8Array>()

        const signer = await createCommittedAccountSigner({
          committed,
          getAccountRoot: () => {
            if (!signingPhase) return Promise.resolve(accountRoot)
            signRootReads += 1
            if (signRootReads === 1) return Promise.resolve(accountRoot)
            finalRootStarted.resolve()
            return finalRootGate.promise
          },
          getCurrentCommitment: () => current,
          getProvider: async () => webProvider,
        })

        const { options, fetchImpl } = makeTransportFixture(accountRoot, signer)
        signingPhase = true
        const pendingOp = sendSignedAccountOp(
          'session/open',
          { ticket: `final-root-${mutationKind}` },
          options
        )

        await finalRootStarted.promise
        if (mutationKind === 'generation') {
          current = {
            ...currentState,
            keyGeneration: currentState.keyGeneration + 1,
          }
        } else if (mutationKind === 'revoke') {
          current = null
        } else {
          current = { ...currentState, revision: 2 }
        }
        finalRootGate.resolve(accountRoot)

        await expect(pendingOp).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'stale_commitment',
        })
        expect(signRootReads).toBe(2)
        expect(fetchImpl).not.toHaveBeenCalled()
      }
    )

    it('fails closed when commitment changes mid-await during provider lookup, initial root read, or creation derivation', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x91)
      const webProvider = await loadRealWebProvider()

      let current: CurrentCommittedAccountState | null = { ...currentState }
      const providerGate = deferred<AccountProofProvider | null>()
      const pendingProviderChange = createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => current,
        getProvider: () => providerGate.promise,
      })
      current = {
        ...currentState,
        keyGeneration: currentState.keyGeneration + 1,
      }
      providerGate.resolve(webProvider)
      await expect(pendingProviderChange).rejects.toMatchObject({
        code: 'stale_commitment',
      })

      current = { ...currentState }
      const initialRootStarted = deferred<void>()
      const initialRootGate = deferred<Uint8Array>()
      const deriveSpy = vi.fn(webProvider.deriveKeypair)
      const spyWeb: WebAccountProofProvider = {
        ...webProvider,
        deriveKeypair: deriveSpy,
      }
      const pendingInitialRoot = createCommittedAccountSigner({
        committed,
        getAccountRoot: () => {
          initialRootStarted.resolve()
          return initialRootGate.promise
        },
        getCurrentCommitment: () => current,
        getProvider: async () => spyWeb,
      })
      await initialRootStarted.promise
      current = { ...currentState, revision: 2 }
      initialRootGate.resolve(accountRoot)
      await expect(pendingInitialRoot).rejects.toMatchObject({
        code: 'stale_commitment',
      })
      expect(deriveSpy).not.toHaveBeenCalled()

      current = { ...currentState }
      const deriveStarted = deferred<void>()
      const deriveGate = deferred<void>()
      const slowWeb: WebAccountProofProvider = {
        ...webProvider,
        deriveKeypair: async (seed) => {
          deriveStarted.resolve()
          const kp = await webProvider.deriveKeypair(seed)
          await deriveGate.promise
          return kp
        },
      }
      const pendingDeriveChange = createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => current,
        getProvider: async () => slowWeb,
      })
      await deriveStarted.promise
      current = null
      deriveGate.resolve()
      await expect(pendingDeriveChange).rejects.toMatchObject({
        code: 'stale_commitment',
      })
    })

    it('fails closed when account root changes or disappears mid-await during creation derivation', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x92)
      const webProvider = await loadRealWebProvider()
      let activeRoot: Uint8Array | null = toOwned(accountRoot)
      const deriveStarted = deferred<void>()
      const deriveGate = deferred<void>()
      const slowWeb: WebAccountProofProvider = {
        ...webProvider,
        deriveKeypair: async (seed) => {
          deriveStarted.resolve()
          const kp = await webProvider.deriveKeypair(seed)
          await deriveGate.promise
          return kp
        },
      }
      const pending = createCommittedAccountSigner({
        committed,
        getAccountRoot: () => activeRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => slowWeb,
      })
      await deriveStarted.promise
      activeRoot = makeBytes(32, 0xbb)
      deriveGate.resolve()
      await expect(pending).rejects.toMatchObject({
        code: 'stale_account_root',
      })
    })

    it('fails closed when commitment or root changes mid-await during sign(), ABA revision rotation, or stale clock retry', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x93)
      const { provider: baseNative } = await loadRealNativeProvider('android')

      let current: CurrentCommittedAccountState | null = { ...currentState }
      let activeRoot: Uint8Array | null = toOwned(accountRoot)
      let signStarted: ReturnType<typeof deferred<void>> | null = null
      let signGate: ReturnType<typeof deferred<void>> | null = null
      let pubStarted: ReturnType<typeof deferred<void>> | null = null
      let pubGate: ReturnType<typeof deferred<void>> | null = null
      const nativeSignSpy = vi.fn(
        async (seed: Uint8Array, input: Uint8Array) => {
          signStarted?.resolve()
          const sig = await baseNative.sign(seed, input)
          if (signGate) await signGate.promise
          return sig
        }
      )
      const gatedNative: NativeAccountProofProvider = {
        ...baseNative,
        publicKey: async (seed) => {
          pubStarted?.resolve()
          const pk = await baseNative.publicKey(seed)
          if (pubGate) await pubGate.promise
          return pk
        },
        sign: nativeSignSpy,
      }

      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => activeRoot,
        getCurrentCommitment: () => current,
        getProvider: async () => gatedNative,
      })

      pubStarted = deferred<void>()
      pubGate = deferred<void>()
      nativeSignSpy.mockClear()
      const ctx = accountProofContext(
        'session/open',
        committed,
        utf8('{"k":1}')
      )
      const staleBeforeSign = signer.sign(ctx)
      await pubStarted.promise
      current = { ...currentState, keyEpoch: currentState.keyEpoch + 1 }
      pubGate.resolve()
      await expect(staleBeforeSign).rejects.toMatchObject({
        code: 'stale_commitment',
      })
      expect(nativeSignSpy).not.toHaveBeenCalled()
      pubStarted = null
      pubGate = null

      current = { ...currentState }
      signStarted = deferred<void>()
      signGate = deferred<void>()
      const staleDuringSign = signer.sign(ctx)
      await signStarted.promise
      current = {
        ...currentState,
        keyGeneration: currentState.keyGeneration + 1,
      }
      signGate.resolve()
      await expect(staleDuringSign).rejects.toMatchObject({
        code: 'stale_commitment',
      })
      signStarted = null
      signGate = null

      current = { ...currentState }
      signStarted = deferred<void>()
      signGate = deferred<void>()
      const rootChangedDuringSign = signer.sign(ctx)
      await signStarted.promise
      activeRoot = null
      signGate.resolve()
      await expect(rootChangedDuringSign).rejects.toMatchObject({
        code: 'stale_account_root',
      })
      signStarted = null
      signGate = null

      activeRoot = toOwned(accountRoot)
      current = { ...currentState }
      signStarted = deferred<void>()
      signGate = deferred<void>()
      const rootOverwrittenDuringSign = signer.sign(ctx)
      await signStarted.promise
      activeRoot.fill(0)
      signGate.resolve()
      await expect(rootOverwrittenDuringSign).rejects.toMatchObject({
        code: 'stale_account_root',
      })
      signStarted = null
      signGate = null

      activeRoot = toOwned(accountRoot)
      current = { ...currentState, revision: 'rev-aba-2' }
      nativeSignSpy.mockClear()
      await expect(signer.sign(ctx)).rejects.toMatchObject({
        code: 'stale_commitment',
      })
      expect(nativeSignSpy).not.toHaveBeenCalled()

      current = { ...currentState }
      const { options, fetchImpl } = makeTransportFixture(accountRoot, signer)
      fetchImpl.mockImplementationOnce(async () => {
        current = {
          ...currentState,
          keyGeneration: currentState.keyGeneration + 1,
        }
        return Response.json(
          { ok: false, code: 'stale', error: 'stale', serverTime: 5000 },
          { status: 401 }
        )
      })
      await expect(
        sendSignedAccountOp('session/open', { ticket: 'retry-stale' }, options)
      ).rejects.toMatchObject({ code: 'stale_commitment' })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    })

    it('fails closed when commitment publicKey changes, becomes async, or getCurrentCommitment throws at sign time', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0x94)
      const other = await makeCommittedFixture(0x95)
      const webProvider = await loadRealWebProvider()
      let mode:
        | 'ok'
        | 'other-pub'
        | 'undefined-pub'
        | 'null-pub'
        | 'promise'
        | 'throw' = 'ok'

      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => {
          if (mode === 'throw') throw new Error('secret-store-error')
          if (mode === 'promise') {
            return Promise.resolve(
              currentState
            ) as unknown as CurrentCommittedAccountState
          }
          if (mode === 'other-pub') {
            return { ...currentState, publicKey: other.committed.publicKey }
          }
          if (mode === 'undefined-pub') {
            return {
              ...currentState,
              publicKey: undefined as unknown as string,
            }
          }
          if (mode === 'null-pub') {
            return { ...currentState, publicKey: null as unknown as string }
          }
          return currentState
        },
        getProvider: async () => webProvider,
      })

      const ctx = accountProofContext('backup/delete', committed, utf8('{}'))
      for (const nextMode of [
        'other-pub',
        'undefined-pub',
        'null-pub',
        'throw',
      ] as const) {
        mode = nextMode
        await expect(signer.sign(ctx)).rejects.toMatchObject({
          code: 'stale_commitment',
        })
      }
      mode = 'promise'
      await expect(signer.sign(ctx)).rejects.toMatchObject({
        code: 'invalid_commitment_reader',
      })
    })
  })

  describe('fail-closed on tampered context and mid-await caller mutation', () => {
    it('rejects malformed, unsupported, or scope-mismatched contexts before reading root or signing', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0xa1)
      const { provider, signSpy, publicKeySpy } =
        await loadRealNativeProvider('ios')
      const getAccountRoot = vi.fn(() => accountRoot)
      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => provider,
      })
      getAccountRoot.mockClear()
      publicKeySpy.mockClear()
      signSpy.mockClear()

      const valid = accountProofContext(
        'session/open',
        committed,
        utf8('{"ok":true}')
      )
      const detachedBuf = new ArrayBuffer(8)
      const detachedPayload = new Uint8Array(detachedBuf)
      structuredClone(detachedBuf, { transfer: [detachedBuf] })

      const invalidContexts: unknown[] = [
        null,
        undefined,
        [],
        { ...valid, extraField: 'tampered' },
        { ...valid, operation: 'session/open' },
        { ...valid, operation: 'accounts/account/rekey' },
        { ...valid, operation: 'accounts/web/signup' },
        { ...valid, operation: 'buddies/card/put' },
        { ...valid, operation: '' },
        { ...valid, subjectId: '' },
        { ...valid, keyEpoch: -1 },
        { ...valid, keyEpoch: 1.5 },
        { ...valid, keyGeneration: -1 },
        { ...valid, payloadBytes: new Uint8Array(0) },
        {
          ...valid,
          payloadBytes: new Uint8Array(ACCOUNT_PROOF_MAX_PAYLOAD_BYTES + 1),
        },
        { ...valid, payloadBytes: detachedPayload },
        { ...valid, payloadBytes: 'not-bytes' },
      ]
      for (const badCtx of invalidContexts) {
        await expect(
          signer.sign(badCtx as PqProofContext)
        ).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'invalid_context',
        })
      }

      const mismatchedContexts: PqProofContext[] = [
        { ...valid, peerId: 'peer_tampered' },
        { ...valid, subjectId: encodeBase64Url(makeBytes(16, 0xee)) },
        { ...valid, keyEpoch: committed.keyEpoch + 1 },
        { ...valid, keyGeneration: 0 },
        { ...valid, keyGeneration: committed.keyGeneration + 1 },
      ]
      for (const mismatchCtx of mismatchedContexts) {
        await expect(signer.sign(mismatchCtx)).rejects.toMatchObject({
          name: 'CommittedAccountSignerError',
          code: 'context_mismatch',
        })
      }

      expect(getAccountRoot).not.toHaveBeenCalled()
      expect(publicKeySpy).not.toHaveBeenCalled()
      expect(signSpy).not.toHaveBeenCalled()
    })

    it('snapshots committed input and signing context synchronously before awaits so caller mutation cannot tamper with proofs', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0xa2)
      const webProvider = await loadRealWebProvider()
      const mutableCommitted = { ...committed }

      const signerPromise = createCommittedAccountSigner({
        committed: mutableCommitted,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => webProvider,
      })
      mutableCommitted.keyGeneration = 999
      mutableCommitted.keyEpoch = 999
      mutableCommitted.accountId = encodeBase64Url(makeBytes(16, 0xff))
      const signer = await signerPromise
      expect(signer.keyGeneration).toBe(committed.keyGeneration)
      expect(signer.keyEpoch).toBe(committed.keyEpoch)
      expect(signer.accountId).toBe(committed.accountId)

      const originalPayload = utf8('{"snapshot":"original"}')
      const mutablePayload = toOwned(originalPayload)
      const mutableContext: PqProofContext = {
        operation: 'accounts/passkey/add',
        subjectId: committed.accountId,
        keyEpoch: committed.keyEpoch,
        keyGeneration: committed.keyGeneration,
        payloadBytes: mutablePayload,
      }
      const signPromise = signer.sign(mutableContext)
      mutableContext.operation = 'accounts/account/delete'
      mutableContext.keyGeneration = 999
      mutablePayload.fill(0xff)

      const proof = await signPromise
      expect(
        await verifyProof(
          proof,
          accountProofContext('passkey/add', committed, originalPayload),
          committed.publicKey
        )
      ).toEqual({
        ok: true,
        protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
        publicKey: committed.publicKey,
      })
      expect(
        await verifyProof(
          proof,
          accountProofContext('passkey/add', committed, mutablePayload),
          committed.publicKey
        )
      ).toEqual({ ok: false, reason: 'verification_failed' })
    })
  })

  describe('fail-closed on signing errors, throwing getters, secret hygiene, no root/seed retention, and no leakage', () => {
    it('maps provider errors and throwing getters cleanly without leaking secrets or diagnostics in errors or logs', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0xb1)
      const secretSentinel = 'TOP_SECRET_ROOT_HEX_DEADBEEF_99887766'
      const consoleErrorSpy = vi.spyOn(console, 'error')
      const consoleWarnSpy = vi.spyOn(console, 'warn')
      const consoleLogSpy = vi.spyOn(console, 'log')

      const assertSanitized = (error: unknown, expectedCode: string): void => {
        expect(error).toBeInstanceOf(CommittedAccountSignerError)
        expect(classifyCommittedAccountSignerError(error)).toBe(expectedCode)
        const err = error as CommittedAccountSignerError
        expect(err.cause).toBeUndefined()
        expect(err.message).not.toContain(secretSentinel)
        expect(err.message).not.toContain(committed.publicKey)
        expect(err.message).not.toContain(committed.accountId)
        expect(String(err.stack ?? '')).not.toContain(secretSentinel)
        expect(JSON.stringify(err)).not.toContain(secretSentinel)
      }

      const webProvider = await loadRealWebProvider()

      const throwingOptions = Object.defineProperty({}, 'committed', {
        enumerable: true,
        get() {
          throw new Error(`options getter leaked ${secretSentinel}`)
        },
      })
      try {
        await createCommittedAccountSigner(throwingOptions as never)
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'invalid_input')
      }

      const throwingCommitted = Object.defineProperty(
        { ...committed },
        'publicKey',
        {
          enumerable: true,
          get() {
            throw new Error(`committed getter leaked ${secretSentinel}`)
          },
        }
      )
      try {
        await createCommittedAccountSigner({
          committed: throwingCommitted,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'invalid_scope')
      }

      const throwingProvider = Object.defineProperty({}, 'kind', {
        enumerable: true,
        get() {
          throw new Error(`provider getter leaked ${secretSentinel}`)
        },
      })
      try {
        await createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => throwingProvider as AccountProofProvider,
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'unsupported_provider')
      }

      for (const prop of ['then', 'publicKey', 'revision'] as const) {
        const throwingCommitment = Object.defineProperty(
          { ...currentState },
          prop,
          {
            enumerable: true,
            get() {
              throw new Error(
                `commitment ${prop} getter leaked ${secretSentinel}`
              )
            },
          }
        )
        try {
          await createCommittedAccountSigner({
            committed,
            getAccountRoot: () => accountRoot,
            getCurrentCommitment: () =>
              throwingCommitment as CurrentCommittedAccountState,
            getProvider: async () => webProvider,
          })
          throw new Error('Expected failure')
        } catch (error) {
          assertSanitized(error, 'stale_commitment')
        }
      }

      const throwingRoot = new Proxy(new Uint8Array(32), {
        get(target, prop) {
          if (prop === 'byteLength') {
            throw new Error(`root getter leaked ${secretSentinel}`)
          }
          return Reflect.get(target, prop)
        },
      })
      try {
        await createCommittedAccountSigner({
          committed,
          getAccountRoot: () => throwingRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'invalid_account_root')
      }

      try {
        await createCommittedAccountSigner({
          committed,
          getAccountRoot: async () => {
            throw new Error(`root read exploded: ${secretSentinel}`)
          },
          getCurrentCommitment: () => currentState,
          getProvider: async () => webProvider,
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'root_unavailable')
      }

      try {
        await createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => {
            throw new Error(`commitment leaked ${secretSentinel}`)
          },
          getProvider: async () => webProvider,
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'stale_commitment')
      }

      try {
        await createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => {
            throw new Error(`provider leaked ${secretSentinel}`)
          },
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'provider_unavailable')
      }

      const failingDeriveWeb: WebAccountProofProvider = {
        ...webProvider,
        deriveKeypair: async () => {
          throw new Error(`derive leaked ${secretSentinel}`)
        },
      }
      try {
        await createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => failingDeriveWeb,
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'provider_failed')
      }

      const extractableKeyWeb: WebAccountProofProvider = {
        ...webProvider,
        deriveKeypair: async (seed) => {
          const kp = await webProvider.deriveKeypair(seed)
          return {
            ...kp,
            privateKey: { ...kp.privateKey, extractable: true },
          }
        },
      }
      try {
        await createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => currentState,
          getProvider: async () => extractableKeyWeb,
        })
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'provider_failed')
      }

      const { provider: baseNative } = await loadRealNativeProvider('ios')
      let failNativeSign = false
      const failingNative: NativeAccountProofProvider = {
        ...baseNative,
        sign: async (seed, input) => {
          if (failNativeSign) {
            throw new Error(`native sign leaked ${secretSentinel}`)
          }
          return baseNative.sign(seed, input)
        },
      }
      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => failingNative,
      })

      const throwingContext = Object.defineProperty(
        {
          operation: 'accounts/session/open',
          subjectId: committed.accountId,
          keyEpoch: committed.keyEpoch,
          keyGeneration: committed.keyGeneration,
          payloadBytes: utf8('{}'),
        },
        'operation',
        {
          enumerable: true,
          get() {
            throw new Error(`context getter leaked ${secretSentinel}`)
          },
        }
      )
      try {
        await signer.sign(throwingContext as PqProofContext)
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'invalid_context')
      }

      failNativeSign = true
      try {
        await signer.sign(
          accountProofContext('session/open', committed, utf8('{"a":1}'))
        )
        throw new Error('Expected failure')
      } catch (error) {
        assertSanitized(error, 'signing_failed')
      }

      const badSigLenNative: NativeAccountProofProvider = {
        ...baseNative,
        sign: async () => new Uint8Array(64),
      }
      const signerBadSig = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => badSigLenNative,
      })
      await expect(
        signerBadSig.sign(
          accountProofContext('session/open', committed, utf8('{"a":1}'))
        )
      ).rejects.toMatchObject({ code: 'signing_failed' })

      expect(classifyCommittedAccountSignerError(new Error('other'))).toBeNull()
      expect(consoleErrorSpy).not.toHaveBeenCalled()
      expect(consoleWarnSpy).not.toHaveBeenCalled()
      expect(consoleLogSpy).not.toHaveBeenCalled()
    })

    it('never mutates caller-owned sliced root buffers, wipes transient seed buffers before web signProof, and retains no plaintext root or seed', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0xb2)
      const backing = new Uint8Array(64).fill(0xcc)
      backing.set(accountRoot, 12)
      const slicedRoot = backing.subarray(12, 44)
      const backingBefore = toOwned(backing)

      let available = true
      const { provider, observedSeeds } =
        await loadRealNativeProvider('android')

      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => (available ? slicedRoot : null),
        getCurrentCommitment: () => currentState,
        getProvider: async () => provider,
      })

      expect(backing).toEqual(backingBefore)
      expect(observedSeeds.length).toBeGreaterThanOrEqual(1)
      for (const seedBuf of observedSeeds) {
        expect(seedBuf.every((byte) => byte === 0)).toBe(true)
      }

      observedSeeds.length = 0
      const [proofA, proofB] = await Promise.all([
        signer.sign(
          accountProofContext('session/open', committed, utf8('{"req":"a"}'))
        ),
        signer.sign(
          accountProofContext('backup/delete', committed, utf8('{"req":"b"}'))
        ),
      ])
      expect(backing).toEqual(backingBefore)
      expect(observedSeeds.length).toBeGreaterThanOrEqual(4)
      for (const seedBuf of observedSeeds) {
        expect(seedBuf.every((byte) => byte === 0)).toBe(true)
      }
      expect(
        await verifyProof(
          proofA,
          accountProofContext('session/open', committed, utf8('{"req":"a"}')),
          committed.publicKey
        )
      ).toMatchObject({ ok: true })
      expect(
        await verifyProof(
          proofB,
          accountProofContext('backup/delete', committed, utf8('{"req":"b"}')),
          committed.publicKey
        )
      ).toMatchObject({ ok: true })

      available = false
      await expect(
        signer.sign(
          accountProofContext('session/open', committed, utf8('{"req":"c"}'))
        )
      ).rejects.toMatchObject({ code: 'root_unavailable' })
      expect(backing).toEqual(backingBefore)

      const baseWeb = await loadRealWebProvider()
      let webSeedBuf: Uint8Array | null = null
      let webSeedWipedBeforeSign = false
      const observedWeb: WebAccountProofProvider = {
        ...baseWeb,
        deriveKeypair: async (seed) => {
          webSeedBuf = seed
          return baseWeb.deriveKeypair(seed)
        },
        signProof: async (context, signingKey) => {
          webSeedWipedBeforeSign =
            webSeedBuf !== null && webSeedBuf.every((byte) => byte === 0)
          return baseWeb.signProof(context, signingKey)
        },
      }
      const webSigner = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => slicedRoot,
        getCurrentCommitment: () => currentState,
        getProvider: async () => observedWeb,
      })
      expect(webSeedBuf).not.toBeNull()
      expect(webSeedBuf!.every((byte) => byte === 0)).toBe(true)

      webSeedBuf = null
      await webSigner.sign(
        accountProofContext('session/open', committed, utf8('{"web":true}'))
      )
      expect(webSeedWipedBeforeSign).toBe(true)
      expect(backing).toEqual(backingBefore)
    })
  })

  describe('live commitment guard, session/open retry binding, and backoff revalidation', () => {
    it('enforces pinned revision and full scope synchronously and blocks stale or cross-incarnation session/open retries', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0xc1)
      const other = await makeCommittedFixture(0xc2)
      const webProvider = await loadRealWebProvider()
      const secret = 'SECRET_COMMITMENT_STATE_7788'
      let current: CurrentCommittedAccountState | null = { ...currentState }
      let mode: 'state' | 'async' | 'throw' = 'state'

      const makeSigner = () =>
        createCommittedAccountSigner({
          committed,
          getAccountRoot: () => accountRoot,
          getCurrentCommitment: () => {
            if (mode === 'async') {
              return Promise.resolve(
                current
              ) as unknown as CurrentCommittedAccountState
            }
            if (mode === 'throw') {
              throw new Error(`store leaked ${secret}`)
            }
            return current
          },
          getProvider: async () => webProvider,
        })

      const signer = await makeSigner()
      expect(signer.assertCurrentCommitment()).toBeUndefined()

      const { options, requests, fetchImpl } = makeTransportFixture(
        accountRoot,
        signer
      )
      let saved: SignedRequest | undefined
      await sendSignedAccountOp(
        'session/open',
        { ticket: 'exact-retry' },
        options,
        {
          onSigned: (signed) => {
            saved = signed
          },
        }
      )
      expect(saved).toBeDefined()
      expect(Object.keys(saved!).sort()).toEqual([
        'accountId',
        'keyEpoch',
        'keyGeneration',
        'payload',
        'proof',
        'protocolVersion',
      ])

      await sendSignedAccountOp(
        'session/open',
        { ticket: 'exact-retry' },
        options,
        { signed: saved }
      )
      expect(requests[1]).toEqual(requests[0])

      const freshSameRefSigner = await makeSigner()
      await expect(
        sendSignedAccountOp(
          'session/open',
          { ticket: 'exact-retry' },
          { ...options, committedProof: freshSameRefSigner },
          { signed: saved }
        )
      ).rejects.toThrow(TypeError)

      current = {
        ...currentState,
        keyGeneration: currentState.keyGeneration + 1,
      }
      await expect(
        sendSignedAccountOp(
          'session/open',
          { ticket: 'exact-retry' },
          options,
          { signed: saved }
        )
      ).rejects.toMatchObject({ code: 'stale_commitment' })

      current = { ...currentState }
      await expect(
        sendSignedAccountOp(
          'session/open',
          { ticket: 'exact-retry' },
          options,
          { signed: saved }
        )
      ).rejects.toThrow(TypeError)

      let savedForTransitions: SignedRequest | undefined
      await sendSignedAccountOp(
        'session/open',
        { ticket: 'transitions' },
        options,
        {
          onSigned: (signed) => {
            savedForTransitions = signed
          },
        }
      )

      for (const nextState of [
        null,
        { ...currentState, publicKey: other.committed.publicKey },
        { ...currentState, revision: 2 },
      ]) {
        current = nextState
        expect(() => signer.assertCurrentCommitment()).toThrow(
          CommittedAccountSignerError
        )
      }

      current = { ...currentState, revision: 2 }
      await expect(
        sendSignedAccountOp(
          'session/open',
          { ticket: 'transitions' },
          options,
          { signed: savedForTransitions }
        )
      ).rejects.toMatchObject({ code: 'stale_commitment' })

      mode = 'async'
      await expect(
        sendSignedAccountOp('session/open', { ticket: 'async-guard' }, options)
      ).rejects.toMatchObject({ code: 'invalid_commitment_reader' })

      mode = 'throw'
      try {
        await sendSignedAccountOp(
          'session/open',
          { ticket: 'throw-guard' },
          options
        )
        throw new Error('Expected failure')
      } catch (error) {
        expect(error).toBeInstanceOf(CommittedAccountSignerError)
        expect(classifyCommittedAccountSignerError(error)).toBe(
          'stale_commitment'
        )
        expect((error as Error).cause).toBeUndefined()
        expect((error as Error).message).not.toContain(secret)
      }

      expect(fetchImpl).toHaveBeenCalledTimes(3)
    })

    it('blocks committed idempotent retry when commitment is revoked during backoff without v1 fallback', async () => {
      const { accountRoot, committed, currentState } =
        await makeCommittedFixture(0xc3)
      const webProvider = await loadRealWebProvider()
      let current: CurrentCommittedAccountState | null = { ...currentState }

      const signer = await createCommittedAccountSigner({
        committed,
        getAccountRoot: () => accountRoot,
        getCurrentCommitment: () => current,
        getProvider: async () => webProvider,
      })

      const { options, fetchImpl, requests } = makeTransportFixture(
        accountRoot,
        signer
      )
      vi.useFakeTimers()
      try {
        fetchImpl.mockImplementationOnce(async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)))
          return new Response(JSON.stringify({ ok: false }), {
            status: 503,
            headers: { 'retry-after': '1' },
          })
        })
        const pending = sendSignedAccountOp(
          'session/open',
          { ticket: 'revoked-backoff' },
          options,
          { idempotent: true }
        )
        const settled = pending.catch((error: unknown) => error)
        await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
        current = null
        await vi.advanceTimersByTimeAsync(1000)
        const error = await settled
        expect(error).toBeInstanceOf(CommittedAccountSignerError)
        expect(classifyCommittedAccountSignerError(error)).toBe(
          'stale_commitment'
        )
        expect(fetchImpl).toHaveBeenCalledTimes(1)
        expect(requests[0]).toMatchObject({
          protocolVersion: 2,
          accountId: committed.accountId,
        })
        expect(requests[0]).not.toHaveProperty('signature')
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
