import { Platform } from 'react-native'
import { getRandomBytes } from 'expo-crypto'
import { askAndroidCheck } from '@/lib/attestation/androidVerification'
import { androidVerification } from '@/lib/attestation/androidVerificationRuntime'
import { attestationBaseUrl } from '@/lib/attestation/transport'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import { toAccountSessionError } from '@/lib/serverAccount/session'
import {
  closeSession,
  sendSessionOpen,
} from '@/lib/serverAccount/sessionClient'

let last = 'idle'

async function prove() {
  last = 'opening'
  try {
    const key = deriveAccountSigningKey(getRandomBytes(32))
    const fields = await androidVerification(key.publicKey)
    last = 'answered'
    const { accessToken } = await sendSessionOpen(
      { proof: { kind: 'attestation', fields } },
      {
        baseUrl: attestationBaseUrl,
        key,
        now: Date.now,
        randomBytes: getRandomBytes,
      }
    )
    last = 'opened'
    await closeSession(accessToken, { baseUrl: attestationBaseUrl })
    last = 'opened_and_closed'
  } catch (error) {
    const failure = toAccountSessionError(error)
    last = [last, failure.failure, failure.status, failure.serverCode]
      .filter(Boolean)
      .join(' ')
  }
}

export const androidVerificationHarness = {
  preview: () => {
    if (Platform.OS !== 'android') return false
    void askAndroidCheck({
      siteKey: '1x00000000000000000000AA',
      challenge: 'preview',
    }).catch(() => {})
    return true
  },
  prove: () => {
    if (
      !__DEV__ ||
      Platform.OS !== 'android' ||
      !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(attestationBaseUrl)
    )
      return false
    void prove()
    return true
  },
  status: () => last,
}
