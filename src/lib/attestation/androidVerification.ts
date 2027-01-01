import { create } from 'zustand'
import { AttestationError, throwIfAborted } from '@/lib/attestation/appAttest'
import {
  androidChallenge,
  type AndroidChallenge,
} from '@/lib/turnstileFrame/android'
import { isRecord } from '@/lib/isRecord'

export type AndroidCheck = {
  params: AndroidChallenge
  finish: (token: string | null) => void
}

export const useAndroidCheck = create<{ current: AndroidCheck | null }>(() => ({
  current: null,
}))

export function askAndroidCheck(
  params: AndroidChallenge,
  signal?: AbortSignal
): Promise<string> {
  return new Promise((resolve, reject) => {
    throwIfAborted(signal)
    if (useAndroidCheck.getState().current)
      throw new AttestationError('cancelled')
    const finish = (token: string | null) => {
      if (useAndroidCheck.getState().current?.finish !== finish) return
      clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      useAndroidCheck.setState({ current: null })
      if (token) resolve(token)
      else reject(new AttestationError('cancelled'))
    }
    const cancel = () => finish(null)
    const timeout = setTimeout(cancel, 120_000)
    signal?.addEventListener('abort', cancel, { once: true })
    useAndroidCheck.setState({ current: { params, finish } })
  })
}

export async function verifyAndroidAccount(
  issue: () => Promise<unknown>,
  signal?: AbortSignal
) {
  throwIfAborted(signal)
  const answer = await issue()
  const params =
    isRecord(answer) && answer.ok === true ? androidChallenge(answer) : null
  if (!params) throw new AttestationError('protocolUnavailable')
  const token = await askAndroidCheck(params, signal)
  return {
    provider: 'android-turnstile' as const,
    challenge: params.challenge,
    token,
  }
}
