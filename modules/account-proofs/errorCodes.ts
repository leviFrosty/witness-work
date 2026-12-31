export type AccountProofsErrorCode =
  | 'unavailable'
  | 'invalidSeed'
  | 'invalidPublicKey'
  | 'invalidSignature'
  | 'inputTooLarge'
  | 'invalidArgument'
  | 'cryptoFailed'
  | 'unknown'

export class AccountProofsError extends Error {
  readonly code: AccountProofsErrorCode

  constructor(code: AccountProofsErrorCode) {
    super(`Account proofs operation failed (${code})`)
    this.name = 'AccountProofsError'
    this.code = code
  }
}

const NATIVE_TOKENS = {
  ACCOUNT_PROOFS_UNAVAILABLE: 'unavailable',
  ACCOUNT_PROOFS_INVALID_SEED: 'invalidSeed',
  ACCOUNT_PROOFS_INVALID_PUBLIC_KEY: 'invalidPublicKey',
  ACCOUNT_PROOFS_INVALID_SIGNATURE: 'invalidSignature',
  ACCOUNT_PROOFS_INPUT_TOO_LARGE: 'inputTooLarge',
  ACCOUNT_PROOFS_CRYPTO_FAILED: 'cryptoFailed',
  ACCOUNT_PROOFS_UNKNOWN: 'unknown',
} as const satisfies Record<string, AccountProofsErrorCode>

const TOKEN_PATTERN = /ACCOUNT_PROOFS_[A-Z_]+/

const tokenCode = (value: string): AccountProofsErrorCode | null =>
  value in NATIVE_TOKENS
    ? NATIVE_TOKENS[value as keyof typeof NATIVE_TOKENS]
    : null

export const codeFromNativeError = (error: unknown): AccountProofsErrorCode => {
  if (error instanceof AccountProofsError) return error.code
  if (typeof error !== 'object' || error === null) return 'unknown'

  const { code, message } = error as { code?: unknown; message?: unknown }
  if (typeof code === 'string') {
    const fromCode = tokenCode(code)
    if (fromCode) return fromCode
  }
  if (typeof message === 'string') {
    const token = TOKEN_PATTERN.exec(message)?.[0]
    if (token) {
      const fromMessage = tokenCode(token)
      if (fromMessage) return fromMessage
    }
  }
  return 'unknown'
}
