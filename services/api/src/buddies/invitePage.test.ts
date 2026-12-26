import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import type { Environment } from '../types'
import { handleBuddyInvitePage } from './invitePage'

const app = new Hono<{ Bindings: Environment }>()
app.get('/b', handleBuddyInvitePage)

const env = { APPLE_TEAM_ID: 'TEAMID1234' } as Environment

describe('GET /b', () => {
  it('reads nothing from the request URL', async () => {
    const plain = await (await app.request('/b', {}, env)).text()
    const noisy = await (
      await app.request(
        '/b?inviteId=QUJDREVGR0hJSktMTU5PUFFS&x=%3Cscript%3E',
        {},
        env
      )
    ).text()
    expect(noisy).toBe(plain)
    expect(noisy).not.toContain('QUJDREVGR0hJSktMTU5PUFFS')
  })

  it('allows only its own inline script, and no network access, via CSP', async () => {
    const response = await app.request('/b', {}, env)
    const policy = response.headers.get('content-security-policy') ?? ''
    expect(policy).toContain("default-src 'none'")
    expect(policy).not.toContain('connect-src')

    const html = await response.text()
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? ''
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script))
    )
    let binary = ''
    for (const byte of digest) binary += String.fromCharCode(byte)
    expect(policy).toContain(`script-src 'sha256-${btoa(binary)}'`)
  })
})
