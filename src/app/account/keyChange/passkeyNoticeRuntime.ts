import { Platform } from 'react-native'
import { accountKey } from '@/app/account/accountKey'
import { accountPasskeySupport } from '@/app/account/passkeys'
import { logger } from '@/lib/logger'
import { accountSessions, bearerOptions } from '@/lib/serverAccount'
import { listPasskeys } from '@/lib/serverAccount/passkeyClient'
import {
  canUpdatePasskeyHere,
  evaluateKeyChangePasskeys,
  type KeyChangePasskeyCheck,
} from './passkeyNotice'
import {
  clearKeyChangePasskeyNotice,
  useKeyChangePasskeyNotice,
} from './passkeyNoticeStore'

let inFlight: Promise<KeyChangePasskeyCheck | null> | null = null

async function runPasskeyCheck(): Promise<KeyChangePasskeyCheck | null> {
  const initial = useKeyChangePasskeyNotice.getState().notice
  if (!initial) return null
  try {
    await accountSessions.ready()
    const session = accountSessions.snapshot()
    if (!session) return null
    if (session.accountId !== initial.accountId) {
      clearKeyChangePasskeyNotice()
      return null
    }
    const key = await accountKey.peek()
    if (!key) return null

    const [{ passkeys }, support] = await Promise.all([
      listPasskeys(bearerOptions(key)),
      Platform.OS === 'web'
        ? Promise.resolve(null)
        : accountPasskeySupport().catch(() => null),
    ])

    const current = useKeyChangePasskeyNotice.getState().notice
    if (
      !current ||
      current.accountId !== initial.accountId ||
      current.keyEpoch !== initial.keyEpoch
    )
      return null

    const result = evaluateKeyChangePasskeys(passkeys)
    if (result.status !== 'needs_unlock') {
      clearKeyChangePasskeyNotice()
      return result
    }

    useKeyChangePasskeyNotice.setState({
      verified: {
        accountId: current.accountId,
        keyEpoch: current.keyEpoch,
        credentialIds: result.credentialIds,
        canUpdateHere: canUpdatePasskeyHere(Platform.OS, support),
      },
    })
    return result
  } catch (error) {
    logger.debug('[keyChange] passkey check failed', error)
    return null
  }
}

export function checkKeyChangePasskeys({
  force = false,
}: { force?: boolean } = {}): Promise<KeyChangePasskeyCheck | null> {
  if (!useKeyChangePasskeyNotice.getState().notice) return Promise.resolve(null)
  if (!force && inFlight) return inFlight
  const run = runPasskeyCheck().finally(() => {
    if (inFlight === run) inFlight = null
  })
  inFlight = run
  return run
}

export function recheckKeyChangePasskeyNotice(): void {
  if (!useKeyChangePasskeyNotice.getState().notice) return
  void checkKeyChangePasskeys({ force: true })
}
