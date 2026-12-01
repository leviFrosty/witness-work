import { describe, expect, it } from 'vitest'
import {
  isReviewPromptEligible,
  REVIEW_PROMPT_COOLDOWN_DAYS,
  REVIEW_PROMPT_MIN_INSTALL_AGE_DAYS,
  reviewCooldownDaysRemaining,
  shouldPromptReviewAfterUpdateReveal,
  shouldPromptReviewAfterWhatsNew,
} from '@/features/updates/lib/reviewPrompt'
import { selectStoreReviews } from '@/features/updates/constants/storeReviews'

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

  it('blocks platforms without storeReview capability (such as web)', () => {
    expect(
      isReviewPromptEligible({
        installedOn: oldInstall,
        lastTimeRequestedAReview: null,
        canRequestReview: false,
        now: NOW,
      })
    ).toBe(false)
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

describe('major-update chaining guards', () => {
  it('chains after launch or tray update reveals unless the user chose Later', () => {
    expect(shouldPromptReviewAfterUpdateReveal('launch', 'done')).toBe(true)
    expect(shouldPromptReviewAfterUpdateReveal('launch', 'close')).toBe(true)
    expect(shouldPromptReviewAfterUpdateReveal('launch', 'back')).toBe(true)
    expect(shouldPromptReviewAfterUpdateReveal('launch', 'later')).toBe(false)
    expect(shouldPromptReviewAfterUpdateReveal('tray', 'done')).toBe(true)
    expect(shouldPromptReviewAfterUpdateReveal('tray', 'later')).toBe(false)
    expect(shouldPromptReviewAfterUpdateReveal('whats_new', 'done')).toBe(false)
    expect(shouldPromptReviewAfterUpdateReveal('dev', 'done')).toBe(false)
  })

  it("chains after What's New sheet dismiss, but not when navigating to See all", () => {
    expect(shouldPromptReviewAfterWhatsNew('dismiss')).toBe(true)
    expect(shouldPromptReviewAfterWhatsNew()).toBe(true)
    expect(shouldPromptReviewAfterWhatsNew('see_all')).toBe(false)
  })
})

describe('selectStoreReviews', () => {
  it('returns English reviews for English locales', () => {
    const reviews = selectStoreReviews('en-US')
    expect(reviews.length).toBeGreaterThan(5)
    expect(reviews.every((review) => review.lang === 'en')).toBe(true)
  })

  it('places matching-language reviews first for non-English locales', () => {
    const reviews = selectStoreReviews('es-ES')
    expect(reviews[0]?.lang).toBe('es')
    expect(reviews.some((review) => review.lang === 'en')).toBe(true)
  })
})
