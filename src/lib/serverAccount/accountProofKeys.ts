import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import {
  PQ_PROOF_LIMITS,
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  PqProofUnsupportedError,
  decodeStrictBase64Url,
  derivePqKeypairFromSeed,
  encodeBase64Url,
  encodeProofSigningInput,
  parseProof,
  signProof,
  type PqProof,
  type PqProofContext,
  type PqProofProviderOptions,
} from '@shared/pq/proofs'

export const ACCOUNT_PROOF_KEY_LABEL = 'ww-account/v2/ml-dsa-65/sign' as const

export const ACCOUNT_PROOF_KEY_SIZES = Object.freeze({
  accountRootBytes: 32,
  accountIdBytes: 16,
  accountIdB64uLength: 22,
  kdfInfoBytes: 61,
  seedBytes: PQ_PROOF_SIZES.seedBytes,
  publicKeyBytes: PQ_PROOF_SIZES.publicKeyBytes,
  signatureBytes: PQ_PROOF_SIZES.signatureBytes,
  publicKeyB64uLength: PQ_PROOF_SIZES.publicKeyB64uLength,
  signatureB64uLength: PQ_PROOF_SIZES.signatureB64uLength,
})

export const ACCOUNT_PROOF_KEY_LIMITS = Object.freeze({
  minKeyEpoch: 0,
  maxKeyEpoch: PQ_PROOF_LIMITS.maxKeyEpoch,
  minKeyGeneration: 1,
  maxKeyGeneration: PQ_PROOF_LIMITS.maxKeyGeneration,
  maxPayloadBytes: PQ_PROOF_LIMITS.maxPayloadBytes,
})

export type AccountProofKeyScope = {
  accountId: string
  keyEpoch: number
  keyGeneration: number
}

export type NativeAccountProofProvider = {
  publicKey: (
    seed: Uint8Array<ArrayBuffer>
  ) => Promise<Uint8Array | string> | Uint8Array | string
  sign: (
    seed: Uint8Array<ArrayBuffer>,
    signingInput: Uint8Array<ArrayBuffer>
  ) => Promise<Uint8Array | string> | Uint8Array | string
}

export type AccountProofKeyOptions = {
  native?: NativeAccountProofProvider
  subtle?: unknown
}

export type AccountProofKeyErrorCode =
  | 'invalid_account_root'
  | 'invalid_scope'
  | 'invalid_account_id'
  | 'invalid_key_epoch'
  | 'invalid_key_generation'
  | 'invalid_context'
  | 'payload_too_large'
  | 'context_mismatch'
  | 'invalid_provider'
  | 'provider_unavailable'
  | 'provider_failed'
  | 'invalid_provider_output'

export class AccountProofKeyError extends Error {
  readonly code: AccountProofKeyErrorCode

  constructor(code: AccountProofKeyErrorCode, message: string) {
    super(message)
    this.name = 'AccountProofKeyError'
    this.code = code
  }
}

type ValidatedScope = {
  accountId: string
  accountIdBytes: Uint8Array<ArrayBuffer>
  keyEpoch: number
  keyGeneration: number
}

type ResolvedNativeProvider = {
  target: NativeAccountProofProvider
  publicKey: NativeAccountProofProvider['publicKey']
  sign: NativeAccountProofProvider['sign']
}

type ResolvedProvider =
  | { kind: 'native'; native: ResolvedNativeProvider }
  | { kind: 'webcrypto'; webCryptoOptions?: PqProofProviderOptions }

function encodeAscii(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i)
  }
  return out
}

const LABEL_BYTES = encodeAscii(ACCOUNT_PROOF_KEY_LABEL)
const EMPTY_SALT = new Uint8Array(0)

function toOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.byteLength)
  out.set(bytes)
  return out
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function writeUint64Be(out: Uint8Array, offset: number, value: number): number {
  const hi = Math.floor(value / 0x100000000)
  const lo = value >>> 0
  out[offset] = (hi >>> 24) & 0xff
  out[offset + 1] = (hi >>> 16) & 0xff
  out[offset + 2] = (hi >>> 8) & 0xff
  out[offset + 3] = hi & 0xff
  out[offset + 4] = (lo >>> 24) & 0xff
  out[offset + 5] = (lo >>> 16) & 0xff
  out[offset + 6] = (lo >>> 8) & 0xff
  out[offset + 7] = lo & 0xff
  return offset + 8
}

function snapshotAccountRoot(accountRoot: unknown): Uint8Array<ArrayBuffer> {
  if (!(accountRoot instanceof Uint8Array)) {
    throw new AccountProofKeyError(
      'invalid_account_root',
      'Account root must be a 32-byte Uint8Array'
    )
  }
  if (accountRoot.byteLength !== ACCOUNT_PROOF_KEY_SIZES.accountRootBytes) {
    throw new AccountProofKeyError(
      'invalid_account_root',
      `Account root must be ${ACCOUNT_PROOF_KEY_SIZES.accountRootBytes} bytes`
    )
  }
  return toOwnedBytes(accountRoot)
}

function validateScope(scope: unknown): ValidatedScope {
  if (!isPlainObject(scope)) {
    throw new AccountProofKeyError(
      'invalid_scope',
      'Account proof key scope must be a plain object'
    )
  }
  const { accountId, keyEpoch, keyGeneration } = scope
  if (
    typeof accountId !== 'string' ||
    accountId.length !== ACCOUNT_PROOF_KEY_SIZES.accountIdB64uLength
  ) {
    throw new AccountProofKeyError(
      'invalid_account_id',
      'Account ID must be a canonical 16-byte base64url string'
    )
  }
  const accountIdBytes = decodeStrictBase64Url(
    accountId,
    ACCOUNT_PROOF_KEY_SIZES.accountIdBytes
  )
  if (!accountIdBytes) {
    throw new AccountProofKeyError(
      'invalid_account_id',
      'Account ID must be a canonical 16-byte base64url string'
    )
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < ACCOUNT_PROOF_KEY_LIMITS.minKeyEpoch ||
    keyEpoch > ACCOUNT_PROOF_KEY_LIMITS.maxKeyEpoch
  ) {
    throw new AccountProofKeyError(
      'invalid_key_epoch',
      'Key epoch must be a safe nonnegative integer'
    )
  }
  if (
    typeof keyGeneration !== 'number' ||
    !Number.isSafeInteger(keyGeneration) ||
    keyGeneration < ACCOUNT_PROOF_KEY_LIMITS.minKeyGeneration ||
    keyGeneration > ACCOUNT_PROOF_KEY_LIMITS.maxKeyGeneration
  ) {
    throw new AccountProofKeyError(
      'invalid_key_generation',
      'Key generation must be a safe positive integer'
    )
  }
  return {
    accountId,
    accountIdBytes,
    keyEpoch: keyEpoch === 0 ? 0 : keyEpoch,
    keyGeneration,
  }
}

function encodeValidatedKdfInfo(
  scope: ValidatedScope
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(ACCOUNT_PROOF_KEY_SIZES.kdfInfoBytes)
  let offset = 0
  out.set(LABEL_BYTES, offset)
  offset += LABEL_BYTES.byteLength
  out[offset++] = 0x00
  out.set(scope.accountIdBytes, offset)
  offset += ACCOUNT_PROOF_KEY_SIZES.accountIdBytes
  offset = writeUint64Be(out, offset, scope.keyEpoch)
  writeUint64Be(out, offset, scope.keyGeneration)
  return out
}

export function encodeAccountProofKdfInfo(
  scope: AccountProofKeyScope
): Uint8Array<ArrayBuffer> {
  return encodeValidatedKdfInfo(validateScope(scope))
}

function resolveProvider(options: unknown): ResolvedProvider {
  if (options === undefined) {
    return { kind: 'webcrypto' }
  }
  if (!isPlainObject(options)) {
    throw new AccountProofKeyError(
      'invalid_provider',
      'Account proof options must be a plain object'
    )
  }
  const hasNative = hasOwn(options, 'native')
  const hasSubtle = hasOwn(options, 'subtle')
  if (hasNative) {
    if (hasSubtle) {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Specify either a native provider or WebCrypto subtle, not both'
      )
    }
    const candidate = options.native
    if (candidate === undefined) {
      throw new AccountProofKeyError(
        'provider_unavailable',
        'Native account proof provider is unavailable'
      )
    }
    if (candidate === null || typeof candidate !== 'object') {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Native account proof provider must be an object'
      )
    }
    const target = candidate as NativeAccountProofProvider
    const { publicKey, sign } = target
    if (typeof publicKey !== 'function' || typeof sign !== 'function') {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Native account proof provider must define publicKey and sign functions'
      )
    }
    return { kind: 'native', native: { target, publicKey, sign } }
  }

  return hasSubtle
    ? { kind: 'webcrypto', webCryptoOptions: { subtle: options.subtle } }
    : { kind: 'webcrypto' }
}

function snapshotAndValidateContext(
  context: unknown,
  scope: ValidatedScope
): {
  context: PqProofContext
  signingInput: Uint8Array<ArrayBuffer>
} {
  if (!isPlainObject(context)) {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context must be a plain object'
    )
  }
  const {
    operation,
    subjectId,
    peerId,
    keyEpoch,
    keyGeneration,
    payloadBytes,
  } = context

  if (typeof operation !== 'string' || operation.length === 0) {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context operation must be a non-empty string'
    )
  }
  if (typeof subjectId !== 'string' || subjectId.length === 0) {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context subjectId must be a non-empty string'
    )
  }
  if (
    peerId !== undefined &&
    (typeof peerId !== 'string' || peerId.length === 0)
  ) {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context peerId must be a non-empty string when provided'
    )
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < ACCOUNT_PROOF_KEY_LIMITS.minKeyEpoch ||
    keyEpoch > ACCOUNT_PROOF_KEY_LIMITS.maxKeyEpoch
  ) {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context keyEpoch must be a safe nonnegative integer'
    )
  }
  if (
    typeof keyGeneration !== 'number' ||
    !Number.isSafeInteger(keyGeneration) ||
    keyGeneration < 0 ||
    keyGeneration > ACCOUNT_PROOF_KEY_LIMITS.maxKeyGeneration
  ) {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context keyGeneration must be a safe nonnegative integer'
    )
  }
  if (!(payloadBytes instanceof Uint8Array)) {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context payloadBytes must be a Uint8Array'
    )
  }
  if (payloadBytes.byteLength > ACCOUNT_PROOF_KEY_LIMITS.maxPayloadBytes) {
    throw new AccountProofKeyError(
      'payload_too_large',
      `Proof context payloadBytes exceeds ${ACCOUNT_PROOF_KEY_LIMITS.maxPayloadBytes} bytes`
    )
  }

  const normalizedEpoch = keyEpoch === 0 ? 0 : keyEpoch
  const normalizedGeneration = keyGeneration === 0 ? 0 : keyGeneration
  if (
    subjectId !== scope.accountId ||
    normalizedEpoch !== scope.keyEpoch ||
    normalizedGeneration !== scope.keyGeneration
  ) {
    throw new AccountProofKeyError(
      'context_mismatch',
      'Proof context must match the accountId, keyEpoch, and keyGeneration scope'
    )
  }

  try {
    const snapshot: PqProofContext = {
      operation,
      subjectId,
      ...(peerId !== undefined ? { peerId } : {}),
      keyEpoch: normalizedEpoch,
      keyGeneration: normalizedGeneration,
      payloadBytes: toOwnedBytes(payloadBytes),
    }
    return {
      context: snapshot,
      signingInput: encodeProofSigningInput(snapshot),
    }
  } catch {
    throw new AccountProofKeyError(
      'invalid_context',
      'Proof context failed canonical signing input validation'
    )
  }
}

function deriveSeedFromRootSnapshot(
  rootCopy: Uint8Array<ArrayBuffer>,
  scope: ValidatedScope
): Uint8Array<ArrayBuffer> {
  const kdfInfo = encodeValidatedKdfInfo(scope)
  const raw = hkdf(
    sha256,
    rootCopy,
    EMPTY_SALT,
    kdfInfo,
    ACCOUNT_PROOF_KEY_SIZES.seedBytes
  )
  const seed = new Uint8Array(ACCOUNT_PROOF_KEY_SIZES.seedBytes)
  try {
    seed.set(raw)
    return seed
  } finally {
    raw.fill(0)
  }
}

function normalizeCanonicalB64uOutput(
  value: unknown,
  expectedBytes: number,
  expectedB64uLength: number,
  label: string
): string {
  if (value instanceof Uint8Array) {
    if (value.byteLength !== expectedBytes) {
      throw new AccountProofKeyError(
        'invalid_provider_output',
        `Proof provider returned ${label} with invalid byte length`
      )
    }
    return encodeBase64Url(value)
  }
  if (typeof value === 'string') {
    if (
      value.length !== expectedB64uLength ||
      !decodeStrictBase64Url(value, expectedBytes)
    ) {
      throw new AccountProofKeyError(
        'invalid_provider_output',
        `Proof provider returned malformed canonical base64url ${label}`
      )
    }
    return value
  }
  throw new AccountProofKeyError(
    'invalid_provider_output',
    `Proof provider returned invalid ${label} type`
  )
}

function rethrowProviderFailure(error: unknown, operation: string): never {
  if (error instanceof AccountProofKeyError) {
    throw error
  }
  if (
    error instanceof PqProofUnsupportedError ||
    (error instanceof Error && 'code' in error && error.code === 'unavailable')
  ) {
    throw new AccountProofKeyError(
      'provider_unavailable',
      'ML-DSA-65 proof provider is unavailable'
    )
  }
  throw new AccountProofKeyError(
    'provider_failed',
    `ML-DSA-65 proof provider failed during ${operation}`
  )
}

async function invokeNativePublicKey(
  native: ResolvedNativeProvider,
  seed: Uint8Array<ArrayBuffer>
): Promise<string> {
  const seedCopy = toOwnedBytes(seed)
  try {
    const rawPublicKey = await native.publicKey.call(native.target, seedCopy)
    return normalizeCanonicalB64uOutput(
      rawPublicKey,
      ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes,
      ACCOUNT_PROOF_KEY_SIZES.publicKeyB64uLength,
      'publicKey'
    )
  } catch (error) {
    rethrowProviderFailure(error, 'public key derivation')
  } finally {
    seedCopy.fill(0)
  }
}

async function invokeNativeSign(
  native: ResolvedNativeProvider,
  seed: Uint8Array<ArrayBuffer>,
  signingInput: Uint8Array<ArrayBuffer>
): Promise<string> {
  const seedCopy = toOwnedBytes(seed)
  const inputCopy = toOwnedBytes(signingInput)
  try {
    const rawSignature = await native.sign.call(
      native.target,
      seedCopy,
      inputCopy
    )
    return normalizeCanonicalB64uOutput(
      rawSignature,
      ACCOUNT_PROOF_KEY_SIZES.signatureBytes,
      ACCOUNT_PROOF_KEY_SIZES.signatureB64uLength,
      'signature'
    )
  } catch (error) {
    rethrowProviderFailure(error, 'signing')
  } finally {
    seedCopy.fill(0)
  }
}

export async function deriveAccountProofPublicKey(
  accountRoot: Uint8Array,
  scope: AccountProofKeyScope,
  options?: AccountProofKeyOptions
): Promise<string> {
  const rootCopy = snapshotAccountRoot(accountRoot)
  let seed: Uint8Array<ArrayBuffer>
  let provider: ResolvedProvider
  try {
    const validatedScope = validateScope(scope)
    provider = resolveProvider(options)
    seed = deriveSeedFromRootSnapshot(rootCopy, validatedScope)
  } finally {
    rootCopy.fill(0)
  }

  try {
    if (provider.kind === 'native') {
      return await invokeNativePublicKey(provider.native, seed)
    }
    try {
      const keypair = await derivePqKeypairFromSeed(
        seed,
        provider.webCryptoOptions
      )
      return normalizeCanonicalB64uOutput(
        keypair.publicKey,
        ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes,
        ACCOUNT_PROOF_KEY_SIZES.publicKeyB64uLength,
        'publicKey'
      )
    } catch (error) {
      rethrowProviderFailure(error, 'public key derivation')
    }
  } finally {
    seed.fill(0)
  }
}

export async function signAccountProof(
  accountRoot: Uint8Array,
  scope: AccountProofKeyScope,
  context: PqProofContext,
  options?: AccountProofKeyOptions
): Promise<PqProof> {
  const rootCopy = snapshotAccountRoot(accountRoot)
  let seed: Uint8Array<ArrayBuffer>
  let provider: ResolvedProvider
  let snapshottedContext: PqProofContext
  let signingInput: Uint8Array<ArrayBuffer>
  try {
    const validatedScope = validateScope(scope)
    provider = resolveProvider(options)
    const validatedContext = snapshotAndValidateContext(context, validatedScope)
    snapshottedContext = validatedContext.context
    signingInput = validatedContext.signingInput
    seed = deriveSeedFromRootSnapshot(rootCopy, validatedScope)
  } finally {
    rootCopy.fill(0)
  }

  try {
    if (provider.kind === 'native') {
      const publicKey = await invokeNativePublicKey(provider.native, seed)
      const signature = await invokeNativeSign(
        provider.native,
        seed,
        signingInput
      )
      const parsed = parseProof({
        protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
        publicKey,
        signature,
      })
      if (!parsed.ok) {
        throw new AccountProofKeyError(
          'invalid_provider_output',
          'Native provider produced a malformed PQ proof'
        )
      }
      return parsed.proof
    }
    try {
      const proof = await signProof(
        snapshottedContext,
        { seed },
        provider.webCryptoOptions
      )
      const parsed = parseProof(proof)
      if (!parsed.ok) {
        throw new AccountProofKeyError(
          'invalid_provider_output',
          'WebCrypto provider produced a malformed PQ proof'
        )
      }
      return parsed.proof
    } catch (error) {
      rethrowProviderFailure(error, 'signing')
    }
  } finally {
    seed.fill(0)
  }
}
