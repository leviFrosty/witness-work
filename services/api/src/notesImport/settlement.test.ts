import { describe, expect, it, vi } from 'vitest'
import { RevenueCatError } from '../revenuecat'
import { resolveTerminalSupporter } from './settlement'

const BASE = {
  devBypass: false,
  apiKey: 'rc-key',
  appUserId: 'meter-id',
  entitlementId: 'Supporter',
} as const

describe('resolveTerminalSupporter', () => {
  it('retains kickoff Supporter status when the terminal refresh fails', async () => {
    const checkSupporter = vi.fn(async () => {
      throw new RevenueCatError('RevenueCat 503')
    })

    await expect(
      resolveTerminalSupporter({
        ...BASE,
        kickoffSupporter: true,
        checkSupporter,
      })
    ).resolves.toBe(true)
    await expect(
      resolveTerminalSupporter({
        ...BASE,
        kickoffSupporter: false,
        checkSupporter,
      })
    ).resolves.toBe(false)
  })

  it('retains kickoff status and reports unexpected refresh errors', async () => {
    const error = new Error('network failure')
    const captureException = vi.fn()

    await expect(
      resolveTerminalSupporter({
        ...BASE,
        kickoffSupporter: true,
        checkSupporter: vi.fn(async () => {
          throw error
        }),
        captureException,
      })
    ).resolves.toBe(true)
    expect(captureException).toHaveBeenCalledWith(error)
  })

  it('keeps a bearer run’s kickoff status when RevenueCat can’t be read', async () => {
    const captureException = vi.fn()
    await expect(
      resolveTerminalSupporter({
        ...BASE,
        kickoffSupporter: true,
        account: { accountId: 'account-id', env: { REVENUECAT_API_KEY: 'k' } },
        checkAccountSupporter: vi.fn(async () => {
          throw new RevenueCatError('RevenueCat 503')
        }),
        captureException,
      })
    ).resolves.toBe(true)
    expect(captureException).not.toHaveBeenCalled()
  })
})
