export type FeatureKey =
  | 'customAccentColor'
  | 'customAppIcon'
  | 'routePlanning'
  | 'buddyColor'

export type FeatureAccess = {
  hasAccess: boolean
  reason: 'allowed' | 'requires-supporter'
}

export const evaluateFeatureAccess = (
  _feature: FeatureKey,
  supporter: { isSupporter: boolean }
): FeatureAccess =>
  supporter.isSupporter
    ? { hasAccess: true, reason: 'allowed' }
    : { hasAccess: false, reason: 'requires-supporter' }
