export type AndroidAccountProofsErrorCode =
  | 'unavailable'
  | 'invalidArgument'
  | 'cryptoFailed'
  | 'unknown'

export class AndroidAccountProofsError extends Error {
  readonly code: AndroidAccountProofsErrorCode

  constructor(code: AndroidAccountProofsErrorCode) {
    super(`Android account proofs operation failed (${code})`)
    this.name = 'AndroidAccountProofsError'
    this.code = code
  }
}

const NATIVE_TOKENS = {
  ANDROID_ACCOUNT_PROOFS_PROVIDER_UNAVAILABLE: 'unavailable',
  ANDROID_ACCOUNT_PROOFS_INVALID_ARGUMENT: 'invalidArgument',
  ANDROID_ACCOUNT_PROOFS_CRYPTO_FAILED: 'cryptoFailed',
} as const satisfies Record<string, AndroidAccountProofsErrorCode>

const TOKEN_PATTERN = /ANDROID_ACCOUNT_PROOFS_[A-Z_]+/

const tokenCode = (value: string): AndroidAccountProofsErrorCode | null =>
  value in NATIVE_TOKENS
    ? NATIVE_TOKENS[value as keyof typeof NATIVE_TOKENS]
    : null

export const codeFromNativeError = (
  error: unknown
): AndroidAccountProofsErrorCode => {
  if (error instanceof AndroidAccountProofsError) return error.code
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
