import { afterAll, expect, it } from 'vitest'
import { SigningKey } from '../test/buddiesClient'
import { http, LOCAL_LAUNCHER, writeTranscript } from '../test/e2e'
import { authorization, signedEnvelope } from '../test/passkeys'

afterAll(() => writeTranscript('android-turnstile'))

it.runIf(LOCAL_LAUNCHER)('opens a restricted Android session with the local Turnstile test key', async () => {
  const key = await SigningKey.generate()
  const status = await http('GET', '/attestation/v1/status')
  expect(status.body.capabilities.androidTurnstile).toBe(true)
  const start = await http('POST', '/accounts/v1/android/challenge', {
    body: { accountPub: key.publicKey },
  })
  expect(start.body.siteKey).toBe('1x00000000000000000000AA')
  const attestation = {
    provider: 'android-turnstile',
    challenge: start.body.challenge,
    token: 'XXXX.DUMMY.TOKEN.XXXX',
  }
  const body = await signedEnvelope('session/open', key, { attestation })
  const opened = await http('POST', '/accounts/v1/sessions', { body })
  expect(opened.status).toBe(201)
  expect(opened.body.platform).toBe('android')
  const rotated = await http('POST', '/accounts/v1/sessions/refresh', {
    body: { refreshToken: opened.body.refreshToken },
  })
  expect(rotated.status).toBe(200)
  const headers = authorization(rotated.body.accessToken)
  const sessions = await http('GET', '/accounts/v1/sessions', { headers })
  expect(sessions.body.stepUpUntil).toBeGreaterThan(sessions.body.now)
  expect(sessions.body.sessions).toMatchObject([
    { current: true, platform: 'android', method: 'android-turnstile' },
  ])
  const denied = await http('POST', '/accounts/v1/approval/send', { headers, body: {} })
  expect(denied.body.error).toBe('forbidden')
  const replay = await http('POST', '/accounts/v1/sessions', { body })
  expect(replay.body.error).toBe('turnstile_failed')
})
