import type { UpdateRevealSource } from '@/features/updates/stores/updateReveal'

export const REVIEW_FEEDBACK_SURVEY_ID = '01a22e4c-66e5-0000-3f6d-7e339f92accc'

export const REVIEW_PROMPT_MIN_INSTALL_AGE_DAYS = 1

export const REVIEW_PROMPT_COOLDOWN_DAYS = 120

const DAY_MS = 24 * 60 * 60 * 1000

export type UpdateRevealCloseMethod = 'later' | 'close' | 'done' | 'back'
export type WhatsNewCloseReason = 'dismiss' | 'see_all'

const toTimestamp = (
  value: Date | string | number | null | undefined
): number | null => {
  if (value === null || value === undefined) return null
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}

export type ReviewPromptEligibilityInput = {
  installedOn: Date | string | number | null | undefined
  lastTimeRequestedAReview: Date | string | number | null | undefined
  canRequestReview: boolean
  now?: number
}

export function reviewCooldownDaysRemaining(
  lastTimeRequestedAReview: Date | string | number | null | undefined,
  now: number = Date.now()
): number {
  const lastMs = toTimestamp(lastTimeRequestedAReview)
  if (lastMs === null) return 0
  const remainingMs = lastMs + REVIEW_PROMPT_COOLDOWN_DAYS * DAY_MS - now
  if (remainingMs <= 0) return 0
  return Math.ceil(remainingMs / DAY_MS)
}

export function isReviewPromptEligible({
  installedOn,
  lastTimeRequestedAReview,
  canRequestReview,
  now = Date.now(),
}: ReviewPromptEligibilityInput): boolean {
  if (!canRequestReview) return false

  const installedMs = toTimestamp(installedOn)
  if (installedMs === null) return false
  if (now - installedMs < REVIEW_PROMPT_MIN_INSTALL_AGE_DAYS * DAY_MS) {
    return false
  }

  return reviewCooldownDaysRemaining(lastTimeRequestedAReview, now) === 0
}

export function shouldPromptReviewAfterUpdateReveal(
  source: UpdateRevealSource,
  method: UpdateRevealCloseMethod
): boolean {
  if (source !== 'launch' && source !== 'tray') return false
  return method !== 'later'
}

export function shouldPromptReviewAfterWhatsNew(
  reason: WhatsNewCloseReason = 'dismiss'
): boolean {
  return reason !== 'see_all'
}
