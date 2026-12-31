import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { concatBytes, fromB64u, fromUtf8, toB64u, utf8 } from '@/lib/bytes'
import { canonicalJson } from '@/lib/canonicalJson'
import {
  ACCOUNT_ID_PATTERN,
  ATTEMPT_ID_PATTERN,
  CHALLENGE_PATTERN,
  CONTINUITY_MIGRATION_VERSION,
  PROBE_OBJECT_TOKEN_PATTERN,
} from '@/lib/serverAccount/continuity/types'

const BLOB_VERSION = 1
const NONCE_LENGTH = 24
const TAG_LENGTH = 16
const KEY_LENGTH = 32

const CHECKPOINT_KEY_LABEL = 'ww-account/v1/continuity-checkpoint'
const PROBE_KEY_LABEL = 'ww-account/v1/continuity-probe'
const LOCAL_DIGEST_PREFIX = 'ww-continuity/v1/local-digest\n'
const KEY_IDENTITY_PREFIX = 'ww-continuity/v1/local-key-identity\n'

export class ContinuityBindingValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContinuityBindingValidationError'
  }
}

export function isValidAccountId(value: unknown): value is string {
  return typeof value === 'string' && ACCOUNT_ID_PATTERN.test(value)
}

export function assertValidAccountId(
  accountId: unknown
): asserts accountId is string {
  if (!isValidAccountId(accountId)) {
    throw new ContinuityBindingValidationError('Invalid accountId format')
  }
}

export function isValidAttemptId(value: unknown): value is string {
  return typeof value === 'string' && ATTEMPT_ID_PATTERN.test(value)
}

export function assertValidAttemptId(
  attemptId: unknown
): asserts attemptId is string {
  if (!isValidAttemptId(attemptId)) {
    throw new ContinuityBindingValidationError('Invalid attemptId format')
  }
}

export function isValidChallenge(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE_PATTERN.test(value)
}

export function isValidProbeObjectToken(value: unknown): value is string {
  return typeof value === 'string' && PROBE_OBJECT_TOKEN_PATTERN.test(value)
}

export function assertValidContinuityBinding(input: {
  accountId?: unknown
  attemptId: unknown
  challenge: unknown
  migrationVersion: unknown
  probeObjectToken?: unknown
}): void {
  if (input.accountId !== undefined) {
    assertValidAccountId(input.accountId)
  }
  assertValidAttemptId(input.attemptId)
  if (!isValidChallenge(input.challenge)) {
    throw new ContinuityBindingValidationError('Invalid challenge format')
  }
  if (input.migrationVersion !== CONTINUITY_MIGRATION_VERSION) {
    throw new ContinuityBindingValidationError('Unsupported migrationVersion')
  }
  if (
    input.probeObjectToken !== undefined &&
    !isValidProbeObjectToken(input.probeObjectToken)
  ) {
    throw new ContinuityBindingValidationError(
      'Invalid probeObjectToken format'
    )
  }
}

function deriveScopedKey(accountKey: Uint8Array, label: string): Uint8Array {
  if (accountKey.length !== KEY_LENGTH)
    throw new Error('Account key must be 32 bytes')
  return hkdf(sha256, accountKey, new Uint8Array(0), utf8(label), KEY_LENGTH)
}

export function deriveCheckpointKey(accountKey: Uint8Array): Uint8Array {
  return deriveScopedKey(accountKey, CHECKPOINT_KEY_LABEL)
}

export function deriveProbeKey(accountKey: Uint8Array): Uint8Array {
  return deriveScopedKey(accountKey, PROBE_KEY_LABEL)
}

export function localKeyIdentityDigest(accountKey: Uint8Array): string {
  if (accountKey.length !== KEY_LENGTH)
    throw new Error('Account key must be 32 bytes')
  return toB64u(sha256(concatBytes(utf8(KEY_IDENTITY_PREFIX), accountKey)))
}

export function zeroizeBytes(bytes: Uint8Array | null | undefined): void {
  if (!bytes) return
  bytes.fill(0)
}

export function localBytesDigest(domain: string, bytes: Uint8Array): string {
  return toB64u(
    sha256(concatBytes(utf8(`${LOCAL_DIGEST_PREFIX}${domain}\n`), bytes))
  )
}

export function localValueDigest(domain: string, value: unknown): string {
  return localBytesDigest(domain, utf8(canonicalJson(value)))
}

export function sealEnvelope(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
  nonce: Uint8Array
): Uint8Array {
  if (key.length !== KEY_LENGTH) throw new Error('Key must be 32 bytes')
  if (nonce.length !== NONCE_LENGTH) throw new Error('Nonce must be 24 bytes')
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext)
  return concatBytes(new Uint8Array([BLOB_VERSION]), nonce, ciphertext)
}

export function openEnvelope(
  key: Uint8Array,
  blob: Uint8Array,
  aad: Uint8Array
): Uint8Array {
  if (key.length !== KEY_LENGTH) throw new Error('Key must be 32 bytes')
  if (blob.length < 1 + NONCE_LENGTH + TAG_LENGTH || blob[0] !== BLOB_VERSION)
    throw new Error('Malformed continuity envelope')
  const nonce = blob.subarray(1, 1 + NONCE_LENGTH)
  return xchacha20poly1305(key, nonce, aad).decrypt(
    blob.subarray(1 + NONCE_LENGTH)
  )
}

export function sealJsonEnvelope(
  key: Uint8Array,
  value: unknown,
  aad: Uint8Array,
  nonce: Uint8Array
): string {
  return toB64u(sealEnvelope(key, utf8(JSON.stringify(value)), aad, nonce))
}

export function openJsonEnvelope<T>(
  key: Uint8Array,
  sealed: string,
  aad: Uint8Array
): T {
  const bytes = openEnvelope(key, fromB64u(sealed), aad)
  return JSON.parse(fromUtf8(bytes)) as T
}
