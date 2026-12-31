import { eq } from 'drizzle-orm'
import {
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  decodeStrictBase64Url,
  verifyProof,
  type PqProofContext,
  type PqProofProviderOptions,
} from '@shared/pq/proofs'
import { bytesToBase64Url, sha256Bytes } from '../crypto'
import { accountInboxes, accountProofs, accounts } from '../accounts/schema'
import { findSuccessorAccount } from '../accounts/inboxSuccessors'
import type { AccountsDb } from '../accounts/store'
import {
  fail,
  isPlainObject,
  ok,
  type BuddiesFailure,
  type BuddiesResult,
} from './contracts'

/**
 * Post-quantum (v2 ML-DSA-65) signed `inbox/sync` read path for the iOS
 * Notification Service Extension only.
 *
 * The extension cannot hold the app's rotating bearer refresh token without
 * racing the app, and must never hold account session, root, or account
 * signing credentials. Instead, once an inbox has a committed dedicated
 * ML-DSA-65 owner credential in `BuddyInbox` (`owner_proof`, separate from
 * both the stable Ed25519 `meta.owner_pub` identity and the account's
 * `account_proofs.public_key`), the extension signs the exact
 * `InboxFetch.payload` bytes with that dedicated key.
 *
 * Dormant by design: no public setter or activation path writes `owner_proof`.
 * Both D1 (`account_proofs`) and the inbox DO (`owner_proof`) must hold
 * matching committed state; missing, revoked, retired, or mismatched state
 * fails closed.
 */

export const BUDDIES_INBOX_SYNC_PQ_OP = 'buddies/inbox/sync' as const

/**
 * Ceiling on decoded `payload` JSON bytes for v2 `inbox/sync`. The Swift
 * extension's `InboxFetch.payload` is ~110 bytes; 4 KiB leaves wide JSON
 * formatting headroom while keeping ML-DSA-65 verification inputs bounded.
 */
export const BUDDIES_PQ_SYNC_MAX_PAYLOAD_BYTES = 4 * 1024

/** Maximum unpadded base64url characters for `BUDDIES_PQ_SYNC_MAX_PAYLOAD_BYTES`. */
const MAX_PAYLOAD_B64U_CHARS = Math.ceil(
  (BUDDIES_PQ_SYNC_MAX_PAYLOAD_BYTES * 4) / 3
)

/**
 * Dormant committed dedicated owner credential table in `BuddyInbox` DO
 * SQLite. Not created in `SCHEMA` and never written by any public route or
 * RPC setter yet; tests seed it directly. A wipe (`deleteAllThen`) clears it
 * while preserving `owner_tombstone` (the stable hash of `meta.owner_pub`).
 */
export const OWNER_PROOF_SCHEMA = `CREATE TABLE IF NOT EXISTS owner_proof (
   singleton       INTEGER PRIMARY KEY CHECK (singleton = 1),
   minimum_version INTEGER NOT NULL DEFAULT 2 CHECK (minimum_version >= 2),
   public_key      TEXT NOT NULL,
   key_generation  INTEGER NOT NULL CHECK (key_generation > 0),
   key_epoch       INTEGER NOT NULL CHECK (key_epoch >= 0),
   committed_at    INTEGER NOT NULL,
   revoked_at      INTEGER
 )`

export interface PqOwnerSyncWireEnvelope {
  protocolVersion: typeof PQ_PROOF_PROTOCOL_VERSION
  accountId: string
  keyEpoch: number
  keyGeneration: number
  payload: string
  proof: string
}

export interface PqOwnerSyncCall {
  accountId: string
  keyEpoch: number
  keyGeneration: number
  inboxId: string
  since: number
  ts: number
  nonce: string
  /** Exact decoded `payload` bytes signed by the extension (never re-serialized). */
  payloadBytes: Uint8Array<ArrayBuffer>
  /** Unpadded base64url ML-DSA-65 signature (3309 bytes). */
  proof: string
}

/**
 * Authoritative D1 account state for a v2 `inbox/sync`, read fresh from
 * `ACCOUNTS_DB` by the Worker and passed to `BuddyInbox.syncPq`.
 */
export interface PqOwnerSyncAuthority {
  accountId: string
  keyEpoch: number
  minimumVersion: typeof PQ_PROOF_PROTOCOL_VERSION
  accountSuspended: boolean
  /**
   * `b64u(SHA-256(account_proofs.public_key))`: lets the DO refuse if its
   * committed dedicated key matches the account signing key without passing
   * the account's public key into the DO.
   */
  accountProofKeyHash: string
}

export type CommittedOwnerProof = {
  minimumVersion: number
  publicKey: string
  keyGeneration: number
  keyEpoch: number
  committedAt: number
  revokedAt: number | null
}

const PQ_ENVELOPE_KEYS = new Set([
  'protocolVersion',
  'accountId',
  'keyEpoch',
  'keyGeneration',
  'payload',
  'proof',
])

const PQ_PAYLOAD_KEYS = new Set(['inboxId', 'since', 'ts', 'nonce'])

const KEY_CHANGED: BuddiesFailure = {
  ok: false,
  error: 'unauthorized',
  reason: 'key_changed',
}

const encoder = new TextEncoder()

/**
 * Strictly parses the exact v2 `inbox/sync` JSON envelope:
 * `{ protocolVersion: 2, accountId, keyEpoch, keyGeneration, payload, proof }`
 * where `payload` decodes to `{ inboxId, since, ts, nonce }` (matching
 * `targets/notification-service/BuddiesInboxFetch.swift` `InboxFetch.payload`).
 *
 * Rejects extra/missing/mixed fields, non-canonical base64url, non-safe
 * integers, UTF-8 BOMs, invalid UTF-8, and oversized payloads. Never reads any
 * public key from the request.
 */
export const parsePqOwnerSyncEnvelope = (
  body: unknown
): BuddiesResult<PqOwnerSyncCall> => {
  if (!isPlainObject(body)) return fail('bad_request')
  const keys = Object.keys(body)
  if (
    keys.length !== PQ_ENVELOPE_KEYS.size ||
    keys.some((key) => !PQ_ENVELOPE_KEYS.has(key))
  ) {
    return fail('bad_request')
  }
  if (body.protocolVersion !== PQ_PROOF_PROTOCOL_VERSION) {
    return fail('bad_request')
  }
  const { accountId, keyEpoch, keyGeneration, payload, proof } = body
  if (
    typeof accountId !== 'string' ||
    decodeStrictBase64Url(accountId, 16) === null
  ) {
    return fail('bad_request')
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < 0
  ) {
    return fail('bad_request')
  }
  if (
    typeof keyGeneration !== 'number' ||
    !Number.isSafeInteger(keyGeneration) ||
    keyGeneration <= 0
  ) {
    return fail('bad_request')
  }
  if (
    typeof payload !== 'string' ||
    payload.length === 0 ||
    payload.length > MAX_PAYLOAD_B64U_CHARS
  ) {
    return fail('bad_request')
  }
  if (typeof proof !== 'string') {
    return fail('bad_request')
  }
  if (decodeStrictBase64Url(proof, PQ_PROOF_SIZES.signatureBytes) === null) {
    return fail('bad_signature')
  }

  const payloadBytes = decodeStrictBase64Url(payload)
  if (
    !payloadBytes ||
    payloadBytes.byteLength === 0 ||
    payloadBytes.byteLength > BUDDIES_PQ_SYNC_MAX_PAYLOAD_BYTES
  ) {
    return fail('bad_request')
  }

  let decoded: unknown
  try {
    decoded = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        payloadBytes
      )
    )
  } catch {
    return fail('bad_request')
  }
  if (!isPlainObject(decoded)) return fail('bad_request')
  const payloadKeys = Object.keys(decoded)
  if (
    payloadKeys.length !== PQ_PAYLOAD_KEYS.size ||
    payloadKeys.some((key) => !PQ_PAYLOAD_KEYS.has(key))
  ) {
    return fail('bad_request')
  }
  const { inboxId, since, ts, nonce } = decoded
  if (
    typeof inboxId !== 'string' ||
    decodeStrictBase64Url(inboxId, 16) === null
  ) {
    return fail('bad_request')
  }
  if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < 0) {
    return fail('bad_request')
  }
  if (typeof ts !== 'number' || !Number.isSafeInteger(ts)) {
    return fail('bad_request')
  }
  if (
    typeof nonce !== 'string' ||
    decodeStrictBase64Url(nonce, 16) === null
  ) {
    return fail('bad_request')
  }

  return ok({
    accountId,
    keyEpoch,
    keyGeneration,
    inboxId,
    since,
    ts,
    nonce,
    payloadBytes,
    proof,
  })
}

/** Builds the canonical `PqProofContext` for v2 `inbox/sync`. */
export const pqOwnerSyncContext = (
  call: Pick<
    PqOwnerSyncCall,
    'inboxId' | 'accountId' | 'keyEpoch' | 'keyGeneration' | 'payloadBytes'
  >
): PqProofContext => ({
  operation: BUDDIES_INBOX_SYNC_PQ_OP,
  subjectId: call.inboxId,
  peerId: call.accountId,
  keyEpoch: call.keyEpoch,
  keyGeneration: call.keyGeneration,
  payloadBytes: call.payloadBytes,
})

/**
 * Verifies a v2 `inbox/sync` ML-DSA-65 proof strictly against `trustedPublicKey`
 * from DO storage using `@shared/pq/proofs` `verifyProof`.
 */
export const verifyCommittedOwnerSyncProof = async (
  call: PqOwnerSyncCall,
  trustedPublicKey: string,
  options?: PqProofProviderOptions
): Promise<BuddiesResult<true>> => {
  const verified = await verifyProof(
    {
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: trustedPublicKey,
      signature: call.proof,
    },
    pqOwnerSyncContext(call),
    trustedPublicKey,
    options
  )
  if (verified.ok) return ok(true)
  if (verified.reason === 'provider_unavailable') return fail('unavailable')
  if (verified.reason === 'payload_too_large') return fail('bad_request')
  return fail('bad_signature')
}

export const hashPqPublicKey = async (publicKey: string): Promise<string> =>
  bytesToBase64Url(await sha256Bytes(encoder.encode(publicKey)))

/**
 * Authoritative D1 check for v2 `inbox/sync`: verifies that `inboxId` is
 * linked to `accountId`, has not been replaced by a successor, is at the
 * account's current key epoch (not retired by an account key change), and the
 * account has a committed v2 `account_proofs` row matching that exact epoch.
 *
 * Fails closed on any missing, unmigrated, mismatched, or retired state.
 */
export const authorizePqOwnerSyncAccount = async (
  db: AccountsDb,
  call: Pick<PqOwnerSyncCall, 'inboxId' | 'accountId' | 'keyEpoch'>
): Promise<BuddiesResult<PqOwnerSyncAuthority>> => {
  const successorAccount = await findSuccessorAccount(db, call.inboxId)
  if (successorAccount != null) {
    return successorAccount === call.accountId
      ? KEY_CHANGED
      : fail('bad_signature')
  }

  const row = await db
    .select({
      accountId: accounts.id,
      accountStatus: accounts.status,
      accountKeyEpoch: accounts.keyEpoch,
      linkKeyEpoch: accountInboxes.keyEpoch,
      firstKeyEpoch: accountInboxes.firstKeyEpoch,
      minimumVersion: accountProofs.minimumVersion,
      accountProofKeyEpoch: accountProofs.keyEpoch,
      accountProofPublicKey: accountProofs.publicKey,
    })
    .from(accountInboxes)
    .innerJoin(accounts, eq(accounts.id, accountInboxes.accountId))
    .leftJoin(accountProofs, eq(accountProofs.accountId, accounts.id))
    .where(eq(accountInboxes.inboxId, call.inboxId))
    .get()

  if (!row || row.accountId !== call.accountId) return fail('bad_signature')
  if (row.minimumVersion == null) return fail('bad_signature')
  if (row.minimumVersion !== PQ_PROOF_PROTOCOL_VERSION) {
    return row.minimumVersion > PQ_PROOF_PROTOCOL_VERSION
      ? fail('upgrade_required')
      : fail('bad_signature')
  }
  if (
    row.firstKeyEpoch < row.accountKeyEpoch ||
    row.linkKeyEpoch < row.accountKeyEpoch ||
    call.keyEpoch < row.accountKeyEpoch
  ) {
    return KEY_CHANGED
  }
  if (
    call.keyEpoch !== row.accountKeyEpoch ||
    row.linkKeyEpoch !== row.accountKeyEpoch ||
    row.firstKeyEpoch !== row.accountKeyEpoch ||
    row.accountProofKeyEpoch !== row.accountKeyEpoch ||
    !row.accountProofPublicKey ||
    !decodeStrictBase64Url(row.accountProofPublicKey, PQ_PROOF_SIZES.publicKeyBytes)
  ) {
    return fail('bad_signature')
  }

  return ok({
    accountId: row.accountId,
    keyEpoch: row.accountKeyEpoch,
    minimumVersion: PQ_PROOF_PROTOCOL_VERSION,
    accountSuspended: row.accountStatus === 'suspended',
    accountProofKeyHash: await hashPqPublicKey(row.accountProofPublicKey),
  })
}
