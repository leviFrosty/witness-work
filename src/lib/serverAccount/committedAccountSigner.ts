import { sha256 } from '@noble/hashes/sha2.js'
import {
  ACCOUNT_PROOF_MAX_PAYLOAD_BYTES,
  ACCOUNT_PROOF_OPERATIONS,
  accountProofContext,
  isAccountProofReference,
  type AccountProofOperation,
  type AccountProofReference,
} from '@shared/pq/accountEnvelope'
import {
  PQ_PROOF_ALGORITHM,
  PQ_PROOF_ML_DSA_CONTEXT,
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  decodeStrictBase64Url,
  parseProof,
  type PqProof,
  type PqProofContext,
} from '@shared/pq/proofs'
import {
  ACCOUNT_PROOF_KEY_LIMITS,
  ACCOUNT_PROOF_KEY_SIZES,
  AccountProofKeyError,
  deriveAccountProofPublicKey,
  encodeAccountProofKdfInfo,
  signAccountProof,
  type AccountProofKeyOptions,
} from '@/lib/serverAccount/accountProofKeys'
import {
  AccountProofProviderError,
  getAccountProofProvider,
  type AccountProofProvider,
  type NativeAccountProofProvider,
  type NativeAccountProofProviderKind,
  type WebAccountProofProvider,
} from '@/lib/serverAccount/accountProofProvider'
import {
  isDetachedBuffer,
  isPlainObject,
  toOwnedBytes,
} from '@/lib/serverAccount/accountProofProviderShared'
import type { CommittedAccountSigner } from '@/lib/serverAccount/client'

export type CommittedAccountRevision = string | number

export type CommittedAccountProof = AccountProofReference & {
  readonly publicKey: string
  readonly revision?: CommittedAccountRevision
}

export type CurrentCommittedAccountState = AccountProofReference & {
  readonly publicKey: string
  readonly revision: CommittedAccountRevision
}

export type AccountRootReader = () =>
  | Uint8Array
  | null
  | undefined
  | Promise<Uint8Array | null | undefined>

export type CurrentAccountCommitmentReader = () =>
  | CurrentCommittedAccountState
  | null
  | undefined

export type AccountProofProviderResolver =
  () => Promise<AccountProofProvider | null>

export type CreateCommittedAccountSignerOptions = {
  readonly committed: CommittedAccountProof
  readonly getAccountRoot: AccountRootReader
  readonly getCurrentCommitment: CurrentAccountCommitmentReader
  readonly getProvider?: AccountProofProviderResolver
}

export type CommittedAccountSignerErrorCode =
  | 'invalid_input'
  | 'invalid_scope'
  | 'invalid_generation'
  | 'invalid_public_key'
  | 'invalid_account_root'
  | 'root_unavailable'
  | 'public_key_mismatch'
  | 'unsupported_provider'
  | 'provider_unavailable'
  | 'provider_failed'
  | 'invalid_commitment_reader'
  | 'stale_commitment'
  | 'stale_account_root'
  | 'invalid_context'
  | 'context_mismatch'
  | 'signing_failed'

export class CommittedAccountSignerError extends Error {
  readonly code: CommittedAccountSignerErrorCode

  constructor(code: CommittedAccountSignerErrorCode, message: string) {
    super(message)
    this.name = 'CommittedAccountSignerError'
    this.code = code
  }
}

export function classifyCommittedAccountSignerError(
  error: unknown
): CommittedAccountSignerErrorCode | null {
  return error instanceof CommittedAccountSignerError ? error.code : null
}

type ValidatedCommittedScope = {
  readonly reference: Readonly<AccountProofReference>
  readonly kdfInfo: Uint8Array<ArrayBuffer>
  readonly publicKey: string
  readonly publicKeyBytes: Uint8Array<ArrayBuffer>
  readonly expectedRevision: CommittedAccountRevision | null
}

type PinnedNativeProvider = {
  readonly kind: 'native'
  readonly provider: NativeAccountProofProviderKind
  readonly target: NativeAccountProofProvider
  readonly publicKey: NativeAccountProofProvider['publicKey']
  readonly sign: NativeAccountProofProvider['sign']
}

type PinnedWebProvider = {
  readonly kind: 'webcrypto'
  readonly provider: 'webcrypto'
  readonly target: WebAccountProofProvider
  readonly deriveKeypair: WebAccountProofProvider['deriveKeypair']
  readonly signProof: WebAccountProofProvider['signProof']
}

type PinnedProvider = PinnedNativeProvider | PinnedWebProvider

const ACCOUNT_OPERATION_PREFIX = 'accounts/'
const ALLOWED_OPERATIONS: ReadonlySet<string> = new Set(
  ACCOUNT_PROOF_OPERATIONS
)
const ALLOWED_CONTEXT_KEYS: ReadonlySet<string> = new Set([
  'operation',
  'subjectId',
  'peerId',
  'keyEpoch',
  'keyGeneration',
  'payloadBytes',
])

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

function decodePublicKeyString(value: unknown): Uint8Array<ArrayBuffer> | null {
  if (
    typeof value !== 'string' ||
    value.length !== PQ_PROOF_SIZES.publicKeyB64uLength
  ) {
    return null
  }
  return decodeStrictBase64Url(value, PQ_PROOF_SIZES.publicKeyBytes)
}

function normalizeRevision(value: unknown): CommittedAccountRevision | null {
  if (typeof value === 'string') {
    return value.length > 0 ? value : null
  }
  if (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    !Object.is(value, -0)
  ) {
    return value
  }
  return null
}

function isPromiseLike(value: unknown): boolean {
  if (
    value === null ||
    (typeof value !== 'object' && typeof value !== 'function')
  ) {
    return false
  }
  if (value instanceof Promise) {
    value.catch(() => undefined)
    return true
  }
  return typeof (value as { then?: unknown }).then === 'function'
}

function validateCommittedScope(committed: unknown): ValidatedCommittedScope {
  let accountId: unknown
  let keyEpoch: unknown
  let keyGeneration: unknown
  let publicKey: unknown
  let hasRevision = false
  let rawRevision: unknown
  try {
    if (!isPlainObject(committed)) {
      throw new CommittedAccountSignerError(
        'invalid_scope',
        'Committed account proof must be a plain object'
      )
    }
    accountId = committed.accountId
    keyEpoch = committed.keyEpoch
    keyGeneration = committed.keyGeneration
    publicKey = committed.publicKey
    hasRevision = hasOwn(committed, 'revision')
    if (hasRevision) rawRevision = committed.revision
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'invalid_scope',
      'Committed account proof could not be read'
    )
  }

  if (
    typeof accountId !== 'string' ||
    accountId.length !== ACCOUNT_PROOF_KEY_SIZES.accountIdB64uLength ||
    !decodeStrictBase64Url(accountId, ACCOUNT_PROOF_KEY_SIZES.accountIdBytes)
  ) {
    throw new CommittedAccountSignerError(
      'invalid_scope',
      'Committed account ID is invalid'
    )
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < ACCOUNT_PROOF_KEY_LIMITS.minKeyEpoch ||
    keyEpoch > ACCOUNT_PROOF_KEY_LIMITS.maxKeyEpoch
  ) {
    throw new CommittedAccountSignerError(
      'invalid_scope',
      'Committed key epoch is invalid'
    )
  }
  if (
    typeof keyGeneration !== 'number' ||
    !Number.isSafeInteger(keyGeneration) ||
    keyGeneration < ACCOUNT_PROOF_KEY_LIMITS.minKeyGeneration ||
    keyGeneration > ACCOUNT_PROOF_KEY_LIMITS.maxKeyGeneration
  ) {
    throw new CommittedAccountSignerError(
      'invalid_generation',
      'Committed key generation must be a safe positive integer'
    )
  }
  const publicKeyBytes = decodePublicKeyString(publicKey)
  if (!publicKeyBytes || typeof publicKey !== 'string') {
    throw new CommittedAccountSignerError(
      'invalid_public_key',
      'Committed account proof public key is invalid'
    )
  }
  let expectedRevision: CommittedAccountRevision | null = null
  if (hasRevision) {
    const normalized = normalizeRevision(rawRevision)
    if (normalized === null) {
      throw new CommittedAccountSignerError(
        'invalid_scope',
        'Committed account proof revision is invalid'
      )
    }
    expectedRevision = normalized
  }
  const reference: Readonly<AccountProofReference> = Object.freeze({
    accountId,
    keyEpoch: keyEpoch === 0 ? 0 : keyEpoch,
    keyGeneration,
  })
  if (!isAccountProofReference(reference)) {
    throw new CommittedAccountSignerError(
      'invalid_scope',
      'Committed account proof reference is invalid'
    )
  }
  let kdfInfo: Uint8Array<ArrayBuffer>
  try {
    kdfInfo = encodeAccountProofKdfInfo(reference)
  } catch {
    throw new CommittedAccountSignerError(
      'invalid_scope',
      'Committed account proof scope failed validation'
    )
  }
  return {
    reference,
    kdfInfo,
    publicKey,
    publicKeyBytes,
    expectedRevision,
  }
}

function validateAndPinProvider(candidate: unknown): PinnedProvider {
  if (candidate === null || candidate === undefined) {
    throw new CommittedAccountSignerError(
      'provider_unavailable',
      'Account proof provider is unavailable'
    )
  }
  try {
    if (typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new CommittedAccountSignerError(
        'unsupported_provider',
        'Account proof provider is unsupported'
      )
    }
    const record = candidate as Record<string, unknown>
    const kind = record.kind
    const provider = record.provider
    const algorithm = record.algorithm
    const context = record.context
    if (
      algorithm !== PQ_PROOF_ALGORITHM ||
      context !== PQ_PROOF_ML_DSA_CONTEXT
    ) {
      throw new CommittedAccountSignerError(
        'unsupported_provider',
        'Account proof provider algorithm or context is unsupported'
      )
    }
    if (kind === 'native') {
      if (
        provider !== 'apple-cryptokit' &&
        provider !== 'android-bouncycastle'
      ) {
        throw new CommittedAccountSignerError(
          'unsupported_provider',
          'Native account proof provider is unsupported'
        )
      }
      const publicKey = record.publicKey
      const sign = record.sign
      const verify = record.verify
      if (
        typeof publicKey !== 'function' ||
        typeof sign !== 'function' ||
        typeof verify !== 'function'
      ) {
        throw new CommittedAccountSignerError(
          'unsupported_provider',
          'Native account proof provider is incomplete'
        )
      }
      return {
        kind: 'native',
        provider,
        target: candidate as NativeAccountProofProvider,
        publicKey: publicKey as NativeAccountProofProvider['publicKey'],
        sign: sign as NativeAccountProofProvider['sign'],
      }
    }
    if (kind === 'webcrypto') {
      if (provider !== 'webcrypto') {
        throw new CommittedAccountSignerError(
          'unsupported_provider',
          'WebCrypto account proof provider is unsupported'
        )
      }
      const deriveKeypair = record.deriveKeypair
      const signProof = record.signProof
      const verifyProof = record.verifyProof
      if (
        typeof deriveKeypair !== 'function' ||
        typeof signProof !== 'function' ||
        typeof verifyProof !== 'function'
      ) {
        throw new CommittedAccountSignerError(
          'unsupported_provider',
          'WebCrypto account proof provider is incomplete'
        )
      }
      return {
        kind: 'webcrypto',
        provider: 'webcrypto',
        target: candidate as WebAccountProofProvider,
        deriveKeypair:
          deriveKeypair as WebAccountProofProvider['deriveKeypair'],
        signProof: signProof as WebAccountProofProvider['signProof'],
      }
    }
    throw new CommittedAccountSignerError(
      'unsupported_provider',
      'Account proof provider kind is unsupported'
    )
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'unsupported_provider',
      'Account proof provider could not be validated'
    )
  }
}

async function resolvePinnedProvider(
  getProvider: AccountProofProviderResolver
): Promise<PinnedProvider> {
  let candidate: unknown
  try {
    candidate = await getProvider()
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'provider_unavailable',
      'Account proof provider lookup failed'
    )
  }
  return validateAndPinProvider(candidate)
}

async function snapshotAccountRoot(
  getAccountRoot: AccountRootReader
): Promise<Uint8Array<ArrayBuffer>> {
  let candidate: unknown
  try {
    candidate = await getAccountRoot()
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'root_unavailable',
      'Current account root is unavailable'
    )
  }
  if (candidate === null || candidate === undefined) {
    throw new CommittedAccountSignerError(
      'root_unavailable',
      'Current account root is unavailable'
    )
  }
  try {
    if (
      !(candidate instanceof Uint8Array) ||
      isDetachedBuffer(candidate.buffer) ||
      candidate.byteLength !== ACCOUNT_PROOF_KEY_SIZES.accountRootBytes
    ) {
      throw new CommittedAccountSignerError(
        'invalid_account_root',
        'Current account root must be a 32-byte Uint8Array'
      )
    }
    return toOwnedBytes(candidate)
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'invalid_account_root',
      'Current account root could not be snapshotted'
    )
  }
}

function computeScopedRootDigest(
  kdfInfo: Uint8Array<ArrayBuffer>,
  rootCopy: Uint8Array<ArrayBuffer>
): Uint8Array<ArrayBuffer> {
  const input = new Uint8Array(kdfInfo.byteLength + rootCopy.byteLength)
  try {
    input.set(kdfInfo, 0)
    input.set(rootCopy, kdfInfo.byteLength)
    const digest = sha256(input)
    const owned = new Uint8Array(digest.byteLength)
    try {
      owned.set(digest)
      return owned
    } finally {
      digest.fill(0)
    }
  } finally {
    input.fill(0)
  }
}

function readCurrentCommitmentSync(
  scope: ValidatedCommittedScope,
  expectedRevision: CommittedAccountRevision | null,
  getCurrentCommitment: CurrentAccountCommitmentReader
): CommittedAccountRevision {
  let current: unknown
  try {
    current = getCurrentCommitment()
  } catch {
    throw new CommittedAccountSignerError(
      'stale_commitment',
      'Current committed account proof state could not be verified'
    )
  }

  let promiseLike = false
  try {
    promiseLike = isPromiseLike(current)
  } catch {
    throw new CommittedAccountSignerError(
      'stale_commitment',
      'Current committed account proof state could not be verified'
    )
  }
  if (promiseLike) {
    throw new CommittedAccountSignerError(
      'invalid_commitment_reader',
      'Current commitment reader must be synchronous'
    )
  }

  let accountId: unknown
  let keyEpoch: unknown
  let keyGeneration: unknown
  let publicKey: unknown
  let rawRevision: unknown
  try {
    if (!isPlainObject(current)) {
      throw new CommittedAccountSignerError(
        'stale_commitment',
        'Committed account proof is no longer current'
      )
    }
    accountId = current.accountId
    keyEpoch = current.keyEpoch
    keyGeneration = current.keyGeneration
    publicKey = current.publicKey
    rawRevision = current.revision
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'stale_commitment',
      'Current committed account proof state could not be read'
    )
  }

  const normalizedEpoch =
    typeof keyEpoch === 'number' && keyEpoch === 0 ? 0 : keyEpoch
  if (
    accountId !== scope.reference.accountId ||
    normalizedEpoch !== scope.reference.keyEpoch ||
    keyGeneration !== scope.reference.keyGeneration
  ) {
    throw new CommittedAccountSignerError(
      'stale_commitment',
      'Committed account proof scope changed'
    )
  }

  const decodedPublicKey = decodePublicKeyString(publicKey)
  if (
    !decodedPublicKey ||
    publicKey !== scope.publicKey ||
    !constantTimeEqualBytes(decodedPublicKey, scope.publicKeyBytes)
  ) {
    throw new CommittedAccountSignerError(
      'stale_commitment',
      'Committed account proof public key is missing or changed'
    )
  }

  const revision = normalizeRevision(rawRevision)
  if (revision === null) {
    throw new CommittedAccountSignerError(
      'stale_commitment',
      'Committed account proof revision is missing or invalid'
    )
  }
  if (expectedRevision !== null && revision !== expectedRevision) {
    throw new CommittedAccountSignerError(
      'stale_commitment',
      'Committed account proof revision changed'
    )
  }
  return revision
}

async function assertAccountRootUnchanged(
  scope: ValidatedCommittedScope,
  getAccountRoot: AccountRootReader,
  expectedDigest: Uint8Array<ArrayBuffer>
): Promise<void> {
  let rootAfter: Uint8Array<ArrayBuffer>
  try {
    rootAfter = await snapshotAccountRoot(getAccountRoot)
  } catch (error) {
    if (
      error instanceof CommittedAccountSignerError &&
      error.code === 'root_unavailable'
    ) {
      throw new CommittedAccountSignerError(
        'stale_account_root',
        'Current account root became unavailable during operation'
      )
    }
    throw new CommittedAccountSignerError(
      'stale_account_root',
      'Current account root changed during operation'
    )
  }
  let digestAfter: Uint8Array<ArrayBuffer> | null = null
  try {
    digestAfter = computeScopedRootDigest(scope.kdfInfo, rootAfter)
    if (!constantTimeEqualBytes(expectedDigest, digestAfter)) {
      throw new CommittedAccountSignerError(
        'stale_account_root',
        'Current account root changed during operation'
      )
    }
  } finally {
    rootAfter.fill(0)
    digestAfter?.fill(0)
  }
}

function validateAndSnapshotContext(
  context: unknown,
  scope: ValidatedCommittedScope
): PqProofContext {
  let operation: unknown
  let subjectId: unknown
  let peerId: unknown
  let keyEpoch: unknown
  let keyGeneration: unknown
  let payloadBytes: unknown
  try {
    if (!isPlainObject(context)) {
      throw new CommittedAccountSignerError(
        'invalid_context',
        'Account proof context must be a plain object'
      )
    }
    for (const key of Object.keys(context)) {
      if (!ALLOWED_CONTEXT_KEYS.has(key)) {
        throw new CommittedAccountSignerError(
          'invalid_context',
          'Account proof context contains an unexpected field'
        )
      }
    }
    operation = context.operation
    subjectId = context.subjectId
    peerId = context.peerId
    keyEpoch = context.keyEpoch
    keyGeneration = context.keyGeneration
    payloadBytes = context.payloadBytes
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context could not be read'
    )
  }

  if (
    typeof operation !== 'string' ||
    !operation.startsWith(ACCOUNT_OPERATION_PREFIX)
  ) {
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context operation is invalid'
    )
  }
  const opName = operation.slice(ACCOUNT_OPERATION_PREFIX.length)
  if (!ALLOWED_OPERATIONS.has(opName)) {
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context operation is not supported'
    )
  }
  if (typeof subjectId !== 'string' || subjectId.length === 0) {
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context subjectId is invalid'
    )
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < ACCOUNT_PROOF_KEY_LIMITS.minKeyEpoch ||
    keyEpoch > ACCOUNT_PROOF_KEY_LIMITS.maxKeyEpoch
  ) {
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context keyEpoch is invalid'
    )
  }
  if (
    typeof keyGeneration !== 'number' ||
    !Number.isSafeInteger(keyGeneration) ||
    keyGeneration < 0 ||
    keyGeneration > ACCOUNT_PROOF_KEY_LIMITS.maxKeyGeneration
  ) {
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context keyGeneration is invalid'
    )
  }

  let payloadSnapshot: Uint8Array<ArrayBuffer>
  try {
    if (
      !(payloadBytes instanceof Uint8Array) ||
      isDetachedBuffer(payloadBytes.buffer) ||
      payloadBytes.byteLength === 0 ||
      payloadBytes.byteLength > ACCOUNT_PROOF_MAX_PAYLOAD_BYTES
    ) {
      throw new CommittedAccountSignerError(
        'invalid_context',
        'Account proof context payloadBytes is invalid'
      )
    }
    payloadSnapshot = toOwnedBytes(payloadBytes)
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context payloadBytes could not be snapshotted'
    )
  }

  const normalizedEpoch = keyEpoch === 0 ? 0 : keyEpoch
  const normalizedGeneration = keyGeneration === 0 ? 0 : keyGeneration
  if (
    peerId !== undefined ||
    subjectId !== scope.reference.accountId ||
    normalizedEpoch !== scope.reference.keyEpoch ||
    normalizedGeneration !== scope.reference.keyGeneration
  ) {
    throw new CommittedAccountSignerError(
      'context_mismatch',
      'Account proof context does not match the committed scope'
    )
  }

  try {
    return accountProofContext(
      opName as AccountProofOperation,
      scope.reference,
      payloadSnapshot
    )
  } catch {
    throw new CommittedAccountSignerError(
      'invalid_context',
      'Account proof context failed canonical encoding'
    )
  }
}

function toKeyProviderOptions(
  provider: PinnedProvider,
  expectedPublicKey: string,
  beforeSign?: () => void
): AccountProofKeyOptions {
  if (provider.kind === 'native') {
    return {
      native: {
        publicKey: (seed) => provider.publicKey.call(provider.target, seed),
        sign: (seed, signingInput) =>
          provider.sign.call(provider.target, seed, signingInput),
      },
      expectedPublicKey,
      ...(beforeSign ? { beforeSign } : {}),
    }
  }
  return {
    web: {
      deriveKeypair: (seed) =>
        provider.deriveKeypair.call(provider.target, seed),
      signProof: (context, signingKey) =>
        provider.signProof.call(provider.target, context, signingKey),
    },
    expectedPublicKey,
    ...(beforeSign ? { beforeSign } : {}),
  }
}

function mapCryptoFailure(
  error: unknown,
  fallbackCode: 'provider_failed' | 'signing_failed'
): never {
  if (error instanceof CommittedAccountSignerError) {
    throw error
  }
  if (error instanceof AccountProofKeyError) {
    if (error.code === 'public_key_mismatch') {
      throw new CommittedAccountSignerError(
        'public_key_mismatch',
        'Account root does not match the committed account proof public key'
      )
    }
    if (error.code === 'provider_unavailable') {
      throw new CommittedAccountSignerError(
        'provider_unavailable',
        'Account proof provider is unavailable'
      )
    }
  }
  if (
    error instanceof AccountProofProviderError &&
    error.code === 'unavailable'
  ) {
    throw new CommittedAccountSignerError(
      'provider_unavailable',
      'Account proof provider is unavailable'
    )
  }
  throw new CommittedAccountSignerError(
    fallbackCode,
    fallbackCode === 'signing_failed'
      ? 'Account proof signing failed'
      : 'Account proof public key derivation failed'
  )
}

async function verifyDerivedPublicKey(
  rootCopy: Uint8Array<ArrayBuffer>,
  scope: ValidatedCommittedScope,
  provider: PinnedProvider
): Promise<void> {
  const keyOptions = toKeyProviderOptions(provider, scope.publicKey)
  let derivePromise: Promise<string>
  try {
    derivePromise = deriveAccountProofPublicKey(
      rootCopy,
      scope.reference,
      keyOptions
    )
  } finally {
    rootCopy.fill(0)
  }
  try {
    await derivePromise
  } catch (error) {
    mapCryptoFailure(error, 'provider_failed')
  }
}

async function signWithPinnedProvider(
  rootCopy: Uint8Array<ArrayBuffer>,
  scope: ValidatedCommittedScope,
  contextSnapshot: PqProofContext,
  provider: PinnedProvider,
  beforeSign: () => void
): Promise<PqProof> {
  const keyOptions = toKeyProviderOptions(provider, scope.publicKey, beforeSign)
  let signPromise: Promise<PqProof>
  try {
    signPromise = signAccountProof(
      rootCopy,
      scope.reference,
      contextSnapshot,
      keyOptions
    )
  } finally {
    rootCopy.fill(0)
  }

  let signed: PqProof
  try {
    signed = await signPromise
  } catch (error) {
    mapCryptoFailure(error, 'signing_failed')
  }

  const parsed = parseProof(signed)
  if (
    !parsed.ok ||
    parsed.proof.protocolVersion !== PQ_PROOF_PROTOCOL_VERSION
  ) {
    throw new CommittedAccountSignerError(
      'signing_failed',
      'Signed account proof failed validation'
    )
  }
  const signedPub = decodePublicKeyString(parsed.proof.publicKey)
  if (
    !signedPub ||
    parsed.proof.publicKey !== scope.publicKey ||
    !constantTimeEqualBytes(signedPub, scope.publicKeyBytes)
  ) {
    throw new CommittedAccountSignerError(
      'public_key_mismatch',
      'Signed account proof public key does not match the committed public key'
    )
  }
  return {
    protocolVersion: parsed.proof.protocolVersion,
    publicKey: parsed.proof.publicKey,
    signature: parsed.proof.signature,
  }
}

export async function createCommittedAccountSigner(
  options: CreateCommittedAccountSignerOptions
): Promise<CommittedAccountSigner> {
  let committed: unknown
  let getAccountRoot: unknown
  let getCurrentCommitment: unknown
  let hasGetProvider = false
  let getProvider: unknown
  try {
    if (!isPlainObject(options)) {
      throw new CommittedAccountSignerError(
        'invalid_input',
        'Committed account signer options must be a plain object'
      )
    }
    committed = options.committed
    getAccountRoot = options.getAccountRoot
    getCurrentCommitment = options.getCurrentCommitment
    hasGetProvider = hasOwn(options, 'getProvider')
    if (hasGetProvider) getProvider = options.getProvider
  } catch (error) {
    if (error instanceof CommittedAccountSignerError) throw error
    throw new CommittedAccountSignerError(
      'invalid_input',
      'Committed account signer options could not be read'
    )
  }

  const scope = validateCommittedScope(committed)
  if (typeof getAccountRoot !== 'function') {
    throw new CommittedAccountSignerError(
      'invalid_input',
      'Account root reader must be a function'
    )
  }
  if (typeof getCurrentCommitment !== 'function') {
    throw new CommittedAccountSignerError(
      'invalid_input',
      'Current commitment reader must be a synchronous function'
    )
  }
  if (
    hasGetProvider &&
    getProvider !== undefined &&
    typeof getProvider !== 'function'
  ) {
    throw new CommittedAccountSignerError(
      'unsupported_provider',
      'Account proof provider resolver must be a function'
    )
  }

  const accountRootReader = getAccountRoot as AccountRootReader
  const commitmentReader =
    getCurrentCommitment as CurrentAccountCommitmentReader
  const resolveProvider: AccountProofProviderResolver =
    (getProvider as AccountProofProviderResolver | undefined) ??
    getAccountProofProvider

  const pinnedRevision = readCurrentCommitmentSync(
    scope,
    scope.expectedRevision,
    commitmentReader
  )
  const pinnedProvider = await resolvePinnedProvider(resolveProvider)
  readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)

  const rootBefore = await snapshotAccountRoot(accountRootReader)
  let digestBefore: Uint8Array<ArrayBuffer> | null = null
  try {
    digestBefore = computeScopedRootDigest(scope.kdfInfo, rootBefore)
    readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)
    await verifyDerivedPublicKey(rootBefore, scope, pinnedProvider)
    readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)
    await assertAccountRootUnchanged(scope, accountRootReader, digestBefore)
    readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)
  } finally {
    rootBefore.fill(0)
    digestBefore?.fill(0)
  }

  const sign = async (context: PqProofContext): Promise<PqProof> => {
    const contextSnapshot = validateAndSnapshotContext(context, scope)
    readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)

    const signRootBefore = await snapshotAccountRoot(accountRootReader)
    let signDigestBefore: Uint8Array<ArrayBuffer> | null = null
    try {
      signDigestBefore = computeScopedRootDigest(scope.kdfInfo, signRootBefore)
      readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)
      const proof = await signWithPinnedProvider(
        signRootBefore,
        scope,
        contextSnapshot,
        pinnedProvider,
        () => {
          readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)
        }
      )
      readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)
      await assertAccountRootUnchanged(
        scope,
        accountRootReader,
        signDigestBefore
      )
      readCurrentCommitmentSync(scope, pinnedRevision, commitmentReader)
      return proof
    } finally {
      signRootBefore.fill(0)
      signDigestBefore?.fill(0)
    }
  }

  return Object.freeze({
    accountId: scope.reference.accountId,
    keyEpoch: scope.reference.keyEpoch,
    keyGeneration: scope.reference.keyGeneration,
    sign,
  })
}
