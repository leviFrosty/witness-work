import type { PasskeySupport } from '@/lib/passkeys/types'
import type { Passkey } from '@/lib/serverAccount/passkeyClient'

export type KeyChangePasskeyNotice = {
  accountId: string
  keyEpoch: number
  at: number
}

export type KeyChangePasskeyCheck =
  | { status: 'none' }
  | { status: 'ready' }
  | { status: 'needs_unlock'; credentialIds: string[] }

export type VerifiedKeyChangePasskeyNotice = {
  accountId: string
  keyEpoch: number
  credentialIds: string[]
  canUpdateHere: boolean
}

export function evaluateKeyChangePasskeys(
  passkeys: readonly Pick<Passkey, 'credentialId' | 'canUnlock'>[]
): KeyChangePasskeyCheck {
  if (passkeys.length === 0) return { status: 'none' }
  if (passkeys.some((passkey) => passkey.canUnlock)) return { status: 'ready' }
  return {
    status: 'needs_unlock',
    credentialIds: passkeys.map((passkey) => passkey.credentialId),
  }
}

export const canUpdatePasskeyHere = (
  platform: string,
  support: PasskeySupport | null
): boolean =>
  platform !== 'web' && support?.passkeys === true && support.prf !== 'no'

export const noticeMatchesAccount = (
  notice: KeyChangePasskeyNotice | null,
  accountId: string | null
): boolean =>
  notice !== null && accountId !== null && notice.accountId === accountId

export const verifiedMatchesNotice = (
  verified: VerifiedKeyChangePasskeyNotice | null,
  notice: KeyChangePasskeyNotice | null
): boolean =>
  verified !== null &&
  notice !== null &&
  verified.accountId === notice.accountId &&
  verified.keyEpoch === notice.keyEpoch

export const keyChangePasskeyNoticeId = (
  notice: Pick<KeyChangePasskeyNotice, 'accountId' | 'keyEpoch'>
): string => `key_change_passkey:${notice.accountId}:${notice.keyEpoch}`
