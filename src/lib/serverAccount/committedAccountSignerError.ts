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
