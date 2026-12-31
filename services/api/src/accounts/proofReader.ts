import { sql } from 'drizzle-orm'
import type { AccountProofOperation } from '@shared/pq/accountEnvelope'
import type { AppContext } from '../types'
import { isPlainObject } from '../buddies/contracts'
import { envelopeFromParts } from '../buddies/envelope'
import { buddiesErrorResponse } from '../buddies/errorResponse'
import { verifyAccountEnvelope } from '../pq/accountEnvelope'
import { loadCommittedAccountProof } from '../pq/committedAccount'
import { bytesToBase64Url, sha256Bytes } from '../crypto'
import { readPlainJson, type AccountAuth } from './auth'
import { sessionMayAct } from './activity'
import { accountsDb } from './store'
import { envelopeNonce, findUsedToken } from './passkeyStore'
import { accountWithProof } from './proofPolicy'
import { verifyEnvelope, type VerifiedCall } from './signed'

export interface AccountProofBinding {
  accountId: string
  keyEpoch: number
  generation: number
  publicKey: string
}

/**
 * The caller chooses the operation, never the request. A version marker
 * consumes the request even when the provider or proof is unavailable.
 */
export async function readAccountProof<K extends AccountProofOperation>(
  c: AppContext,
  operation: K,
  body: unknown
): Promise<
  | (VerifiedCall<K> & { proof: AccountProofBinding | null; accountId?: string })
  | { refusal: Response }
> {
  const d1 = c.env.ACCOUNTS_DB
  if (!d1) return { refusal: buddiesErrorResponse('disabled') }
  if (!isPlainObject(body))
    return { refusal: buddiesErrorResponse('bad_request') }
  if ('protocolVersion' in body || 'proof' in body || 'keyGeneration' in body) {
    const result = await verifyAccountEnvelope(operation, body, (id) =>
      loadCommittedAccountProof(d1, id)
    )
    if (!result.ok) return { refusal: buddiesErrorResponse(result.error) }
    const { payload, fields, accountId, keyEpoch, verifiedProof } = result
    return { payload, fields, accountId, proof: { accountId, keyEpoch, ...verifiedProof } }
  }
  const legacy = await verifyEnvelope(
    operation,
    envelopeFromParts(body.payload ?? body.p, body.signature ?? body.s)
  )
  if ('refusal' in legacy) return legacy
  const known = await accountWithProof(d1, legacy.payload.accountPub)
  if (known?.minimum != null)
    return { refusal: buddiesErrorResponse('upgrade_required') }
  return { ...legacy, proof: null, accountId: known?.id }
}

export const readSignInProof = async <
  K extends 'session/open' | 'web/recovery',
>(
  c: AppContext,
  operation: K
) => {
  const body = await readPlainJson(c)
  const call = await readAccountProof(c, operation, body)
  if ('refusal' in call) return call
  // Hash the signed input, not the randomized signature. A fresh signature
  // over the identical bytes can retry a lost response.
  const proof = call.proof
  const ticketRequestHash =
    proof && operation === 'session/open' && 'ticket' in call.fields &&
    call.fields.ticket != null && isPlainObject(body)
      ? bytesToBase64Url(await sha256Bytes(new TextEncoder().encode(
          JSON.stringify(['ww-account/v2/ticket-open', proof.accountId,
            proof.keyEpoch, proof.generation, proof.publicKey, body.payload])
        )))
      : null
  return { ...call, ticketRequestHash }
}

/** Recheck the exact credential in a write after asynchronous verification. */
export const credentialStillCurrent = (
  accountId: string,
  accountPub: string,
  proof: AccountProofBinding | null
) => {
  const match = proof
    ? sql`a.id = ${proof.accountId} AND a.key_epoch = ${proof.keyEpoch}
        AND p.minimum_version = 2 AND p.key_epoch = a.key_epoch
        AND p.generation = ${proof.generation} AND p.public_key = ${proof.publicKey}`
    : sql`p.account_id IS NULL`
  return sql`EXISTS (SELECT 1 FROM accounts a
    LEFT JOIN account_proofs p ON a.id = p.account_id
    WHERE a.id = ${accountId} AND a.account_pub = ${accountPub} AND ${match})`
}

/** Caller authenticates a live bearer and handles any required step-up.
 * Authorize again inside each statement of the write batch. */
export async function signedForSession<
  K extends Exclude<AccountProofOperation, 'session/open' | 'web/recovery'>,
>(c: AppContext, operation: K, session: AccountAuth) {
  const call = await readAccountProof(c, operation, await readPlainJson(c))
  if ('refusal' in call) return call
  const { accountId, sessionId } = session
  const { proof, payload, fields } = call
  if (!call.accountId)
    return { refusal: buddiesErrorResponse('unknown_account') }
  if (call.accountId !== accountId)
    return { refusal: buddiesErrorResponse('forbidden') }
  if ((session.proofVersion === 2) !== !!proof)
    return { refusal: buddiesErrorResponse('upgrade_required') }
  if (proof && proof.keyEpoch !== session.keyEpoch)
    return { refusal: buddiesErrorResponse('unauthorized') }
  const nonce = await envelopeNonce(payload)
  if (await findUsedToken(accountsDb(c.env.ACCOUNTS_DB!), nonce.id))
    return { refusal: buddiesErrorResponse('replay') }
  const guard = sql`${credentialStillCurrent(accountId, payload.accountPub, proof)}
    AND ${sessionMayAct(accountId, sessionId, Date.now())}`
  return { fields, nonce, guard }
}
