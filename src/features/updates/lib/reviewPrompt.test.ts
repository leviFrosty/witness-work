import { describe, expect, it } from 'vitest'
import {
  isReviewPromptEligible,
  REVIEW_PROMPT_COOLDOWN_DAYS,
  REVIEW_PROMPT_MIN_INSTALL_AGE_DAYS,
  reviewCooldownDaysRemaining,
} from '@/features/updates/lib/reviewPrompt'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 30, 12, 0, 0)

describe('isReviewPromptEligible', () => {
  const oldInstall = new Date(NOW - 30 * DAY_MS)

  it('allows an eligible install with no prior review request', () => {
    expect(
      isReviewPromptEligible({
        installedOn: oldInstall,
        lastTimeRequestedAReview: null,
        canRequestReview: true,
        now: NOW,
      })
    ).toBe(true)
  })

  it('blocks installs younger than the minimum install age', () => {
    const freshInstall = new Date(
      NOW - (REVIEW_PROMPT_MIN_INSTALL_AGE_DAYS * DAY_MS - 1000)
    )
    expect(
      isReviewPromptEligible({
        installedOn: freshInstall,
        lastTimeRequestedAReview: null,
        canRequestReview: true,
        now: NOW,
      })
    ).toBe(false)
  })

  it('blocks when the existing review cooldown has not expired', () => {
    const recentReview = new Date(
      NOW - (REVIEW_PROMPT_COOLDOWN_DAYS - 1) * DAY_MS
    )
    expect(
      isReviewPromptEligible({
        installedOn: oldInstall,
        lastTimeRequestedAReview: recentReview,
        canRequestReview: true,
        now: NOW,
      })
    ).toBe(false)
    expect(reviewCooldownDaysRemaining(recentReview, NOW)).toBe(1)
  })

  it('accepts persisted ISO string dates from MMKV storage', () => {
    const recentIso = new Date(NOW - 5 * DAY_MS).toISOString()
    expect(
      isReviewPromptEligible({
        installedOn: oldInstall.toISOString(),
        lastTimeRequestedAReview: recentIso,
        canRequestReview: true,
        now: NOW,
      })
    ).toBe(false)

    const expiredIso = new Date(
      NOW - (REVIEW_PROMPT_COOLDOWN_DAYS + 1) * DAY_MS
    ).toISOString()
    expect(
      isReviewPromptEligible({
        installedOn: oldInstall.toISOString(),
        lastTimeRequestedAReview: expiredIso,
        canRequestReview: true,
        now: NOW,
      })
    ).toBe(true)
    expect(reviewCooldownDaysRemaining(expiredIso, NOW)).toBe(0)
  })
})
