import { analytics } from '@/lib/analytics'
import {
  analyticsEventsAllowed,
  setAnalyticsDataProtectionMode,
  setAnalyticsEventsAllowed,
} from '@/lib/analyticsPolicy'
import { setDataProtectionActive } from '@/lib/dataProtectionPolicy'
import { usePreferences } from '@/stores/preferences'
import { isStorageLocked } from '@/stores/mmkv'

function publish(): void {
  const wasAllowed = analyticsEventsAllowed()
  const hydrated = !isStorageLocked() && usePreferences.persist.hasHydrated()
  const state = hydrated ? usePreferences.getState() : null

  const dataProtection = state?.dataProtectionMode === true
  const analyticsOn = Boolean(hydrated && state?.analyticsEnabled)
  const crashOn = Boolean(hydrated && state?.crashReportsEnabled)
  setAnalyticsDataProtectionMode(dataProtection)
  setDataProtectionActive(dataProtection)
  setAnalyticsEventsAllowed(analyticsOn)

  analytics.setOptedOut?.(dataProtection && !analyticsOn && !crashOn)

  if (wasAllowed && !analyticsEventsAllowed()) analytics.reset()
}

publish()
usePreferences.persist.onFinishHydration(publish)
usePreferences.subscribe(publish)
