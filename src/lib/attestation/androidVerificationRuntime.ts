import { AppState } from 'react-native'
import { analytics } from '@/lib/analytics'
import { AttestationError } from '@/lib/attestation/appAttest'
import { verifyAndroidAccount } from '@/lib/attestation/androidVerification'
import { attestationBaseUrl } from '@/lib/attestation/transport'
import { request } from '@/lib/http/request'

export async function androidVerification(
  accountPub: string,
  signal?: AbortSignal
) {
  if (AppState.currentState !== 'active')
    throw new AttestationError('cancelled')
  analytics.capture('android_security_check', { stage: 'started' })
  try {
    const proof = await verifyAndroidAccount(async () => {
      const { data } = await request<unknown>({
        url: `${attestationBaseUrl}/accounts/v1/android/challenge`,
        method: 'POST',
        json: { accountPub },
        signal,
        timeoutMs: 15_000,
      })
      if (AppState.currentState !== 'active')
        throw new AttestationError('cancelled')
      return data
    }, signal)
    analytics.capture('android_security_check', { stage: 'answered' })
    return proof
  } catch (error) {
    analytics.capture('android_security_check', {
      stage:
        error instanceof AttestationError && error.code === 'cancelled'
          ? 'cancelled'
          : 'failed',
    })
    throw error
  }
}
