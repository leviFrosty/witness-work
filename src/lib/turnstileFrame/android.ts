import { isSiteKey, isToken, type FrameEvent } from './protocol'

export type AndroidChallenge = { siteKey: string; challenge: string }
export const ANDROID_ACTION = 'android-session'

export function androidChallenge(value: unknown): AndroidChallenge | null {
  if (!value || typeof value !== 'object') return null
  const { siteKey, challenge } = value as Partial<AndroidChallenge>
  if (
    !isSiteKey(siteKey) ||
    typeof challenge !== 'string' ||
    !/^[A-Za-z0-9_-]{1,255}$/.test(challenge)
  )
    return null
  return { siteKey, challenge }
}

export const androidFrameUrl = (origin: string, input: AndroidChallenge) =>
  `${origin}/#${new URLSearchParams({ action: ANDROID_ACTION, ...input })}`

export function parseAndroidFragment(hash: string): AndroidChallenge | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  if (params.get('action') !== ANDROID_ACTION) return null
  return androidChallenge({
    siteKey: params.get('siteKey'),
    challenge: params.get('challenge'),
  })
}

export function androidFrameEvent(
  data: string,
  challenge: string
): FrameEvent | null {
  if (data.length > 4096) return null
  let value
  try {
    value = JSON.parse(data)
  } catch {
    return null
  }
  if (value?.action !== ANDROID_ACTION || value.challenge !== challenge)
    return null
  switch (value.type) {
    case 'ready':
    case 'expired':
    case 'timeout':
      return { type: value.type }
    case 'error':
      return {
        type: 'error',
        reason: value.reason === 'script' ? 'script' : 'check',
      }
    case 'token':
      return isToken(value.token) ? { type: 'token', token: value.token } : null
    default:
      return null
  }
}
