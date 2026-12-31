import {
  PqProofUnsupportedError,
  derivePqKeypairFromSeed,
  isPqProofSupported,
  signProof as sharedSignProof,
  verifyProof as sharedVerifyProof,
  type PqKeypair,
  type PqProof,
  type PqProofContext,
  type PqSigningKey,
  type PqVerifyProofResult,
} from '@shared/pq/proofs'
import {
  ACCOUNT_PROOF_PROVIDER_ALGORITHM,
  ACCOUNT_PROOF_PROVIDER_CONTEXT,
  ACCOUNT_PROOF_PROVIDER_SIZES,
  AccountProofProviderError,
  classifyAccountProofProviderError,
  isDetachedBuffer,
  isPlainObject,
  snapshotBoundedBytes,
  snapshotExactBytes,
  toOwnedBytes,
  validateWebReadiness,
  type AccountProofProvider,
  type AccountProofProviderErrorCode,
  type AccountProofProviderKind,
  type NativeAccountProofProvider,
  type NativeAccountProofProviderKind,
  type WebAccountProofProvider,
} from '@/lib/serverAccount/accountProofProviderShared'

export {
  ACCOUNT_PROOF_PROVIDER_ALGORITHM,
  ACCOUNT_PROOF_PROVIDER_CONTEXT,
  ACCOUNT_PROOF_PROVIDER_SIZES,
  AccountProofProviderError,
  classifyAccountProofProviderError,
  type AccountProofProvider,
  type AccountProofProviderErrorCode,
  type AccountProofProviderKind,
  type NativeAccountProofProvider,
  type NativeAccountProofProviderKind,
  type PqKeypair,
  type PqProof,
  type PqProofContext,
  type PqSigningKey,
  type PqVerifyProofResult,
  type WebAccountProofProvider,
}

const readRuntimeSubtle = (): unknown => {
  const host = globalThis as {
    readonly crypto?: { readonly subtle?: unknown }
  }
  return host.crypto?.subtle
}

const mapWebError = (error: unknown): AccountProofProviderError => {
  if (error instanceof AccountProofProviderError) return error
  if (error instanceof PqProofUnsupportedError) {
    return new AccountProofProviderError('unavailable')
  }
  if (error instanceof RangeError || error instanceof TypeError) {
    return new AccountProofProviderError('invalidArgument')
  }
  return new AccountProofProviderError('cryptoFailed')
}

const snapshotSignContext = (context: PqProofContext): PqProofContext => {
  if (!isPlainObject(context)) {
    throw new AccountProofProviderError('invalidArgument')
  }
  const payloadSnapshot = snapshotBoundedBytes(
    context.payloadBytes,
    ACCOUNT_PROOF_PROVIDER_SIZES.maxPayloadBytes
  )
  return {
    operation: context.operation,
    subjectId: context.subjectId,
    ...(context.peerId !== undefined ? { peerId: context.peerId } : {}),
    keyEpoch: context.keyEpoch,
    keyGeneration: context.keyGeneration,
    payloadBytes: payloadSnapshot,
  }
}

const buildWebProvider = (subtle: unknown): WebAccountProofProvider =>
  Object.freeze({
    kind: 'webcrypto',
    provider: 'webcrypto',
    algorithm: ACCOUNT_PROOF_PROVIDER_ALGORITHM,
    context: ACCOUNT_PROOF_PROVIDER_CONTEXT,
    deriveKeypair: async (seed: Uint8Array): Promise<PqKeypair> => {
      const seedSnapshot = snapshotExactBytes(
        seed,
        ACCOUNT_PROOF_PROVIDER_SIZES.seedBytes,
        'invalidSeed'
      )
      try {
        const keypair = await derivePqKeypairFromSeed(seedSnapshot, { subtle })
        if (
          keypair.privateKey.extractable !== false ||
          keypair.publicKeyBytes.byteLength !==
            ACCOUNT_PROOF_PROVIDER_SIZES.publicKeyBytes
        ) {
          throw new AccountProofProviderError('cryptoFailed')
        }
        return keypair
      } catch (error) {
        throw mapWebError(error)
      } finally {
        seedSnapshot.fill(0)
      }
    },
    signProof: async (
      context: PqProofContext,
      signingKey: PqSigningKey
    ): Promise<PqProof> => {
      const contextSnapshot = snapshotSignContext(context)
      if (!isPlainObject(signingKey)) {
        throw new AccountProofProviderError('invalidArgument')
      }
      if ('seed' in signingKey) {
        const seedSnapshot = snapshotExactBytes(
          signingKey.seed,
          ACCOUNT_PROOF_PROVIDER_SIZES.seedBytes,
          'invalidSeed'
        )
        try {
          return await sharedSignProof(
            contextSnapshot,
            { seed: seedSnapshot },
            { subtle }
          )
        } catch (error) {
          throw mapWebError(error)
        } finally {
          seedSnapshot.fill(0)
        }
      }
      const { publicKey, privateKey } = signingKey
      if (privateKey?.extractable !== false) {
        throw new AccountProofProviderError('invalidArgument')
      }
      try {
        return await sharedSignProof(
          contextSnapshot,
          { publicKey, privateKey },
          { subtle }
        )
      } catch (error) {
        throw mapWebError(error)
      }
    },
    verifyProof: async (
      proof: unknown,
      context: PqProofContext,
      trustedPublicKey: string | Uint8Array
    ): Promise<PqVerifyProofResult> => {
      let safeTrustedKey: string | Uint8Array = trustedPublicKey
      if (trustedPublicKey instanceof Uint8Array) {
        if (isDetachedBuffer(trustedPublicKey.buffer)) {
          safeTrustedKey = new Uint8Array(0)
        } else if (
          trustedPublicKey.byteLength ===
          ACCOUNT_PROOF_PROVIDER_SIZES.publicKeyBytes
        ) {
          try {
            safeTrustedKey = toOwnedBytes(trustedPublicKey)
          } catch {
            safeTrustedKey = new Uint8Array(0)
          }
        }
      }
      let safeContext: PqProofContext = context
      if (
        isPlainObject(context) &&
        context.payloadBytes instanceof Uint8Array
      ) {
        if (isDetachedBuffer(context.payloadBytes.buffer)) {
          safeContext = {
            ...(context as PqProofContext),
            payloadBytes: null as unknown as Uint8Array,
          }
        } else if (
          context.payloadBytes.byteLength <=
          ACCOUNT_PROOF_PROVIDER_SIZES.maxPayloadBytes
        ) {
          try {
            safeContext = {
              ...(context as PqProofContext),
              payloadBytes: toOwnedBytes(context.payloadBytes),
            }
          } catch {
            safeContext = {
              ...(context as PqProofContext),
              payloadBytes: null as unknown as Uint8Array,
            }
          }
        }
      }
      try {
        return await sharedVerifyProof(proof, safeContext, safeTrustedKey, {
          subtle,
        })
      } catch {
        return { ok: false, reason: 'verification_failed' }
      }
    },
  })

async function resolveWebProvider(): Promise<AccountProofProvider | null> {
  try {
    const subtle = readRuntimeSubtle()
    if (!subtle || !(await isPqProofSupported({ subtle }))) {
      return null
    }
    const candidate = buildWebProvider(subtle)
    return (await validateWebReadiness(candidate)) ? candidate : null
  } catch {
    return null
  }
}

let cachedProviderPromise: Promise<AccountProofProvider | null> | null = null

export function getAccountProofProvider(): Promise<AccountProofProvider | null> {
  if (cachedProviderPromise === null) {
    cachedProviderPromise = resolveWebProvider()
  }
  return cachedProviderPromise
}
