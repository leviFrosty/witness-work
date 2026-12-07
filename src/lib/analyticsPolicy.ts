import { isRetainedAnalyticsEvent } from '@/lib/analyticsEvents'

export function isAnalyticsEvent(event: string): boolean {
  return event !== '$exception' && !event.startsWith('survey ')
}

let allowed = false
let production = false
let dataProtection = false

export function setAnalyticsEventsAllowed(value: boolean): void {
  allowed = value
}

export function setAnalyticsProduction(value: boolean): void {
  production = value
}

export function setAnalyticsDataProtectionMode(value: boolean): void {
  dataProtection = value
}

export function analyticsProductionBuild(): boolean {
  return production
}

export function analyticsEventsAllowed(): boolean {
  return allowed
}

export function analyticsDataProtectionMode(): boolean {
  return dataProtection
}

export function analyticsEventAllowed(
  event: string,
  properties?: unknown
): boolean {
  if (event.startsWith('survey ')) {
    return !dataProtection || allowed
  }
  return (
    !isAnalyticsEvent(event) ||
    (allowed && production && isRetainedAnalyticsEvent(event, properties))
  )
}
