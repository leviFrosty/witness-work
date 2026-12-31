export const PQ_PROOF_PROTOCOL_VERSION = 2 as const
export const PQ_PROOF_ALGORITHM = 'ML-DSA-65' as const
export const PQ_PROOF_DOMAIN = 'ww-pq-proof/v2' as const
export const PQ_PROOF_ML_DSA_CONTEXT = 'witness-work/pq-proof/v2' as const

export const PQ_PROOF_SIZES = Object.freeze({
  seedBytes: 32,
  publicKeyBytes: 1952,
  signatureBytes: 3309,
  publicKeyB64uLength: 2603,
  signatureB64uLength: 4412,
  spkiPublicKeyBytes: 1974,
  pkcs8SeedBytes: 54,
})

export const PQ_PROOF_LIMITS = Object.freeze({
  maxOperationLength: 64,
  maxSubjectIdLength: 128,
  maxPeerIdLength: 128,
  maxPayloadBytes: 256 * 1024,
  maxProofJsonBytes: 8 * 1024,
  maxKeyEpoch: Number.MAX_SAFE_INTEGER,
  maxKeyGeneration: Number.MAX_SAFE_INTEGER,
})

export type PqProof = {
  protocolVersion: typeof PQ_PROOF_PROTOCOL_VERSION
  publicKey: string
  signature: string
}

export type PqProofContext = {
  operation: string
  subjectId: string
  peerId?: string
  keyEpoch: number
  keyGeneration: number
  payloadBytes: Uint8Array
}

export type PqCryptoKey = {
  readonly type: string
  readonly extractable: boolean
  readonly algorithm: { readonly name: string }
  readonly usages: readonly string[]
}

export type PqSubtleCrypto = {
  importKey: (
    format: string,
    keyData: Uint8Array<ArrayBuffer> | ArrayBuffer | Record<string, unknown>,
    algorithm: { readonly name: string },
    extractable: boolean,
    keyUsages: readonly string[]
  ) => Promise<PqCryptoKey>
  exportKey: (
    format: string,
    key: PqCryptoKey
  ) => Promise<ArrayBuffer | Record<string, unknown>>
  sign: (
    algorithm: {
      readonly name: string
      readonly context?: Uint8Array<ArrayBuffer>
    },
    key: PqCryptoKey,
    data: Uint8Array<ArrayBuffer>
  ) => Promise<ArrayBuffer>
  verify: (
    algorithm: {
      readonly name: string
      readonly context?: Uint8Array<ArrayBuffer>
    },
    key: PqCryptoKey,
    signature: Uint8Array<ArrayBuffer>,
    data: Uint8Array<ArrayBuffer>
  ) => Promise<boolean>
  getPublicKey?: (
    key: PqCryptoKey,
    keyUsages: readonly string[]
  ) => Promise<PqCryptoKey>
}

export type PqProofProviderOptions = {
  subtle?: unknown
}

export type PqKeypair = {
  protocolVersion: typeof PQ_PROOF_PROTOCOL_VERSION
  algorithm: typeof PQ_PROOF_ALGORITHM
  publicKey: string
  publicKeyBytes: Uint8Array<ArrayBuffer>
  privateKey: PqCryptoKey
  publicKeyCrypto: PqCryptoKey
}

export type PqSigningKey =
  | Pick<PqKeypair, 'publicKey' | 'privateKey'>
  | { seed: Uint8Array }

export type PqProofFailureReason =
  | 'missing_proof'
  | 'invalid_proof_shape'
  | 'unsupported_version'
  | 'invalid_public_key'
  | 'invalid_signature'
  | 'invalid_trusted_key'
  | 'key_mismatch'
  | 'invalid_context'
  | 'payload_too_large'
  | 'provider_unavailable'
  | 'verification_failed'

export type PqParseProofResult =
  | { ok: true; proof: PqProof }
  | { ok: false; reason: PqProofFailureReason }

export type PqVerifyProofResult =
  | {
      ok: true
      protocolVersion: typeof PQ_PROOF_PROTOCOL_VERSION
      publicKey: string
    }
  | {
      ok: false
      reason: PqProofFailureReason
    }

export class PqProofUnsupportedError extends Error {
  readonly code = 'provider_unavailable' as const

  constructor(
    message = 'Standards-based WebCrypto ML-DSA-65 provider is unavailable in this runtime'
  ) {
    super(message)
    this.name = 'PqProofUnsupportedError'
  }
}

const B64U_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

const B64U_DECODE_TABLE = (() => {
  const table = new Int16Array(128).fill(-1)
  for (let i = 0; i < B64U_ALPHABET.length; i++) {
    table[B64U_ALPHABET.charCodeAt(i)] = i
  }
  return table
})()

const OPERATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/
const PARTICIPANT_ID_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/
const CBOR_NULL = 0xf6
const CBOR_ARRAY_8 = 0x88

const ML_DSA_65_PKCS8_SEED_PREFIX = new Uint8Array([
  0x30, 0x34, 0x02, 0x01, 0x00, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01,
  0x65, 0x03, 0x04, 0x03, 0x12, 0x04, 0x22, 0x80, 0x20,
])

const ML_DSA_65_SPKI_PREFIX = new Uint8Array([
  0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65,
  0x03, 0x04, 0x03, 0x12, 0x03, 0x82, 0x07, 0xa1, 0x00,
])

function encodeAscii(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i)
  }
  return out
}

const DOMAIN_BYTES = encodeAscii(PQ_PROOF_DOMAIN)
const ML_DSA_CONTEXT_BYTES = encodeAscii(PQ_PROOF_ML_DSA_CONTEXT)
const PROBE_SEED = new Uint8Array(PQ_PROOF_SIZES.seedBytes).fill(0x5a)
const PROBE_MESSAGE = new Uint8Array([0x01])
const PROBE_OTHER_CONTEXT = encodeAscii('witness-work/pq-proof/probe-other')

const subtleSupportCache = new WeakMap<object, Promise<boolean>>()

function toOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.byteLength)
  out.set(bytes)
  return out
}

function utf8ByteLength(text: string): number {
  let length = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      length += 1
    } else if (code < 0x800) {
      length += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        length += 4
        i += 1
      } else {
        length += 3
      }
    } else {
      length += 3
    }
  }
  return length
}

function expectedB64uLength(byteLength: number): number {
  const fullGroups = Math.floor(byteLength / 3) * 4
  const remainder = byteLength % 3
  return remainder === 0 ? fullGroups : fullGroups + remainder + 1
}

export function encodeBase64Url(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array')
  }
  let out = ''
  let i = 0
  for (; i + 2 < bytes.byteLength; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out +=
      B64U_ALPHABET[(n >> 18) & 63] +
      B64U_ALPHABET[(n >> 12) & 63] +
      B64U_ALPHABET[(n >> 6) & 63] +
      B64U_ALPHABET[n & 63]
  }
  const rest = bytes.byteLength - i
  if (rest === 1) {
    const n = bytes[i] << 16
    out += B64U_ALPHABET[(n >> 18) & 63] + B64U_ALPHABET[(n >> 12) & 63]
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8)
    out +=
      B64U_ALPHABET[(n >> 18) & 63] +
      B64U_ALPHABET[(n >> 12) & 63] +
      B64U_ALPHABET[(n >> 6) & 63]
  }
  return out
}

export function decodeStrictBase64Url(
  text: string,
  expectedBytes?: number
): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== 'string') return null
  if (expectedBytes !== undefined) {
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) return null
    if (text.length !== expectedB64uLength(expectedBytes)) return null
  }
  const remainder = text.length % 4
  if (remainder === 1) return null
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let buffer = 0
  let bits = 0
  let outIndex = 0
  let lastValue = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 128) return null
    const value = B64U_DECODE_TABLE[code]
    if (value < 0) return null
    lastValue = value
    buffer = (buffer << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[outIndex++] = (buffer >> bits) & 0xff
    }
  }
  if (remainder === 2 && (lastValue & 0x0f) !== 0) return null
  if (remainder === 3 && (lastValue & 0x03) !== 0) return null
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

function cborHeadLength(value: number): number {
  if (value <= 23) return 1
  if (value <= 0xff) return 2
  if (value <= 0xffff) return 3
  if (value <= 0xffffffff) return 5
  return 9
}

function writeCborHead(
  out: Uint8Array,
  offset: number,
  majorType: number,
  value: number
): number {
  const prefix = majorType << 5
  if (value <= 23) {
    out[offset] = prefix | value
    return offset + 1
  }
  if (value <= 0xff) {
    out[offset] = prefix | 24
    out[offset + 1] = value
    return offset + 2
  }
  if (value <= 0xffff) {
    out[offset] = prefix | 25
    out[offset + 1] = (value >>> 8) & 0xff
    out[offset + 2] = value & 0xff
    return offset + 3
  }
  if (value <= 0xffffffff) {
    out[offset] = prefix | 26
    out[offset + 1] = (value >>> 24) & 0xff
    out[offset + 2] = (value >>> 16) & 0xff
    out[offset + 3] = (value >>> 8) & 0xff
    out[offset + 4] = value & 0xff
    return offset + 5
  }
  const hi = Math.floor(value / 0x100000000)
  const lo = value >>> 0
  out[offset] = prefix | 27
  out[offset + 1] = (hi >>> 24) & 0xff
  out[offset + 2] = (hi >>> 16) & 0xff
  out[offset + 3] = (hi >>> 8) & 0xff
  out[offset + 4] = hi & 0xff
  out[offset + 5] = (lo >>> 24) & 0xff
  out[offset + 6] = (lo >>> 16) & 0xff
  out[offset + 7] = (lo >>> 8) & 0xff
  out[offset + 8] = lo & 0xff
  return offset + 9
}

function validateContext(
  context: unknown
):
  | { ok: true; value: PqProofContext }
  | { ok: false; reason: 'invalid_context' | 'payload_too_large' } {
  if (!isPlainObject(context)) {
    return { ok: false, reason: 'invalid_context' }
  }
  const {
    operation,
    subjectId,
    peerId,
    keyEpoch,
    keyGeneration,
    payloadBytes,
  } = context
  if (
    typeof operation !== 'string' ||
    operation.length === 0 ||
    operation.length > PQ_PROOF_LIMITS.maxOperationLength ||
    !OPERATION_PATTERN.test(operation)
  ) {
    return { ok: false, reason: 'invalid_context' }
  }
  if (
    typeof subjectId !== 'string' ||
    subjectId.length === 0 ||
    subjectId.length > PQ_PROOF_LIMITS.maxSubjectIdLength ||
    !PARTICIPANT_ID_PATTERN.test(subjectId)
  ) {
    return { ok: false, reason: 'invalid_context' }
  }
  if (
    peerId !== undefined &&
    (typeof peerId !== 'string' ||
      peerId.length === 0 ||
      peerId.length > PQ_PROOF_LIMITS.maxPeerIdLength ||
      !PARTICIPANT_ID_PATTERN.test(peerId))
  ) {
    return { ok: false, reason: 'invalid_context' }
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < 0 ||
    keyEpoch > PQ_PROOF_LIMITS.maxKeyEpoch
  ) {
    return { ok: false, reason: 'invalid_context' }
  }
  if (
    typeof keyGeneration !== 'number' ||
    !Number.isSafeInteger(keyGeneration) ||
    keyGeneration < 0 ||
    keyGeneration > PQ_PROOF_LIMITS.maxKeyGeneration
  ) {
    return { ok: false, reason: 'invalid_context' }
  }
  if (!(payloadBytes instanceof Uint8Array)) {
    return { ok: false, reason: 'invalid_context' }
  }
  if (payloadBytes.byteLength > PQ_PROOF_LIMITS.maxPayloadBytes) {
    return { ok: false, reason: 'payload_too_large' }
  }
  return {
    ok: true,
    value: {
      operation,
      subjectId,
      ...(peerId !== undefined ? { peerId } : {}),
      keyEpoch,
      keyGeneration,
      payloadBytes,
    },
  }
}

function encodeValidatedSigningInput(
  context: PqProofContext
): Uint8Array<ArrayBuffer> {
  const operationBytes = encodeAscii(context.operation)
  const subjectIdBytes = encodeAscii(context.subjectId)
  const peerIdBytes =
    context.peerId !== undefined ? encodeAscii(context.peerId) : null
  const payloadLength = context.payloadBytes.byteLength

  const totalLength =
    1 +
    cborHeadLength(DOMAIN_BYTES.byteLength) +
    DOMAIN_BYTES.byteLength +
    cborHeadLength(PQ_PROOF_PROTOCOL_VERSION) +
    cborHeadLength(operationBytes.byteLength) +
    operationBytes.byteLength +
    cborHeadLength(subjectIdBytes.byteLength) +
    subjectIdBytes.byteLength +
    (peerIdBytes !== null
      ? cborHeadLength(peerIdBytes.byteLength) + peerIdBytes.byteLength
      : 1) +
    cborHeadLength(context.keyEpoch) +
    cborHeadLength(context.keyGeneration) +
    cborHeadLength(payloadLength) +
    payloadLength

  const out = new Uint8Array(totalLength)
  let offset = 0
  out[offset++] = CBOR_ARRAY_8

  offset = writeCborHead(out, offset, 3, DOMAIN_BYTES.byteLength)
  out.set(DOMAIN_BYTES, offset)
  offset += DOMAIN_BYTES.byteLength

  offset = writeCborHead(out, offset, 0, PQ_PROOF_PROTOCOL_VERSION)

  offset = writeCborHead(out, offset, 3, operationBytes.byteLength)
  out.set(operationBytes, offset)
  offset += operationBytes.byteLength

  offset = writeCborHead(out, offset, 3, subjectIdBytes.byteLength)
  out.set(subjectIdBytes, offset)
  offset += subjectIdBytes.byteLength

  if (peerIdBytes !== null) {
    offset = writeCborHead(out, offset, 3, peerIdBytes.byteLength)
    out.set(peerIdBytes, offset)
    offset += peerIdBytes.byteLength
  } else {
    out[offset++] = CBOR_NULL
  }

  offset = writeCborHead(out, offset, 0, context.keyEpoch)
  offset = writeCborHead(out, offset, 0, context.keyGeneration)

  offset = writeCborHead(out, offset, 2, payloadLength)
  out.set(context.payloadBytes, offset)
  return out
}

export function encodeProofSigningInput(
  context: PqProofContext
): Uint8Array<ArrayBuffer> {
  const checked = validateContext(context)
  if (!checked.ok) {
    throw new RangeError(`Invalid PQ proof context (${checked.reason})`)
  }
  return encodeValidatedSigningInput(checked.value)
}

export function wrapMlDsa65SeedAsPkcs8(
  seed: Uint8Array
): Uint8Array<ArrayBuffer> {
  if (!(seed instanceof Uint8Array)) {
    throw new TypeError('ML-DSA-65 seed must be a Uint8Array')
  }
  if (seed.byteLength !== PQ_PROOF_SIZES.seedBytes) {
    throw new RangeError(
      `ML-DSA-65 seed must be ${PQ_PROOF_SIZES.seedBytes} bytes`
    )
  }
  const out = new Uint8Array(PQ_PROOF_SIZES.pkcs8SeedBytes)
  out.set(ML_DSA_65_PKCS8_SEED_PREFIX, 0)
  out.set(seed, ML_DSA_65_PKCS8_SEED_PREFIX.byteLength)
  return out
}

export function wrapMlDsa65PublicKeyAsSpki(
  publicKeyBytes: Uint8Array
): Uint8Array<ArrayBuffer> {
  if (!(publicKeyBytes instanceof Uint8Array)) {
    throw new TypeError('ML-DSA-65 public key must be a Uint8Array')
  }
  if (publicKeyBytes.byteLength !== PQ_PROOF_SIZES.publicKeyBytes) {
    throw new RangeError(
      `ML-DSA-65 public key must be ${PQ_PROOF_SIZES.publicKeyBytes} bytes`
    )
  }
  const out = new Uint8Array(PQ_PROOF_SIZES.spkiPublicKeyBytes)
  out.set(ML_DSA_65_SPKI_PREFIX, 0)
  out.set(publicKeyBytes, ML_DSA_65_SPKI_PREFIX.byteLength)
  return out
}

export function unwrapMlDsa65PublicKeyFromSpki(
  spkiBytes: Uint8Array
): Uint8Array<ArrayBuffer> | null {
  if (
    !(spkiBytes instanceof Uint8Array) ||
    spkiBytes.byteLength !== PQ_PROOF_SIZES.spkiPublicKeyBytes
  ) {
    return null
  }
  const prefix = spkiBytes.subarray(0, ML_DSA_65_SPKI_PREFIX.byteLength)
  if (!constantTimeEqualBytes(prefix, ML_DSA_65_SPKI_PREFIX)) {
    return null
  }
  return toOwnedBytes(spkiBytes.subarray(ML_DSA_65_SPKI_PREFIX.byteLength))
}

function asSubtleCrypto(candidate: unknown): PqSubtleCrypto | null {
  if (candidate === null || typeof candidate !== 'object') return null
  const record = candidate as Record<string, unknown>
  if (
    typeof record.importKey !== 'function' ||
    typeof record.exportKey !== 'function' ||
    typeof record.sign !== 'function' ||
    typeof record.verify !== 'function'
  ) {
    return null
  }
  return candidate as PqSubtleCrypto
}

function readGlobalSubtle(): unknown {
  const host = globalThis as {
    readonly crypto?: { readonly subtle?: unknown }
  }
  return host.crypto?.subtle
}

function resolveSubtle(
  options?: PqProofProviderOptions
): PqSubtleCrypto | null {
  if (options && hasOwn(options as Record<string, unknown>, 'subtle')) {
    return asSubtleCrypto(options.subtle)
  }
  return asSubtleCrypto(readGlobalSubtle())
}

async function importPrivateKeyFromSeed(
  subtle: PqSubtleCrypto,
  seed: Uint8Array<ArrayBuffer>
): Promise<PqCryptoKey> {
  const algorithm = { name: PQ_PROOF_ALGORITHM }
  try {
    return await subtle.importKey('raw-seed', seed, algorithm, false, ['sign'])
  } catch {
    const pkcs8 = wrapMlDsa65SeedAsPkcs8(seed)
    try {
      return await subtle.importKey('pkcs8', pkcs8, algorithm, false, ['sign'])
    } finally {
      pkcs8.fill(0)
    }
  }
}

async function importPublicKeyBytes(
  subtle: PqSubtleCrypto,
  publicKeyBytes: Uint8Array<ArrayBuffer>
): Promise<PqCryptoKey> {
  const algorithm = { name: PQ_PROOF_ALGORITHM }
  try {
    return await subtle.importKey(
      'raw-public',
      publicKeyBytes,
      algorithm,
      false,
      ['verify']
    )
  } catch {
    const spki = wrapMlDsa65PublicKeyAsSpki(publicKeyBytes)
    return await subtle.importKey('spki', spki, algorithm, false, ['verify'])
  }
}

async function extractPublicKeyFromPrivateKey(
  subtle: PqSubtleCrypto,
  privateKey: PqCryptoKey
): Promise<{
  publicKeyBytes: Uint8Array<ArrayBuffer>
  publicKeyCrypto: PqCryptoKey
}> {
  if (typeof subtle.getPublicKey !== 'function') {
    throw new PqProofUnsupportedError(
      'WebCrypto ML-DSA-65 provider does not support non-extractable public key derivation'
    )
  }
  const publicKeyCrypto = await subtle.getPublicKey(privateKey, ['verify'])
  try {
    const raw = await subtle.exportKey('raw-public', publicKeyCrypto)
    if (
      raw instanceof ArrayBuffer &&
      raw.byteLength === PQ_PROOF_SIZES.publicKeyBytes
    ) {
      return {
        publicKeyBytes: new Uint8Array(raw),
        publicKeyCrypto,
      }
    }
  } catch {
    void 0
  }
  const spki = await subtle.exportKey('spki', publicKeyCrypto)
  if (spki instanceof ArrayBuffer) {
    const unwrapped = unwrapMlDsa65PublicKeyFromSpki(new Uint8Array(spki))
    if (unwrapped) {
      return {
        publicKeyBytes: unwrapped,
        publicKeyCrypto,
      }
    }
  }
  throw new PqProofUnsupportedError(
    'WebCrypto ML-DSA-65 provider did not export a valid public key'
  )
}

async function runMlDsa65CapabilityProbe(
  subtle: PqSubtleCrypto
): Promise<boolean> {
  if (typeof subtle.getPublicKey !== 'function') {
    return false
  }
  const seedCopy = toOwnedBytes(PROBE_SEED)
  try {
    const privateKey = await importPrivateKeyFromSeed(subtle, seedCopy)
    if (privateKey.extractable !== false) {
      return false
    }
    const { publicKeyBytes, publicKeyCrypto } =
      await extractPublicKeyFromPrivateKey(subtle, privateKey)
    if (publicKeyBytes.byteLength !== PQ_PROOF_SIZES.publicKeyBytes) {
      return false
    }
    const sigBuffer = await subtle.sign(
      { name: PQ_PROOF_ALGORITHM, context: ML_DSA_CONTEXT_BYTES },
      privateKey,
      PROBE_MESSAGE
    )
    if (
      !(sigBuffer instanceof ArrayBuffer) ||
      sigBuffer.byteLength !== PQ_PROOF_SIZES.signatureBytes
    ) {
      return false
    }
    const sigBytes = new Uint8Array(sigBuffer)
    const validSameCtx = await subtle.verify(
      { name: PQ_PROOF_ALGORITHM, context: ML_DSA_CONTEXT_BYTES },
      publicKeyCrypto,
      sigBytes,
      PROBE_MESSAGE
    )
    if (!validSameCtx) return false
    const validWrongCtx = await subtle.verify(
      { name: PQ_PROOF_ALGORITHM, context: PROBE_OTHER_CONTEXT },
      publicKeyCrypto,
      sigBytes,
      PROBE_MESSAGE
    )
    if (validWrongCtx) return false
    const validNoCtx = await subtle.verify(
      { name: PQ_PROOF_ALGORITHM },
      publicKeyCrypto,
      sigBytes,
      PROBE_MESSAGE
    )
    return !validNoCtx
  } catch {
    return false
  } finally {
    seedCopy.fill(0)
  }
}

export async function isPqProofSupported(
  options?: PqProofProviderOptions
): Promise<boolean> {
  const subtle = resolveSubtle(options)
  if (!subtle) return false
  const cached = subtleSupportCache.get(subtle)
  if (cached) return cached
  const probe = runMlDsa65CapabilityProbe(subtle)
  subtleSupportCache.set(subtle, probe)
  return probe
}

async function requireSupportedSubtle(
  options?: PqProofProviderOptions
): Promise<PqSubtleCrypto> {
  const subtle = resolveSubtle(options)
  if (!subtle || !(await isPqProofSupported({ subtle }))) {
    throw new PqProofUnsupportedError()
  }
  return subtle
}

export async function derivePqKeypairFromSeed(
  seed: Uint8Array,
  options?: PqProofProviderOptions
): Promise<PqKeypair> {
  if (!(seed instanceof Uint8Array)) {
    throw new TypeError('ML-DSA-65 seed must be a Uint8Array')
  }
  if (seed.byteLength !== PQ_PROOF_SIZES.seedBytes) {
    throw new RangeError(
      `ML-DSA-65 seed must be ${PQ_PROOF_SIZES.seedBytes} bytes`
    )
  }
  const seedCopy = toOwnedBytes(seed)
  try {
    const subtle = await requireSupportedSubtle(options)
    const privateKey = await importPrivateKeyFromSeed(subtle, seedCopy)
    if (privateKey.extractable !== false) {
      throw new PqProofUnsupportedError(
        'WebCrypto ML-DSA-65 provider did not honor non-extractable private keys'
      )
    }
    const { publicKeyBytes, publicKeyCrypto } =
      await extractPublicKeyFromPrivateKey(subtle, privateKey)
    return {
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      algorithm: PQ_PROOF_ALGORITHM,
      publicKey: encodeBase64Url(publicKeyBytes),
      publicKeyBytes,
      privateKey,
      publicKeyCrypto,
    }
  } finally {
    seedCopy.fill(0)
  }
}

function parseProofInternal(value: unknown):
  | {
      ok: true
      proof: PqProof
      publicKeyBytes: Uint8Array<ArrayBuffer>
      signatureBytes: Uint8Array<ArrayBuffer>
    }
  | { ok: false; reason: PqProofFailureReason } {
  if (value === null || value === undefined) {
    return { ok: false, reason: 'missing_proof' }
  }
  if (!isPlainObject(value)) {
    return { ok: false, reason: 'invalid_proof_shape' }
  }
  if (!hasOwn(value, 'protocolVersion')) {
    return { ok: false, reason: 'unsupported_version' }
  }
  if (value.protocolVersion !== PQ_PROOF_PROTOCOL_VERSION) {
    return { ok: false, reason: 'unsupported_version' }
  }
  const keys = Object.keys(value)
  if (
    keys.length !== 3 ||
    !hasOwn(value, 'publicKey') ||
    !hasOwn(value, 'signature')
  ) {
    return { ok: false, reason: 'invalid_proof_shape' }
  }
  if (typeof value.publicKey !== 'string') {
    return { ok: false, reason: 'invalid_public_key' }
  }
  const publicKeyBytes = decodeStrictBase64Url(
    value.publicKey,
    PQ_PROOF_SIZES.publicKeyBytes
  )
  if (!publicKeyBytes) {
    return { ok: false, reason: 'invalid_public_key' }
  }
  if (typeof value.signature !== 'string') {
    return { ok: false, reason: 'invalid_signature' }
  }
  const signatureBytes = decodeStrictBase64Url(
    value.signature,
    PQ_PROOF_SIZES.signatureBytes
  )
  if (!signatureBytes) {
    return { ok: false, reason: 'invalid_signature' }
  }
  return {
    ok: true,
    proof: {
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: value.publicKey,
      signature: value.signature,
    },
    publicKeyBytes,
    signatureBytes,
  }
}

export function parseProof(value: unknown): PqParseProofResult {
  const parsed = parseProofInternal(value)
  if (!parsed.ok) return parsed
  return { ok: true, proof: parsed.proof }
}

export function parseProofJson(text: string): PqParseProofResult {
  if (typeof text !== 'string') {
    return { ok: false, reason: 'invalid_proof_shape' }
  }
  if (text.length === 0) {
    return { ok: false, reason: 'missing_proof' }
  }
  if (utf8ByteLength(text) > PQ_PROOF_LIMITS.maxProofJsonBytes) {
    return { ok: false, reason: 'payload_too_large' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'invalid_proof_shape' }
  }
  return parseProof(parsed)
}

function isCryptoKeyLike(value: unknown): value is PqCryptoKey {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.type === 'string' &&
    typeof record.extractable === 'boolean' &&
    record.algorithm !== null &&
    typeof record.algorithm === 'object' &&
    Array.isArray(record.usages)
  )
}

export async function signProof(
  context: PqProofContext,
  signingKey: PqSigningKey,
  options?: PqProofProviderOptions
): Promise<PqProof> {
  const checked = validateContext(context)
  if (!checked.ok) {
    throw new RangeError(`Invalid PQ proof context (${checked.reason})`)
  }
  if (!isPlainObject(signingKey)) {
    throw new TypeError('Invalid PQ signing key')
  }
  const signingInput = encodeValidatedSigningInput(checked.value)
  let seedCopy: Uint8Array<ArrayBuffer> | null = null
  let providedPublicKey: string | null = null
  let providedPrivateKey: PqCryptoKey | null = null
  if ('seed' in signingKey) {
    if (!(signingKey.seed instanceof Uint8Array)) {
      throw new TypeError('ML-DSA-65 seed must be a Uint8Array')
    }
    if (signingKey.seed.byteLength !== PQ_PROOF_SIZES.seedBytes) {
      throw new RangeError(
        `ML-DSA-65 seed must be ${PQ_PROOF_SIZES.seedBytes} bytes`
      )
    }
    seedCopy = toOwnedBytes(signingKey.seed)
  } else {
    if (
      typeof signingKey.publicKey !== 'string' ||
      !decodeStrictBase64Url(
        signingKey.publicKey,
        PQ_PROOF_SIZES.publicKeyBytes
      )
    ) {
      throw new RangeError('Invalid ML-DSA-65 publicKey in signing key')
    }
    if (
      !isCryptoKeyLike(signingKey.privateKey) ||
      signingKey.privateKey.type !== 'private' ||
      signingKey.privateKey.algorithm.name !== PQ_PROOF_ALGORITHM ||
      !signingKey.privateKey.usages.includes('sign')
    ) {
      throw new TypeError('Invalid ML-DSA-65 privateKey in signing key')
    }
    providedPublicKey = signingKey.publicKey
    providedPrivateKey = signingKey.privateKey
  }
  try {
    const subtle = await requireSupportedSubtle(options)
    let publicKey: string
    let privateKey: PqCryptoKey
    if (seedCopy !== null) {
      const derived = await derivePqKeypairFromSeed(seedCopy, { subtle })
      publicKey = derived.publicKey
      privateKey = derived.privateKey
    } else {
      publicKey = providedPublicKey!
      privateKey = providedPrivateKey!
    }
    const signatureBuffer = await subtle.sign(
      { name: PQ_PROOF_ALGORITHM, context: ML_DSA_CONTEXT_BYTES },
      privateKey,
      signingInput
    )
    if (
      !(signatureBuffer instanceof ArrayBuffer) ||
      signatureBuffer.byteLength !== PQ_PROOF_SIZES.signatureBytes
    ) {
      throw new PqProofUnsupportedError(
        'WebCrypto ML-DSA-65 provider returned an invalid signature length'
      )
    }
    return {
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey,
      signature: encodeBase64Url(new Uint8Array(signatureBuffer)),
    }
  } finally {
    if (seedCopy !== null) {
      seedCopy.fill(0)
    }
  }
}

function decodeTrustedPublicKey(
  trustedPublicKey: string | Uint8Array
): Uint8Array<ArrayBuffer> | null {
  if (typeof trustedPublicKey === 'string') {
    return decodeStrictBase64Url(
      trustedPublicKey,
      PQ_PROOF_SIZES.publicKeyBytes
    )
  }
  if (
    trustedPublicKey instanceof Uint8Array &&
    trustedPublicKey.byteLength === PQ_PROOF_SIZES.publicKeyBytes
  ) {
    return toOwnedBytes(trustedPublicKey)
  }
  return null
}

export async function verifyProof(
  proof: unknown,
  context: PqProofContext,
  trustedPublicKey: string | Uint8Array,
  options?: PqProofProviderOptions
): Promise<PqVerifyProofResult> {
  const parsed = parseProofInternal(proof)
  if (!parsed.ok) {
    return parsed
  }
  const trustedKeyBytes = decodeTrustedPublicKey(trustedPublicKey)
  if (!trustedKeyBytes) {
    return { ok: false, reason: 'invalid_trusted_key' }
  }
  if (!constantTimeEqualBytes(parsed.publicKeyBytes, trustedKeyBytes)) {
    return { ok: false, reason: 'key_mismatch' }
  }
  const checked = validateContext(context)
  if (!checked.ok) {
    return checked
  }
  const signingInput = encodeValidatedSigningInput(checked.value)
  const subtle = resolveSubtle(options)
  if (!subtle || !(await isPqProofSupported({ subtle }))) {
    return { ok: false, reason: 'provider_unavailable' }
  }
  try {
    const publicKeyCrypto = await importPublicKeyBytes(subtle, trustedKeyBytes)
    const valid = await subtle.verify(
      { name: PQ_PROOF_ALGORITHM, context: ML_DSA_CONTEXT_BYTES },
      publicKeyCrypto,
      parsed.signatureBytes,
      signingInput
    )
    if (!valid) {
      return { ok: false, reason: 'verification_failed' }
    }
    return {
      ok: true,
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: parsed.proof.publicKey,
    }
  } catch {
    return { ok: false, reason: 'verification_failed' }
  }
}
