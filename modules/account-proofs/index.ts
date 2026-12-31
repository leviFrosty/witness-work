import { Platform, requireOptionalNativeModule } from 'expo-modules-core'
import {
  AccountProofsError,
  codeFromNativeError,
  type AccountProofsErrorCode,
} from './errorCodes'

export const ACCOUNT_PROOFS_ALGORITHM = 'ML-DSA-65' as const
export const ACCOUNT_PROOFS_ML_DSA_CONTEXT = 'witness-work/pq-proof/v2' as const

export const ACCOUNT_PROOFS_SIZES = Object.freeze({
  seedBytes: 32,
  publicKeyBytes: 1952,
  signatureBytes: 3309,
  maxSigningInputBytes: 256 * 1024 + 512,
})

export type AccountProofsUnavailableReason =
  | 'unsupported_platform'
  | 'missing_bridge'
  | 'unsupported_os'

export type AccountProofsCapability =
  | {
      readonly available: true
      readonly provider: 'apple-cryptokit'
      readonly algorithm: typeof ACCOUNT_PROOFS_ALGORITHM
      readonly context: typeof ACCOUNT_PROOFS_ML_DSA_CONTEXT
    }
  | {
      readonly available: false
      readonly reason: AccountProofsUnavailableReason
    }

interface AccountProofsNative {
  accountProofsVersion?: number
  isAvailable(): Promise<boolean>
  publicKey(seed: Uint8Array): Promise<Uint8Array>
  sign(seed: Uint8Array, signingInput: Uint8Array): Promise<Uint8Array>
  verify(
    publicKey: Uint8Array,
    signingInput: Uint8Array,
    signature: Uint8Array
  ): Promise<boolean>
}

type ByteSnapshot =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly code: AccountProofsErrorCode }

const native = requireOptionalNativeModule<AccountProofsNative>('AccountProofs')

export { AccountProofsError, type AccountProofsErrorCode }

export function classifyError(error: unknown): AccountProofsErrorCode | null {
  return error instanceof AccountProofsError ? error.code : null
}

const hasBridge = (
  candidate: AccountProofsNative | null
): candidate is AccountProofsNative =>
  candidate !== null &&
  (candidate.accountProofsVersion ?? 0) >= 1 &&
  typeof candidate.isAvailable === 'function' &&
  typeof candidate.publicKey === 'function' &&
  typeof candidate.sign === 'function' &&
  typeof candidate.verify === 'function'

const toOwnedBytes = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

const snapshotBytes = (value: Uint8Array): ByteSnapshot => {
  try {
    return { ok: true, bytes: toOwnedBytes(value) }
  } catch {
    return { ok: false, code: 'invalidArgument' }
  }
}

const snapshotExactBytes = (
  value: unknown,
  expectedBytes: number,
  lengthError: AccountProofsErrorCode
): ByteSnapshot => {
  if (!(value instanceof Uint8Array)) {
    return { ok: false, code: 'invalidArgument' }
  }
  if (value.byteLength !== expectedBytes) {
    return { ok: false, code: lengthError }
  }
  return snapshotBytes(value)
}

const snapshotBoundedBytes = (
  value: unknown,
  maxBytes: number
): ByteSnapshot => {
  if (!(value instanceof Uint8Array)) {
    return { ok: false, code: 'invalidArgument' }
  }
  if (value.byteLength > maxBytes) {
    return { ok: false, code: 'inputTooLarge' }
  }
  return snapshotBytes(value)
}

const expectOutputBytes = (
  value: unknown,
  expectedBytes: number
): Uint8Array<ArrayBuffer> => {
  if (!(value instanceof Uint8Array) || value.byteLength !== expectedBytes) {
    throw new AccountProofsError('cryptoFailed')
  }
  return toOwnedBytes(value)
}

const requireBridgeSync = (): AccountProofsNative => {
  if (Platform.OS !== 'ios' || !hasBridge(native)) {
    throw new AccountProofsError('unavailable')
  }
  return native
}

const assertNativeAvailable = async (
  bridge: AccountProofsNative
): Promise<void> => {
  let supported: boolean
  try {
    supported = (await bridge.isAvailable()) === true
  } catch {
    throw new AccountProofsError('unavailable')
  }
  if (!supported) {
    throw new AccountProofsError('unavailable')
  }
}

const invoke = async <T>(operation: () => Promise<T>): Promise<T> => {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof AccountProofsError) throw error
    throw new AccountProofsError(codeFromNativeError(error))
  }
}

export async function getCapability(): Promise<AccountProofsCapability> {
  if (Platform.OS !== 'ios') {
    return { available: false, reason: 'unsupported_platform' }
  }
  if (!hasBridge(native)) {
    return { available: false, reason: 'missing_bridge' }
  }
  try {
    const supported = await native.isAvailable()
    if (supported !== true) {
      return { available: false, reason: 'unsupported_os' }
    }
    return {
      available: true,
      provider: 'apple-cryptokit',
      algorithm: ACCOUNT_PROOFS_ALGORITHM,
      context: ACCOUNT_PROOFS_ML_DSA_CONTEXT,
    }
  } catch {
    return { available: false, reason: 'missing_bridge' }
  }
}

export async function isAvailable(): Promise<boolean> {
  return (await getCapability()).available
}

export async function publicKey(
  seed: Uint8Array
): Promise<Uint8Array<ArrayBuffer>> {
  const bridge = requireBridgeSync()
  const seedSnapshot = snapshotExactBytes(
    seed,
    ACCOUNT_PROOFS_SIZES.seedBytes,
    'invalidSeed'
  )
  try {
    await assertNativeAvailable(bridge)
    if (!seedSnapshot.ok) {
      throw new AccountProofsError(seedSnapshot.code)
    }
    const raw = await invoke(() => bridge.publicKey(seedSnapshot.bytes))
    return expectOutputBytes(raw, ACCOUNT_PROOFS_SIZES.publicKeyBytes)
  } finally {
    if (seedSnapshot.ok) {
      seedSnapshot.bytes.fill(0)
    }
  }
}

export async function sign(
  seed: Uint8Array,
  signingInput: Uint8Array
): Promise<Uint8Array<ArrayBuffer>> {
  const bridge = requireBridgeSync()
  const seedSnapshot = snapshotExactBytes(
    seed,
    ACCOUNT_PROOFS_SIZES.seedBytes,
    'invalidSeed'
  )
  try {
    const inputSnapshot = snapshotBoundedBytes(
      signingInput,
      ACCOUNT_PROOFS_SIZES.maxSigningInputBytes
    )
    await assertNativeAvailable(bridge)
    if (!seedSnapshot.ok) {
      throw new AccountProofsError(seedSnapshot.code)
    }
    if (!inputSnapshot.ok) {
      throw new AccountProofsError(inputSnapshot.code)
    }
    const raw = await invoke(() =>
      bridge.sign(seedSnapshot.bytes, inputSnapshot.bytes)
    )
    return expectOutputBytes(raw, ACCOUNT_PROOFS_SIZES.signatureBytes)
  } finally {
    if (seedSnapshot.ok) {
      seedSnapshot.bytes.fill(0)
    }
  }
}

export async function verify(
  publicKeyBytes: Uint8Array,
  signingInput: Uint8Array,
  signature: Uint8Array
): Promise<boolean> {
  const bridge = requireBridgeSync()
  const publicKeySnapshot = snapshotExactBytes(
    publicKeyBytes,
    ACCOUNT_PROOFS_SIZES.publicKeyBytes,
    'invalidPublicKey'
  )
  const inputSnapshot = snapshotBoundedBytes(
    signingInput,
    ACCOUNT_PROOFS_SIZES.maxSigningInputBytes
  )
  const signatureSnapshot = snapshotExactBytes(
    signature,
    ACCOUNT_PROOFS_SIZES.signatureBytes,
    'invalidSignature'
  )
  await assertNativeAvailable(bridge)
  if (!publicKeySnapshot.ok) {
    throw new AccountProofsError(publicKeySnapshot.code)
  }
  if (!inputSnapshot.ok) {
    throw new AccountProofsError(inputSnapshot.code)
  }
  if (!signatureSnapshot.ok) {
    throw new AccountProofsError(signatureSnapshot.code)
  }
  const result = await invoke(() =>
    bridge.verify(
      publicKeySnapshot.bytes,
      inputSnapshot.bytes,
      signatureSnapshot.bytes
    )
  )
  if (typeof result !== 'boolean') {
    throw new AccountProofsError('cryptoFailed')
  }
  return result
}
