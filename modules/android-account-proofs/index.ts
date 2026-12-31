import { Platform, requireOptionalNativeModule } from 'expo-modules-core'
import {
  AndroidAccountProofsError,
  codeFromNativeError,
  type AndroidAccountProofsErrorCode,
} from './errorCodes'

export const ANDROID_ACCOUNT_PROOFS_ALGORITHM = 'ML-DSA-65' as const
export const ANDROID_ACCOUNT_PROOFS_CONTEXT =
  'witness-work/pq-proof/v2' as const

export const ANDROID_ACCOUNT_PROOFS_SIZES = Object.freeze({
  seedBytes: 32,
  publicKeyBytes: 1952,
  signatureBytes: 3309,
  maxMessageBytes: 266_240,
})

const MIN_NATIVE_VERSION = 1

interface AndroidAccountProofsNative {
  androidAccountProofsVersion?: unknown
  isSupported?: unknown
  derivePublicKey?: unknown
  sign?: unknown
  verify?: unknown
}

interface ValidatedAndroidAccountProofsNative {
  androidAccountProofsVersion: number
  isSupported(): boolean
  derivePublicKey(seed: Uint8Array): Promise<Uint8Array>
  sign(seed: Uint8Array, message: Uint8Array): Promise<Uint8Array>
  verify(
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: Uint8Array
  ): Promise<boolean>
}

const native = requireOptionalNativeModule<AndroidAccountProofsNative>(
  'AndroidAccountProofs'
)

export { AndroidAccountProofsError, type AndroidAccountProofsErrorCode }

const validatedNative = (): ValidatedAndroidAccountProofsNative | null => {
  if (Platform.OS !== 'android' || !native || typeof native !== 'object') {
    return null
  }
  const version = native.androidAccountProofsVersion
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < MIN_NATIVE_VERSION
  ) {
    return null
  }
  if (
    typeof native.isSupported !== 'function' ||
    typeof native.derivePublicKey !== 'function' ||
    typeof native.sign !== 'function' ||
    typeof native.verify !== 'function'
  ) {
    return null
  }
  return native as ValidatedAndroidAccountProofsNative
}

export function isSupported(): boolean {
  const mod = validatedNative()
  if (!mod) return false
  try {
    return mod.isSupported() === true
  } catch {
    return false
  }
}

export function classifyError(
  error: unknown
): AndroidAccountProofsErrorCode | null {
  return error instanceof AndroidAccountProofsError ? error.code : null
}

const required = (): ValidatedAndroidAccountProofsNative => {
  const mod = validatedNative()
  if (!mod) {
    throw new AndroidAccountProofsError('unavailable')
  }
  let supported = false
  try {
    supported = mod.isSupported() === true
  } catch {
    supported = false
  }
  if (!supported) {
    throw new AndroidAccountProofsError('unavailable')
  }
  return mod
}

const isDetachedBuffer = (buffer: ArrayBufferLike): boolean =>
  'detached' in buffer && (buffer as ArrayBuffer).detached === true

const copyBoundedBytes = (
  value: unknown,
  minLength: number,
  maxLength: number
): Uint8Array => {
  if (!(value instanceof Uint8Array)) {
    throw new AndroidAccountProofsError('invalidArgument')
  }
  if (isDetachedBuffer(value.buffer)) {
    throw new AndroidAccountProofsError('invalidArgument')
  }
  const length = value.byteLength
  if (length < minLength || length > maxLength) {
    throw new AndroidAccountProofsError('invalidArgument')
  }
  const copy = new Uint8Array(length)
  try {
    copy.set(value)
  } catch {
    copy.fill(0)
    throw new AndroidAccountProofsError('invalidArgument')
  }
  return copy
}

const expectOutputBytes = (
  value: unknown,
  expectedLength: number
): Uint8Array => {
  if (
    !(value instanceof Uint8Array) ||
    isDetachedBuffer(value.buffer) ||
    value.byteLength !== expectedLength
  ) {
    throw new AndroidAccountProofsError('cryptoFailed')
  }
  return value
}

const invoke = async <T>(operation: () => Promise<T>): Promise<T> => {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof AndroidAccountProofsError) throw error
    throw new AndroidAccountProofsError(codeFromNativeError(error))
  }
}

export async function derivePublicKey(seed: Uint8Array): Promise<Uint8Array> {
  const mod = required()
  const seedCopy = copyBoundedBytes(
    seed,
    ANDROID_ACCOUNT_PROOFS_SIZES.seedBytes,
    ANDROID_ACCOUNT_PROOFS_SIZES.seedBytes
  )
  try {
    const publicKey = await invoke(() => mod.derivePublicKey(seedCopy))
    return expectOutputBytes(
      publicKey,
      ANDROID_ACCOUNT_PROOFS_SIZES.publicKeyBytes
    )
  } finally {
    seedCopy.fill(0)
  }
}

export async function sign(
  seed: Uint8Array,
  message: Uint8Array
): Promise<Uint8Array> {
  const mod = required()
  const messageCopy = copyBoundedBytes(
    message,
    0,
    ANDROID_ACCOUNT_PROOFS_SIZES.maxMessageBytes
  )
  const seedCopy = copyBoundedBytes(
    seed,
    ANDROID_ACCOUNT_PROOFS_SIZES.seedBytes,
    ANDROID_ACCOUNT_PROOFS_SIZES.seedBytes
  )
  try {
    const signature = await invoke(() => mod.sign(seedCopy, messageCopy))
    return expectOutputBytes(
      signature,
      ANDROID_ACCOUNT_PROOFS_SIZES.signatureBytes
    )
  } finally {
    seedCopy.fill(0)
  }
}

export async function verify(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array
): Promise<boolean> {
  const mod = required()
  const publicKeyCopy = copyBoundedBytes(
    publicKey,
    ANDROID_ACCOUNT_PROOFS_SIZES.publicKeyBytes,
    ANDROID_ACCOUNT_PROOFS_SIZES.publicKeyBytes
  )
  const messageCopy = copyBoundedBytes(
    message,
    0,
    ANDROID_ACCOUNT_PROOFS_SIZES.maxMessageBytes
  )
  const signatureCopy = copyBoundedBytes(
    signature,
    ANDROID_ACCOUNT_PROOFS_SIZES.signatureBytes,
    ANDROID_ACCOUNT_PROOFS_SIZES.signatureBytes
  )
  const valid = await invoke(() =>
    mod.verify(publicKeyCopy, messageCopy, signatureCopy)
  )
  if (typeof valid !== 'boolean') {
    throw new AndroidAccountProofsError('cryptoFailed')
  }
  return valid
}
