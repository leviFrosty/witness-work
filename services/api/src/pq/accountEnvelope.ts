import {
  ACCOUNT_PROOF_MAX_PAYLOAD_BYTES,
  ACCOUNT_PROOF_OPERATIONS,
  accountProofContext,
  isAccountProofReference,
  type AccountProofOperation,
} from '@shared/pq/accountEnvelope'
import {
  PQ_PROOF_SIZES,
  decodeStrictBase64Url,
  verifyProof,
} from '@shared/pq/proofs'
import {
  ACCOUNT_FIELD_PARSERS,
  parseAccountKeyPayload,
  passkeyAddTooLarge,
  sessionDeviceTooLarge,
  type AccountFields,
  type AccountKeyPayload,
} from '../accounts/contracts'
import { BUDDIES_LIMITS, isPlainObject } from '../buddies/contracts'

/** Supplied exclusively by the account store, never by enrollment staging. */
export interface CommittedAccountProof {
  accountId: string
  accountPub: string
  keyEpoch: number
  minimumVersion: number
  generation: number
  publicKey: string
}

export type AccountProofVerification<K extends AccountProofOperation> =
  | {
      ok: true
      accountId: string
      keyEpoch: number
      verifiedProof: { generation: number; publicKey: string }
      payload: AccountKeyPayload
      fields: AccountFields<K>
    }
  | {
      ok: false
      error:
        | 'bad_request'
        | 'bad_signature'
        | 'stale'
        | 'too_large'
        | 'unavailable'
    }

const envelopeFields = new Set([
  'protocolVersion',
  'accountId',
  'keyEpoch',
  'keyGeneration',
  'payload',
  'proof',
])

/**
 * The route reads the body once under BUDDIES_LIMITS.requestBytes and chooses
 * this parser on either version marker. A refusal is terminal. On success the
 * route still checks attestation, ticket or bearer and consumes the nonce as
 * appropriate. Recheck the credential in the mutation itself.
 */
export async function verifyAccountEnvelope<K extends AccountProofOperation>(
  operation: K,
  body: unknown,
  loadCommitted: (accountId: string) => Promise<CommittedAccountProof | null>
): Promise<AccountProofVerification<K>> {
  if (
    !ACCOUNT_PROOF_OPERATIONS.includes(operation) ||
    !isPlainObject(body) ||
    body.protocolVersion !== 2 ||
    Object.keys(body).length !== envelopeFields.size ||
    Object.keys(body).some((key) => !envelopeFields.has(key)) ||
    !isAccountProofReference(body) ||
    typeof body.payload !== 'string' ||
    typeof body.proof !== 'string'
  )
    return { ok: false, error: 'bad_request' }
  const { accountId, keyEpoch, keyGeneration, proof, payload } = body
  if (payload.length > Math.ceil((ACCOUNT_PROOF_MAX_PAYLOAD_BYTES * 4) / 3))
    return { ok: false, error: 'too_large' }
  if (!decodeStrictBase64Url(proof, PQ_PROOF_SIZES.signatureBytes))
    return { ok: false, error: 'bad_signature' }
  const bytes = decodeStrictBase64Url(payload)
  if (!bytes?.length) return { ok: false, error: 'bad_request' }
  let decoded: unknown
  try {
    decoded = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    )
  } catch {
    return { ok: false, error: 'bad_request' }
  }
  if (
    !isPlainObject(decoded) ||
    'proof' in decoded ||
    'protocolVersion' in decoded ||
    'signature' in decoded ||
    'keyGeneration' in decoded ||
    'publicKey' in decoded ||
    'newSignature' in decoded ||
    ('keyEpoch' in decoded && decoded.keyEpoch !== keyEpoch) ||
    ('accountId' in decoded && decoded.accountId !== accountId)
  )
    return { ok: false, error: 'bad_request' }
  const base = parseAccountKeyPayload(decoded)
  if (
    !base ||
    base.accountPub !== decoded.accountPub ||
    !Number.isSafeInteger(decoded.ts) ||
    !decodeStrictBase64Url(base.nonce, 16)
  )
    return { ok: false, error: 'bad_request' }
  try {
    if (
      (operation === 'session/open' && sessionDeviceTooLarge(decoded)) ||
      (operation === 'passkey/add' && passkeyAddTooLarge(decoded))
    )
      return { ok: false, error: 'too_large' }
  } catch {
    return { ok: false, error: 'bad_request' }
  }
  const fields = ACCOUNT_FIELD_PARSERS[operation](
    decoded
  ) as AccountFields<K> | null
  if (!fields) return { ok: false, error: 'bad_request' }
  if (Math.abs(Date.now() - base.ts) > BUDDIES_LIMITS.timestampSkewMs)
    return { ok: false, error: 'stale' }
  const context = accountProofContext(
    operation,
    { accountId, keyEpoch, keyGeneration },
    bytes
  )
  const credential = await loadCommitted(accountId)
  if (
    !credential ||
    credential.accountId !== accountId ||
    credential.accountPub !== base.accountPub ||
    credential.minimumVersion !== 2 ||
    credential.keyEpoch !== keyEpoch ||
    credential.generation !== keyGeneration
  )
    return { ok: false, error: 'bad_signature' }
  const { publicKey, generation } = credential
  const verified = await verifyProof(
    { protocolVersion: 2, publicKey, signature: proof },
    context,
    publicKey
  )
  if (!verified.ok)
    return {
      ok: false,
      error:
        verified.reason === 'provider_unavailable'
          ? 'unavailable'
          : 'bad_signature',
    }
  return {
    ok: true,
    accountId,
    keyEpoch,
    verifiedProof: { publicKey, generation },
    payload: base,
    fields,
  }
}
