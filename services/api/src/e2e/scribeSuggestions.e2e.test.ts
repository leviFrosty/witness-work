import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accessTokenKeys, signAccessToken } from '../accounts/tokens'
import type { ScribeSuggestionTemplate } from '../scribe/wire'
import {
  ACCOUNT_TOKEN_SECRET,
  ARTIFACTS_DIR,
  BASE_URL,
  DEV_BYPASS_TOKEN,
  LOCAL_LAUNCHER,
  configured,
  http,
  nextIp,
  openSession,
  writeTranscript,
} from '../test/e2e'

/**
 * Shared starter template catalog on the real model (`GET /scribe/v1/suggestions`):
 * proves that Account A generates the shared `en-US` catalog once on a cold miss
 * and Account B receives the exact same cached catalog (`generatedAt` & `templates`)
 * from `NOTES_KV` without hitting OpenRouter again.
 */

const PAID =
  process.env.WW_API_E2E_ALLOW_PAID === '1' &&
  LOCAL_LAUNCHER &&
  configured('OPENROUTER_API_KEY') &&
  DEV_BYPASS_TOKEN != null &&
  ACCOUNT_TOKEN_SECRET != null

const report: Record<string, unknown> = {
  baseUrl: BASE_URL,
  startedAt: new Date().toISOString(),
}

afterAll(() => {
  writeTranscript('scribe-suggestions')
  if (!PAID) return
  mkdirSync(ARTIFACTS_DIR, { recursive: true })
  const path = join(
    ARTIFACTS_DIR,
    `scribe-suggestions-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  )
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`)
  console.info(`suggestions report: ${path}`)
})

const mintIosToken = async (): Promise<string> => {
  const session = await openSession()
  const keys = await accessTokenKeys({
    ACCOUNT_TOKEN_SECRET: ACCOUNT_TOKEN_SECRET!,
    APP_ATTEST_ENVIRONMENT: 'development',
  })
  return (
    await signAccessToken(keys!, {
      accountId: session.accountId,
      sessionId: session.sessionId,
      platform: 'ios',
    })
  ).accessToken
}

describe.skipIf(!PAID)(
  'Shared starter template catalog on the real model',
  { timeout: 120_000 },
  () => {
    let tokenA: string
    let tokenB: string

    beforeAll(async () => {
      tokenA = await mintIosToken()
      tokenB = await mintIosToken()
    })

    it('generates parameterized templates once and serves another user from the shared cache', async () => {
      const startA = Date.now()
      const first = await http(
        'GET',
        '/scribe/v1/suggestions?protocol=1&locale=en-US',
        {
          headers: {
            authorization: `Bearer ${tokenA}`,
            'cf-connecting-ip': nextIp(),
          },
        }
      )
      const msA = Date.now() - startA
      expect(first.status).toBe(200)
      const bodyA = first.body as {
        ok: boolean
        locale: string
        templates: ScribeSuggestionTemplate[]
        generatedAt: number
      }
      expect(bodyA.ok).toBe(true)
      expect(bodyA.locale).toBe('en-US')
      expect(bodyA.templates.length).toBeGreaterThanOrEqual(8)

      for (const tpl of bodyA.templates) {
        expect(tpl.text.length).toBeGreaterThanOrEqual(4)
        expect(tpl.text.length).toBeLessThanOrEqual(72)
        expect(tpl.text).not.toMatch(/\bmagic/i)
        expect(tpl.text).not.toMatch(/\{hours\}\s*(?:hours?|hrs?)/i)
      }

      const startB = Date.now()
      const second = await http(
        'GET',
        '/scribe/v1/suggestions?protocol=1&locale=en-GB',
        {
          headers: {
            authorization: `Bearer ${tokenB}`,
            'cf-connecting-ip': nextIp(),
          },
        }
      )
      const msB = Date.now() - startB
      expect(second.status).toBe(200)
      expect(second.body).toEqual(bodyA)
      expect(msB).toBeLessThan(100)

      report.catalog = {
        locale: bodyA.locale,
        generatedAt: bodyA.generatedAt,
        coldMs: msA,
        cachedSecondUserMs: msB,
        templates: bodyA.templates,
      }
    })
  }
)
