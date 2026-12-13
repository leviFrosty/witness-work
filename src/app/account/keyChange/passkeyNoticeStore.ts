import { create } from 'zustand'
import { createJSONStorage } from 'zustand/middleware'
import type { Passkey } from '@/lib/serverAccount/passkeyClient'
import { MmkvStorage } from '@/stores/mmkv'
import { keepPersistedState, persist } from '@/stores/persist'
import {
  evaluateKeyChangePasskeys,
  type KeyChangePasskeyCheck,
  type KeyChangePasskeyNotice,
  verifiedMatchesNotice,
  type VerifiedKeyChangePasskeyNotice,
} from './passkeyNotice'

export type KeyChangePasskeyNoticeState = {
  notice: KeyChangePasskeyNotice | null
  verified: VerifiedKeyChangePasskeyNotice | null
}

const INITIAL: KeyChangePasskeyNoticeState = {
  notice: null,
  verified: null,
}

export const useKeyChangePasskeyNotice = create<KeyChangePasskeyNoticeState>()(
  persist((): KeyChangePasskeyNoticeState => INITIAL, {
    name: 'keyChangePasskeyNotice',
    version: 1,
    migrate: keepPersistedState,
    storage: createJSONStorage(() => MmkvStorage),
    partialize: (state) => ({ notice: state.notice }),
  })
)

export function markKeyChangePasskeyNotice(
  notice: KeyChangePasskeyNotice
): void {
  useKeyChangePasskeyNotice.setState({ notice, verified: null })
}

export function clearKeyChangePasskeyNotice(): void {
  const { notice, verified } = useKeyChangePasskeyNotice.getState()
  if (notice === null && verified === null) return
  useKeyChangePasskeyNotice.setState(INITIAL)
}

export function syncKeyChangePasskeyNoticeAccount(
  accountId: string | null
): void {
  const { notice } = useKeyChangePasskeyNotice.getState()
  if (notice && accountId !== null && notice.accountId !== accountId)
    clearKeyChangePasskeyNotice()
}

export function syncKeyChangePasskeyNoticeWithPasskeys(
  passkeys: readonly Pick<Passkey, 'credentialId' | 'canUnlock'>[],
  accountId: string | null = null
): KeyChangePasskeyCheck {
  const result = evaluateKeyChangePasskeys(passkeys)
  const { notice, verified } = useKeyChangePasskeyNotice.getState()
  if (!notice) return result
  if (accountId !== null && notice.accountId !== accountId) return result
  if (result.status !== 'needs_unlock') {
    clearKeyChangePasskeyNotice()
  } else if (verifiedMatchesNotice(verified, notice) && verified) {
    useKeyChangePasskeyNotice.setState({
      verified: { ...verified, credentialIds: result.credentialIds },
    })
  }
  return result
}
