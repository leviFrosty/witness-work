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
  type PqKeypair,
  type PqProof,
  type PqProofContext,
  type PqProofProviderOptions,
  type PqSigningKey,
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

export type WebAccountProofKeyProvider = {
  deriveKeypair: (seed: Uint8Array<ArrayBuffer>) => Promise<PqKeypair>
  signProof: (
    context: PqProofContext,
    signingKey: PqSigningKey
  ) => Promise<PqProof>
}

export type AccountProofKeyOptions = {
  native?: NativeAccountProofProvider
  web?: WebAccountProofKeyProvider
  subtle?: unknown
  expectedPublicKey?: string
  beforeSign?: () => void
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
  | 'public_key_mismatch'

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

type ResolvedWebProvider = {
  target: WebAccountProofKeyProvider
  deriveKeypair: WebAccountProofKeyProvider['deriveKeypair']
  signProof: WebAccountProofKeyProvider['signProof']
}

type ResolvedProvider =
  | { kind: 'native'; native: ResolvedNativeProvider }
  | { kind: 'web'; web: ResolvedWebProvider }
  | { kind: 'webcrypto'; webCryptoOptions?: PqProofProviderOptions }

type ResolvedOptions = {
  provider: ResolvedProvider
  expectedPublicKeyBytes: Uint8Array<ArrayBuffer> | null
  beforeSign: (() => void) | null
}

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

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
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

function resolveOptions(options: unknown): ResolvedOptions {
  if (options === undefined) {
    return {
      provider: { kind: 'webcrypto' },
      expectedPublicKeyBytes: null,
      beforeSign: null,
    }
  }
  if (!isPlainObject(options)) {
    throw new AccountProofKeyError(
      'invalid_provider',
      'Account proof options must be a plain object'
    )
  }

  let hasNative = false
  let hasWeb = false
  let hasSubtle = false
  let hasExpectedPublicKey = false
  let hasBeforeSign = false
  let nativeCandidate: unknown
  let webCandidate: unknown
  let subtleCandidate: unknown
  let expectedPublicKeyCandidate: unknown
  let beforeSignCandidate: unknown
  try {
    hasNative = hasOwn(options, 'native')
    hasWeb = hasOwn(options, 'web')
    hasSubtle = hasOwn(options, 'subtle')
    hasExpectedPublicKey = hasOwn(options, 'expectedPublicKey')
    hasBeforeSign = hasOwn(options, 'beforeSign')
    if (hasNative) nativeCandidate = options.native
    if (hasWeb) webCandidate = options.web
    if (hasSubtle) subtleCandidate = options.subtle
    if (hasExpectedPublicKey) {
      expectedPublicKeyCandidate = options.expectedPublicKey
    }
    if (hasBeforeSign) beforeSignCandidate = options.beforeSign
  } catch {
    throw new AccountProofKeyError(
      'invalid_provider',
      'Account proof options could not be read'
    )
  }

  let expectedPublicKeyBytes: Uint8Array<ArrayBuffer> | null = null
  if (hasExpectedPublicKey && expectedPublicKeyCandidate !== undefined) {
    if (
      typeof expectedPublicKeyCandidate !== 'string' ||
      expectedPublicKeyCandidate.length !==
        ACCOUNT_PROOF_KEY_SIZES.publicKeyB64uLength
    ) {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Expected account proof public key must be a canonical base64url ML-DSA-65 public key'
      )
    }
    const decoded = decodeStrictBase64Url(
      expectedPublicKeyCandidate,
      ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes
    )
    if (!decoded) {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Expected account proof public key must be a canonical base64url ML-DSA-65 public key'
      )
    }
    expectedPublicKeyBytes = decoded
  }

  let beforeSign: (() => void) | null = null
  if (hasBeforeSign && beforeSignCandidate !== undefined) {
    if (typeof beforeSignCandidate !== 'function') {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Account proof beforeSign hook must be a function'
      )
    }
    beforeSign = beforeSignCandidate as () => void
  }

  const providerCount = Number(hasNative) + Number(hasWeb) + Number(hasSubtle)
  if (providerCount > 1) {
    throw new AccountProofKeyError(
      'invalid_provider',
      'Specify at most one of native, web, or WebCrypto subtle provider'
    )
  }

  if (hasNative) {
    if (nativeCandidate === undefined) {
      throw new AccountProofKeyError(
        'provider_unavailable',
        'Native account proof provider is unavailable'
      )
    }
    if (nativeCandidate === null || typeof nativeCandidate !== 'object') {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Native account proof provider must be an object'
      )
    }
    const target = nativeCandidate as NativeAccountProofProvider
    let publicKey: unknown
    let sign: unknown
    try {
      publicKey = target.publicKey
      sign = target.sign
    } catch {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Native account proof provider could not be read'
      )
    }
    if (typeof publicKey !== 'function' || typeof sign !== 'function') {
      throw new AccountProofKeyError(
        'invalid_provider',
        'Native account proof provider must define publicKey and sign functions'
      )
    }
    return {
      provider: {
        kind: 'native',
        native: {
          target,
          publicKey: publicKey as NativeAccountProofProvider['publicKey'],
          sign: sign as NativeAccountProofProvider['sign'],
        },
      },
      expectedPublicKeyBytes,
      beforeSign,
    }
  }

  if (hasWeb) {
    if (webCandidate === undefined) {
      throw new AccountProofKeyError(
        'provider_unavailable',
        'WebCrypto account proof provider is unavailable'
      )
    }
    if (webCandidate === null || typeof webCandidate !== 'object') {
      throw new AccountProofKeyError(
        'invalid_provider',
        'WebCrypto account proof provider must be an object'
      )
    }
    const target = webCandidate as WebAccountProofKeyProvider
    let deriveKeypair: unknown
    let signProofFn: unknown
    try {
      deriveKeypair = target.deriveKeypair
      signProofFn = target.signProof
    } catch {
      throw new AccountProofKeyError(
        'invalid_provider',
        'WebCrypto account proof provider could not be read'
      )
    }
    if (
      typeof deriveKeypair !== 'function' ||
      typeof signProofFn !== 'function'
    ) {
      throw new AccountProofKeyError(
        'invalid_provider',
        'WebCrypto account proof provider must define deriveKeypair and signProof functions'
      )
    }
    return {
      provider: {
        kind: 'web',
        web: {
          target,
          deriveKeypair:
            deriveKeypair as WebAccountProofKeyProvider['deriveKeypair'],
          signProof: signProofFn as WebAccountProofKeyProvider['signProof'],
        },
      },
      expectedPublicKeyBytes,
      beforeSign,
    }
  }

  return {
    provider: hasSubtle
      ? { kind: 'webcrypto', webCryptoOptions: { subtle: subtleCandidate } }
      : { kind: 'webcrypto' },
    expectedPublicKeyBytes,
    beforeSign,
  }
}

function assertExpectedPublicKeyMatches(
  publicKey: string,
  expectedPublicKeyBytes: Uint8Array<ArrayBuffer> | null
): void {
  if (!expectedPublicKeyBytes) return
  const actualBytes = decodeStrictBase64Url(
    publicKey,
    ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes
  )
  if (
    !actualBytes ||
    !constantTimeEqualBytes(actualBytes, expectedPublicKeyBytes)
  ) {
    throw new AccountProofKeyError(
      'public_key_mismatch',
      'Derived account proof public key does not match the expected public key'
    )
  }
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

async function invokeWebDeriveKeypair(
  web: ResolvedWebProvider,
  seed: Uint8Array<ArrayBuffer>
): Promise<{
  publicKey: string
  privateKey: PqKeypair['privateKey']
}> {
  const seedCopy = toOwnedBytes(seed)
  try {
    const keypair = await web.deriveKeypair.call(web.target, seedCopy)
    if (
      keypair === null ||
      typeof keypair !== 'object' ||
      !keypair.privateKey ||
      typeof keypair.privateKey !== 'object' ||
      keypair.privateKey.extractable !== false ||
      !(keypair.publicKeyBytes instanceof Uint8Array)
    ) {
      throw new AccountProofKeyError(
        'invalid_provider_output',
        'WebCrypto proof provider returned an invalid keypair'
      )
    }
    const publicKey = normalizeCanonicalB64uOutput(
      keypair.publicKeyBytes,
      ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes,
      ACCOUNT_PROOF_KEY_SIZES.publicKeyB64uLength,
      'publicKey'
    )
    if (keypair.publicKey !== publicKey) {
      throw new AccountProofKeyError(
        'invalid_provider_output',
        'WebCrypto proof provider returned a mismatched public key encoding'
      )
    }
    return { publicKey, privateKey: keypair.privateKey }
  } catch (error) {
    rethrowProviderFailure(error, 'public key derivation')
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
  let resolved: ResolvedOptions
  try {
    const validatedScope = validateScope(scope)
    resolved = resolveOptions(options)
    seed = deriveSeedFromRootSnapshot(rootCopy, validatedScope)
  } finally {
    rootCopy.fill(0)
  }

  try {
    let publicKey: string
    if (resolved.provider.kind === 'native') {
      publicKey = await invokeNativePublicKey(resolved.provider.native, seed)
    } else if (resolved.provider.kind === 'web') {
      const derived = await invokeWebDeriveKeypair(resolved.provider.web, seed)
      publicKey = derived.publicKey
    } else {
      try {
        const keypair = await derivePqKeypairFromSeed(
          seed,
          resolved.provider.webCryptoOptions
        )
        publicKey = normalizeCanonicalB64uOutput(
          keypair.publicKey,
          ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes,
          ACCOUNT_PROOF_KEY_SIZES.publicKeyB64uLength,
          'publicKey'
        )
      } catch (error) {
        rethrowProviderFailure(error, 'public key derivation')
      }
    }
    assertExpectedPublicKeyMatches(publicKey, resolved.expectedPublicKeyBytes)
    return publicKey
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
  let resolved: ResolvedOptions
  let snapshottedContext: PqProofContext
  let signingInput: Uint8Array<ArrayBuffer>
  try {
    const validatedScope = validateScope(scope)
    resolved = resolveOptions(options)
    const validatedContext = snapshotAndValidateContext(context, validatedScope)
    snapshottedContext = validatedContext.context
    signingInput = validatedContext.signingInput
    seed = deriveSeedFromRootSnapshot(rootCopy, validatedScope)
  } finally {
    rootCopy.fill(0)
  }

  try {
    if (resolved.provider.kind === 'native') {
      const publicKey = await invokeNativePublicKey(
        resolved.provider.native,
        seed
      )
      assertExpectedPublicKeyMatches(publicKey, resolved.expectedPublicKeyBytes)
      if (resolved.beforeSign) {
        resolved.beforeSign()
      }
      const signature = await invokeNativeSign(
        resolved.provider.native,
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
    if (resolved.provider.kind === 'web') {
      let derived: {
        publicKey: string
        privateKey: PqKeypair['privateKey']
      }
      try {
        derived = await invokeWebDeriveKeypair(resolved.provider.web, seed)
      } finally {
        seed.fill(0)
      }
      assertExpectedPublicKeyMatches(
        derived.publicKey,
        resolved.expectedPublicKeyBytes
      )
      if (resolved.beforeSign) {
        resolved.beforeSign()
      }
      let proof: PqProof
      try {
        proof = await resolved.provider.web.signProof.call(
          resolved.provider.web.target,
          snapshottedContext,
          {
            publicKey: derived.publicKey,
            privateKey: derived.privateKey,
          }
        )
      } catch (error) {
        rethrowProviderFailure(error, 'signing')
      }
      const parsed = parseProof(proof)
      if (!parsed.ok) {
        throw new AccountProofKeyError(
          'invalid_provider_output',
          'WebCrypto provider produced a malformed PQ proof'
        )
      }
      const derivedPubBytes = decodeStrictBase64Url(
        derived.publicKey,
        ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes
      )
      const proofPubBytes = decodeStrictBase64Url(
        parsed.proof.publicKey,
        ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes
      )
      if (
        !derivedPubBytes ||
        !proofPubBytes ||
        !constantTimeEqualBytes(derivedPubBytes, proofPubBytes)
      ) {
        throw new AccountProofKeyError(
          'public_key_mismatch',
          'WebCrypto provider signed with a mismatched public key'
        )
      }
      return parsed.proof
    }
    if (resolved.expectedPublicKeyBytes || resolved.beforeSign) {
      let keypair: PqKeypair
      try {
        keypair = await derivePqKeypairFromSeed(
          seed,
          resolved.provider.webCryptoOptions
        )
      } catch (error) {
        rethrowProviderFailure(error, 'public key derivation')
      } finally {
        seed.fill(0)
      }
      const publicKey = normalizeCanonicalB64uOutput(
        keypair.publicKey,
        ACCOUNT_PROOF_KEY_SIZES.publicKeyBytes,
        ACCOUNT_PROOF_KEY_SIZES.publicKeyB64uLength,
        'publicKey'
      )
      assertExpectedPublicKeyMatches(publicKey, resolved.expectedPublicKeyBytes)
      if (resolved.beforeSign) {
        resolved.beforeSign()
      }
      try {
        const proof = await signProof(
          snapshottedContext,
          { publicKey, privateKey: keypair.privateKey },
          resolved.provider.webCryptoOptions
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
    }
    try {
      const proof = await signProof(
        snapshottedContext,
        { seed },
        resolved.provider.webCryptoOptions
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
