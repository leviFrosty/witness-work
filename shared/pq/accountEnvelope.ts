import {
  PQ_PROOF_PROTOCOL_VERSION,
  decodeStrictBase64Url,
  encodeBase64Url,
  parseProof,
  type PqProof,
  type PqProofContext,
} from './proofs'

export const ACCOUNT_PROOF_OPERATIONS = [
  'session/open',
  'backup/delete',
  'passkey/add',
  'passkey/wrap',
  'passkey/remove',
  'sync/request',
  'web/recovery',
  'account/delete',
] as const

export type AccountProofOperation = (typeof ACCOUNT_PROOF_OPERATIONS)[number]

export type AccountProofReference = {
  accountId: string
  keyEpoch: number
  keyGeneration: number
}

export type AccountProofEnvelope = AccountProofReference & {
  protocolVersion: typeof PQ_PROOF_PROTOCOL_VERSION
  payload: string
  proof: string
}

export const ACCOUNT_PROOF_MAX_PAYLOAD_BYTES = 186 * 1024

export function isAccountProofReference<T extends object>(
  value: T
): value is T & AccountProofReference {
  return (
    'accountId' in value &&
    'keyEpoch' in value &&
    'keyGeneration' in value &&
    typeof value.accountId === 'string' &&
    decodeStrictBase64Url(value.accountId, 16) !== null &&
    typeof value.keyEpoch === 'number' &&
    Number.isSafeInteger(value.keyEpoch) &&
    value.keyEpoch >= 0 &&
    typeof value.keyGeneration === 'number' &&
    Number.isSafeInteger(value.keyGeneration) &&
    value.keyGeneration > 0
  )
}

export function accountProofContext(
  operation: AccountProofOperation,
  reference: AccountProofReference,
  payloadBytes: Uint8Array
): PqProofContext {
  if (
    !ACCOUNT_PROOF_OPERATIONS.includes(operation) ||
    !isAccountProofReference(reference) ||
    !(payloadBytes instanceof Uint8Array) ||
    payloadBytes.length === 0 ||
    payloadBytes.length > ACCOUNT_PROOF_MAX_PAYLOAD_BYTES
  ) {
    throw new TypeError('Invalid account proof inputs')
  }
  return {
    operation: `accounts/${operation}`,
    subjectId: reference.accountId,
    keyEpoch: reference.keyEpoch,
    keyGeneration: reference.keyGeneration,
    payloadBytes: new Uint8Array(payloadBytes),
  }
}

export async function signAccountEnvelope(
  operation: AccountProofOperation,
  reference: AccountProofReference,
  payloadBytes: Uint8Array,
  sign: (context: PqProofContext) => Promise<PqProof>
): Promise<AccountProofEnvelope> {
  const context = accountProofContext(operation, reference, payloadBytes)
  const envelope = {
    protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
    accountId: context.subjectId,
    keyEpoch: context.keyEpoch,
    keyGeneration: context.keyGeneration,
    payload: encodeBase64Url(context.payloadBytes),
  } as const
  const parsed = parseProof(await sign(context))
  if (!parsed.ok) throw new TypeError('Invalid account proof')
  return { ...envelope, proof: parsed.proof.signature }
}
