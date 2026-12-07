import type { DefaultNavigationMapProvider } from '@/stores/preferences'

export const browserOnApple = (): boolean => {
  if (typeof navigator === 'undefined') return false
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ||
    navigator.platform ||
    ''
  return /mac|iphone|ipad|ipod/i.test(platform || navigator.userAgent)
}

export const supportsAppleMaps = (
  platform: string,
  onApple: () => boolean = browserOnApple
): boolean => platform === 'ios' || (platform === 'web' && onApple())

export const resolveNavigationMapProvider = (
  provider: DefaultNavigationMapProvider,
  platform: string,
  onApple: () => boolean = browserOnApple
): DefaultNavigationMapProvider => {
  if (supportsAppleMaps(platform, onApple)) {
    return provider === null && platform === 'web' ? 'apple' : provider
  }
  return provider === 'apple' || provider === null ? 'google' : provider
}
