import { Platform } from 'react-native'
import * as IosAccountProofs from '../../../modules/account-proofs'
import * as AndroidAccountProofs from '../../../modules/android-account-proofs'
import {
  ACCOUNT_PROOF_PROVIDER_ALGORITHM,
  ACCOUNT_PROOF_PROVIDER_CONTEXT,
  ACCOUNT_PROOF_PROVIDER_SIZES,
  AccountProofProviderError,
  classifyAccountProofProviderError,
  expectOutputBytes,
  snapshotBoundedBytes,
  snapshotExactBytes,
  validateNativeReadiness,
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

const mapIosError = (error: unknown): AccountProofProviderError => {
  if (error instanceof AccountProofProviderError) return error
  const code = IosAccountProofs.classifyError(error)
  if (
    code === 'unavailable' ||
    code === 'invalidSeed' ||
    code === 'invalidPublicKey' ||
    code === 'invalidSignature' ||
    code === 'inputTooLarge' ||
    code === 'invalidArgument'
  ) {
    return new AccountProofProviderError(code)
  }
  return new AccountProofProviderError('cryptoFailed')
}

const mapAndroidError = (error: unknown): AccountProofProviderError => {
  if (error instanceof AccountProofProviderError) return error
  const code = AndroidAccountProofs.classifyError(error)
  if (code === 'unavailable' || code === 'invalidArgument') {
    return new AccountProofProviderError(code)
  }
  return new AccountProofProviderError('cryptoFailed')
}

const buildNativeProvider = (
  provider: NativeAccountProofProviderKind,
  ops: {
    readonly publicKey: (seed: Uint8Array) => Promise<Uint8Array>
    readonly sign: (
      seed: Uint8Array,
      signingInput: Uint8Array
    ) => Promise<Uint8Array>
    readonly verify: (
      publicKey: Uint8Array,
      signingInput: Uint8Array,
      signature: Uint8Array
    ) => Promise<boolean>
    readonly mapError: (error: unknown) => AccountProofProviderError
  }
): NativeAccountProofProvider =>
  Object.freeze({
    kind: 'native',
    provider,
    algorithm: ACCOUNT_PROOF_PROVIDER_ALGORITHM,
    context: ACCOUNT_PROOF_PROVIDER_CONTEXT,
    publicKey: async (seed: Uint8Array): Promise<Uint8Array<ArrayBuffer>> => {
      const seedSnapshot = snapshotExactBytes(
        seed,
        ACCOUNT_PROOF_PROVIDER_SIZES.seedBytes,
        'invalidSeed'
      )
      try {
        const raw = await ops.publicKey(seedSnapshot)
        return expectOutputBytes(
          raw,
          ACCOUNT_PROOF_PROVIDER_SIZES.publicKeyBytes
        )
      } catch (error) {
        throw ops.mapError(error)
      } finally {
        seedSnapshot.fill(0)
      }
    },
    sign: async (
      seed: Uint8Array,
      signingInput: Uint8Array
    ): Promise<Uint8Array<ArrayBuffer>> => {
      const inputSnapshot = snapshotBoundedBytes(
        signingInput,
        ACCOUNT_PROOF_PROVIDER_SIZES.maxSigningInputBytes
      )
      const seedSnapshot = snapshotExactBytes(
        seed,
        ACCOUNT_PROOF_PROVIDER_SIZES.seedBytes,
        'invalidSeed'
      )
      try {
        const raw = await ops.sign(seedSnapshot, inputSnapshot)
        return expectOutputBytes(
          raw,
          ACCOUNT_PROOF_PROVIDER_SIZES.signatureBytes
        )
      } catch (error) {
        throw ops.mapError(error)
      } finally {
        seedSnapshot.fill(0)
      }
    },
    verify: async (
      publicKeyBytes: Uint8Array,
      signingInput: Uint8Array,
      signature: Uint8Array
    ): Promise<boolean> => {
      const publicKeySnapshot = snapshotExactBytes(
        publicKeyBytes,
        ACCOUNT_PROOF_PROVIDER_SIZES.publicKeyBytes,
        'invalidPublicKey'
      )
      const inputSnapshot = snapshotBoundedBytes(
        signingInput,
        ACCOUNT_PROOF_PROVIDER_SIZES.maxSigningInputBytes
      )
      const signatureSnapshot = snapshotExactBytes(
        signature,
        ACCOUNT_PROOF_PROVIDER_SIZES.signatureBytes,
        'invalidSignature'
      )
      try {
        const valid = await ops.verify(
          publicKeySnapshot,
          inputSnapshot,
          signatureSnapshot
        )
        if (typeof valid !== 'boolean') {
          throw new AccountProofProviderError('cryptoFailed')
        }
        return valid
      } catch (error) {
        throw ops.mapError(error)
      }
    },
  })

async function resolveNativeProvider(): Promise<AccountProofProvider | null> {
  try {
    if (Platform.OS === 'ios') {
      const capability = await IosAccountProofs.getCapability()
      if (
        !capability.available ||
        capability.provider !== 'apple-cryptokit' ||
        capability.algorithm !== ACCOUNT_PROOF_PROVIDER_ALGORITHM ||
        capability.context !== ACCOUNT_PROOF_PROVIDER_CONTEXT
      ) {
        return null
      }
      const candidate = buildNativeProvider('apple-cryptokit', {
        publicKey: IosAccountProofs.publicKey,
        sign: IosAccountProofs.sign,
        verify: IosAccountProofs.verify,
        mapError: mapIosError,
      })
      return (await validateNativeReadiness(candidate)) ? candidate : null
    }
    if (Platform.OS === 'android') {
      if (
        AndroidAccountProofs.ANDROID_ACCOUNT_PROOFS_ALGORITHM !==
          ACCOUNT_PROOF_PROVIDER_ALGORITHM ||
        AndroidAccountProofs.ANDROID_ACCOUNT_PROOFS_CONTEXT !==
          ACCOUNT_PROOF_PROVIDER_CONTEXT ||
        !AndroidAccountProofs.isSupported()
      ) {
        return null
      }
      const candidate = buildNativeProvider('android-bouncycastle', {
        publicKey: AndroidAccountProofs.derivePublicKey,
        sign: AndroidAccountProofs.sign,
        verify: AndroidAccountProofs.verify,
        mapError: mapAndroidError,
      })
      return (await validateNativeReadiness(candidate)) ? candidate : null
    }
    return null
  } catch {
    return null
  }
}

let cachedProviderPromise: Promise<AccountProofProvider | null> | null = null

export function getAccountProofProvider(): Promise<AccountProofProvider | null> {
  if (cachedProviderPromise === null) {
    cachedProviderPromise = resolveNativeProvider()
  }
  return cachedProviderPromise
}
