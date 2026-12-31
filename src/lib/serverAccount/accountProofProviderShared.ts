import interopVectors from '@shared/pq/interopVectors.json'
import {
  PQ_PROOF_ALGORITHM,
  PQ_PROOF_LIMITS,
  PQ_PROOF_ML_DSA_CONTEXT,
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  decodeStrictBase64Url,
  encodeBase64Url,
  encodeProofSigningInput,
  type PqKeypair,
  type PqProof,
  type PqProofContext,
  type PqSigningKey,
  type PqVerifyProofResult,
} from '@shared/pq/proofs'

export type {
  PqKeypair,
  PqProof,
  PqProofContext,
  PqSigningKey,
  PqVerifyProofResult,
}

export const ACCOUNT_PROOF_PROVIDER_ALGORITHM = PQ_PROOF_ALGORITHM
export const ACCOUNT_PROOF_PROVIDER_CONTEXT = PQ_PROOF_ML_DSA_CONTEXT

export const ACCOUNT_PROOF_PROVIDER_SIZES = Object.freeze({
  seedBytes: PQ_PROOF_SIZES.seedBytes,
  publicKeyBytes: PQ_PROOF_SIZES.publicKeyBytes,
  signatureBytes: PQ_PROOF_SIZES.signatureBytes,
  maxSigningInputBytes: 256 * 1024 + 512,
  maxPayloadBytes: PQ_PROOF_LIMITS.maxPayloadBytes,
})

export type AccountProofProviderErrorCode =
  | 'unavailable'
  | 'invalidSeed'
  | 'invalidPublicKey'
  | 'invalidSignature'
  | 'inputTooLarge'
  | 'invalidArgument'
  | 'cryptoFailed'

export class AccountProofProviderError extends Error {
  readonly code: AccountProofProviderErrorCode

  constructor(code: AccountProofProviderErrorCode) {
    super(`Account proof provider operation failed (${code})`)
    this.name = 'AccountProofProviderError'
    this.code = code
  }
}

export function classifyAccountProofProviderError(
  error: unknown
): AccountProofProviderErrorCode | null {
  return error instanceof AccountProofProviderError ? error.code : null
}

export type NativeAccountProofProviderKind =
  | 'apple-cryptokit'
  | 'android-bouncycastle'

export type AccountProofProviderKind =
  | NativeAccountProofProviderKind
  | 'webcrypto'

export type NativeAccountProofProvider = {
  readonly kind: 'native'
  readonly provider: NativeAccountProofProviderKind
  readonly algorithm: typeof ACCOUNT_PROOF_PROVIDER_ALGORITHM
  readonly context: typeof ACCOUNT_PROOF_PROVIDER_CONTEXT
  readonly publicKey: (seed: Uint8Array) => Promise<Uint8Array<ArrayBuffer>>
  readonly sign: (
    seed: Uint8Array,
    signingInput: Uint8Array
  ) => Promise<Uint8Array<ArrayBuffer>>
  readonly verify: (
    publicKey: Uint8Array,
    signingInput: Uint8Array,
    signature: Uint8Array
  ) => Promise<boolean>
}

export type WebAccountProofProvider = {
  readonly kind: 'webcrypto'
  readonly provider: 'webcrypto'
  readonly algorithm: typeof ACCOUNT_PROOF_PROVIDER_ALGORITHM
  readonly context: typeof ACCOUNT_PROOF_PROVIDER_CONTEXT
  readonly deriveKeypair: (seed: Uint8Array) => Promise<PqKeypair>
  readonly signProof: (
    context: PqProofContext,
    signingKey: PqSigningKey
  ) => Promise<PqProof>
  readonly verifyProof: (
    proof: unknown,
    context: PqProofContext,
    trustedPublicKey: string | Uint8Array
  ) => Promise<PqVerifyProofResult>
}

export type AccountProofProvider =
  | NativeAccountProofProvider
  | WebAccountProofProvider

export const isDetachedBuffer = (buffer: ArrayBufferLike): boolean =>
  'detached' in buffer && (buffer as ArrayBuffer).detached === true

export const toOwnedBytes = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

export const snapshotExactBytes = (
  value: unknown,
  expectedBytes: number,
  lengthError: AccountProofProviderErrorCode
): Uint8Array<ArrayBuffer> => {
  if (!(value instanceof Uint8Array) || isDetachedBuffer(value.buffer)) {
    throw new AccountProofProviderError('invalidArgument')
  }
  if (value.byteLength !== expectedBytes) {
    throw new AccountProofProviderError(lengthError)
  }
  const copy = new Uint8Array(expectedBytes)
  try {
    copy.set(value)
  } catch {
    copy.fill(0)
    throw new AccountProofProviderError('invalidArgument')
  }
  return copy
}

export const snapshotBoundedBytes = (
  value: unknown,
  maxBytes: number
): Uint8Array<ArrayBuffer> => {
  if (!(value instanceof Uint8Array) || isDetachedBuffer(value.buffer)) {
    throw new AccountProofProviderError('invalidArgument')
  }
  if (value.byteLength > maxBytes) {
    throw new AccountProofProviderError('inputTooLarge')
  }
  const copy = new Uint8Array(value.byteLength)
  try {
    copy.set(value)
  } catch {
    copy.fill(0)
    throw new AccountProofProviderError('invalidArgument')
  }
  return copy
}

export const expectOutputBytes = (
  value: unknown,
  expectedBytes: number
): Uint8Array<ArrayBuffer> => {
  if (
    !(value instanceof Uint8Array) ||
    isDetachedBuffer(value.buffer) ||
    value.byteLength !== expectedBytes
  ) {
    throw new AccountProofProviderError('cryptoFailed')
  }
  try {
    return toOwnedBytes(value)
  } catch {
    throw new AccountProofProviderError('cryptoFailed')
  }
}

export const isPlainObject = (
  value: unknown
): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const constantTimeEqualBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

const decodeHexNibble = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  if (code >= 65 && code <= 70) return code - 55
  return -1
}

const decodeHexBytes = (hex: string): Uint8Array<ArrayBuffer> | null => {
  if (typeof hex !== 'string' || hex.length % 2 !== 0) return null
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.byteLength; i++) {
    const hi = decodeHexNibble(hex.charCodeAt(i * 2))
    const lo = decodeHexNibble(hex.charCodeAt(i * 2 + 1))
    if (hi < 0 || lo < 0) return null
    out[i] = (hi << 4) | lo
  }
  return out
}

const flipFirstBit = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = toOwnedBytes(bytes)
  if (copy.byteLength > 0) {
    copy[0] ^= 0x01
  }
  return copy
}

type ReadinessVector = {
  readonly seed: Uint8Array<ArrayBuffer>
  readonly context: PqProofContext
  readonly wrongContext: PqProofContext
  readonly signingInputBytes: Uint8Array<ArrayBuffer>
  readonly expectedPublicKey: string
  readonly expectedPublicKeyBytes: Uint8Array<ArrayBuffer>
  readonly wrongPublicKey: string
  readonly wrongPublicKeyBytes: Uint8Array<ArrayBuffer>
  readonly knownProof: PqProof
  readonly knownSignatureBytes: Uint8Array<ArrayBuffer>
  readonly tamperedProof: PqProof
}

const loadReadinessVector = (): ReadinessVector | null => {
  if (
    interopVectors.protocolVersion !== PQ_PROOF_PROTOCOL_VERSION ||
    interopVectors.algorithm !== ACCOUNT_PROOF_PROVIDER_ALGORITHM ||
    interopVectors.mlDsaContext !== ACCOUNT_PROOF_PROVIDER_CONTEXT ||
    !Array.isArray(interopVectors.vectors) ||
    interopVectors.vectors.length < 2
  ) {
    return null
  }
  const primary = interopVectors.vectors[0]
  const secondary = interopVectors.vectors[1]
  if (
    !primary ||
    !secondary ||
    primary.mlDsaContext !== ACCOUNT_PROOF_PROVIDER_CONTEXT ||
    primary.proof.protocolVersion !== PQ_PROOF_PROTOCOL_VERSION ||
    primary.proof.publicKey !== primary.expectedPublicKey
  ) {
    return null
  }
  const seed = decodeHexBytes(primary.seedHex)
  const payloadBytes = decodeHexBytes(primary.context.payloadHex)
  const signingInputBytes = decodeHexBytes(primary.signingInputHex)
  const expectedPublicKeyBytes = decodeStrictBase64Url(
    primary.expectedPublicKey,
    ACCOUNT_PROOF_PROVIDER_SIZES.publicKeyBytes
  )
  const wrongPublicKeyBytes = decodeStrictBase64Url(
    secondary.expectedPublicKey,
    ACCOUNT_PROOF_PROVIDER_SIZES.publicKeyBytes
  )
  const knownSignatureBytes = decodeStrictBase64Url(
    primary.proof.signature,
    ACCOUNT_PROOF_PROVIDER_SIZES.signatureBytes
  )
  if (
    !seed ||
    seed.byteLength !== ACCOUNT_PROOF_PROVIDER_SIZES.seedBytes ||
    !payloadBytes ||
    !signingInputBytes ||
    signingInputBytes.byteLength === 0 ||
    signingInputBytes.byteLength >
      ACCOUNT_PROOF_PROVIDER_SIZES.maxSigningInputBytes ||
    !expectedPublicKeyBytes ||
    !wrongPublicKeyBytes ||
    constantTimeEqualBytes(expectedPublicKeyBytes, wrongPublicKeyBytes) ||
    !knownSignatureBytes
  ) {
    seed?.fill(0)
    return null
  }
  const context: PqProofContext = {
    operation: primary.context.operation,
    subjectId: primary.context.subjectId,
    keyEpoch: primary.context.keyEpoch,
    keyGeneration: primary.context.keyGeneration,
    payloadBytes,
  }
  const encoded = encodeProofSigningInput(context)
  if (!constantTimeEqualBytes(encoded, signingInputBytes)) {
    seed.fill(0)
    return null
  }
  const wrongContext: PqProofContext = {
    operation: primary.context.operation,
    subjectId: primary.context.subjectId,
    keyEpoch: primary.context.keyEpoch,
    keyGeneration: primary.context.keyGeneration + 1,
    payloadBytes: toOwnedBytes(payloadBytes),
  }
  const tamperedSignatureBytes = flipFirstBit(knownSignatureBytes)
  return {
    seed,
    context,
    wrongContext,
    signingInputBytes,
    expectedPublicKey: primary.expectedPublicKey,
    expectedPublicKeyBytes,
    wrongPublicKey: secondary.expectedPublicKey,
    wrongPublicKeyBytes,
    knownProof: {
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: primary.proof.publicKey,
      signature: primary.proof.signature,
    },
    knownSignatureBytes,
    tamperedProof: {
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: primary.proof.publicKey,
      signature: encodeBase64Url(tamperedSignatureBytes),
    },
  }
}

export async function validateNativeReadiness(
  provider: NativeAccountProofProvider
): Promise<boolean> {
  const vector = loadReadinessVector()
  if (!vector) return false
  try {
    const derivedPublicKey = await provider.publicKey(vector.seed)
    if (
      !constantTimeEqualBytes(derivedPublicKey, vector.expectedPublicKeyBytes)
    ) {
      return false
    }
    const knownValid = await provider.verify(
      vector.expectedPublicKeyBytes,
      vector.signingInputBytes,
      vector.knownSignatureBytes
    )
    if (!knownValid) return false

    const wrongInputValid = await provider.verify(
      vector.expectedPublicKeyBytes,
      flipFirstBit(vector.signingInputBytes),
      vector.knownSignatureBytes
    )
    if (wrongInputValid) return false

    const wrongContextInputValid = await provider.verify(
      vector.expectedPublicKeyBytes,
      encodeProofSigningInput(vector.wrongContext),
      vector.knownSignatureBytes
    )
    if (wrongContextInputValid) return false

    const tamperedSigValid = await provider.verify(
      vector.expectedPublicKeyBytes,
      vector.signingInputBytes,
      flipFirstBit(vector.knownSignatureBytes)
    )
    if (tamperedSigValid) return false

    const wrongKeyValid = await provider.verify(
      vector.wrongPublicKeyBytes,
      vector.signingInputBytes,
      vector.knownSignatureBytes
    )
    if (wrongKeyValid) return false

    const freshSignature = await provider.sign(
      vector.seed,
      vector.signingInputBytes
    )
    if (
      freshSignature.byteLength !== ACCOUNT_PROOF_PROVIDER_SIZES.signatureBytes
    ) {
      return false
    }
    const freshValid = await provider.verify(
      vector.expectedPublicKeyBytes,
      vector.signingInputBytes,
      freshSignature
    )
    if (!freshValid) return false

    const freshTamperedInputValid = await provider.verify(
      vector.expectedPublicKeyBytes,
      flipFirstBit(vector.signingInputBytes),
      freshSignature
    )
    return !freshTamperedInputValid
  } catch {
    return false
  } finally {
    vector.seed.fill(0)
  }
}

export async function validateWebReadiness(
  provider: WebAccountProofProvider
): Promise<boolean> {
  const vector = loadReadinessVector()
  if (!vector) return false
  try {
    const keypair = await provider.deriveKeypair(vector.seed)
    if (
      keypair.publicKey !== vector.expectedPublicKey ||
      keypair.privateKey.extractable !== false ||
      !constantTimeEqualBytes(
        keypair.publicKeyBytes,
        vector.expectedPublicKeyBytes
      )
    ) {
      return false
    }

    const knownValid = await provider.verifyProof(
      vector.knownProof,
      vector.context,
      vector.expectedPublicKey
    )
    if (!knownValid.ok || knownValid.publicKey !== vector.expectedPublicKey) {
      return false
    }

    const wrongContextValid = await provider.verifyProof(
      vector.knownProof,
      vector.wrongContext,
      vector.expectedPublicKey
    )
    if (wrongContextValid.ok) return false

    const tamperedSigValid = await provider.verifyProof(
      vector.tamperedProof,
      vector.context,
      vector.expectedPublicKey
    )
    if (tamperedSigValid.ok) return false

    const wrongKeyValid = await provider.verifyProof(
      vector.knownProof,
      vector.context,
      vector.wrongPublicKey
    )
    if (wrongKeyValid.ok) return false

    const freshProof = await provider.signProof(vector.context, {
      publicKey: keypair.publicKey,
      privateKey: keypair.privateKey,
    })
    if (freshProof.publicKey !== vector.expectedPublicKey) {
      return false
    }

    const freshValid = await provider.verifyProof(
      freshProof,
      vector.context,
      vector.expectedPublicKey
    )
    if (!freshValid.ok || freshValid.publicKey !== vector.expectedPublicKey) {
      return false
    }

    const freshWrongContextValid = await provider.verifyProof(
      freshProof,
      vector.wrongContext,
      vector.expectedPublicKey
    )
    return !freshWrongContextValid.ok
  } catch {
    return false
  } finally {
    vector.seed.fill(0)
  }
}
