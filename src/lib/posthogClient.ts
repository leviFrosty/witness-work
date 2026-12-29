import Constants from 'expo-constants'
import { isLocalOnly } from '@/lib/appUpdate/localOnly'
import { Platform } from 'react-native'
import type PostHog from 'posthog-react-native'
import { AnonymousPostHog } from '@/lib/anonymousPostHog'
import { logger } from '@/lib/logger'
import {
  crashReportsAllowed,
  errorTrackingEnabled,
  getErrorContext,
  setCrashReportsAllowed,
  shouldIgnoreExceptionProperties,
} from '@/lib/errorTrackingPolicy'
import { crashReportsEnabledAtLaunch } from '@/lib/crashReportsAtLaunch'
import { scrubAnalyticsEventProperties } from '@/lib/shareLinkScrub'
import {
  analyticsDataProtectionMode,
  analyticsEventAllowed,
  isAnalyticsEvent,
  setAnalyticsProduction,
} from '@/lib/analyticsPolicy'

const GDPR_STRIPPED_EVENT_PROPERTIES = [
  'publisher_role',
  'role',
  'bible_study',
  'bible_study_prefilled',
] as const
import {
  allowAnalyticsFrequency,
  allowExceptionFrequency,
} from '@/lib/analyticsFrequency'

const extra = Constants.expoConfig?.extra as
  | { posthogProjectToken?: string; posthogHost?: string; appVariant?: string }
  | undefined
const projectToken = extra?.posthogProjectToken
const host = extra?.posthogHost

function createClient(): PostHog | null {
  if (isLocalOnly()) return null
  setAnalyticsProduction(
    extra?.appVariant === 'production' &&
      (typeof __DEV__ === 'undefined' || !__DEV__)
  )
  if (!projectToken || !host) {
    logger.debug('[Analytics] Disabled: missing configuration', {
      hasProjectToken: Boolean(projectToken),
      hasHost: Boolean(host),
    })
    return null
  }
  setCrashReportsAllowed(crashReportsEnabledAtLaunch())
  try {
    const client = new AnonymousPostHog(projectToken, {
      host,

      personProfiles: 'never',

      preloadFeatureFlags: false,
      captureAppLifecycleEvents: true,

      capturePushNotificationSubscriptions: false,
      capturePushNotificationOpened: false,
      errorTracking: {
        exceptionSteps: { enabled: errorTrackingEnabled, maxBytes: 32768 },
        autocapture: {
          uncaughtExceptions: errorTrackingEnabled,
          unhandledRejections: errorTrackingEnabled,

          console: false,
          nativeCrashes: crashReportsAllowed(),
        },
      },
      before_send: (event) => {
        if (!event || isLocalOnly()) return null

        if (!analyticsEventAllowed(event.event, event.properties)) return null
        if (isAnalyticsEvent(event.event)) {
          if (!allowAnalyticsFrequency(event.event, event.properties))
            return null
        }
        const isException = event.event === '$exception'
        if (
          isException &&
          (!crashReportsAllowed() ||
            shouldIgnoreExceptionProperties(event.properties ?? {}))
        ) {
          logger.debug('[Analytics] Skipping $exception', {
            reason: !errorTrackingEnabled
              ? 'error tracking disabled in development'
              : crashReportsAllowed()
                ? 'ignored exception'
                : 'crash reports turned off',
          })
          return null
        }
        if (isException && !allowExceptionFrequency(event.properties))
          return null
        const scrubbed = scrubAnalyticsEventProperties(event.event, {
          ...(isException ? getErrorContext() : {}),
          ...event.properties,
          app_variant: extra?.appVariant ?? 'unknown',
          development_mode: typeof __DEV__ !== 'undefined' && __DEV__,

          app_platform: Platform.OS,
          $geoip_disable: true,
        })
        if (analyticsDataProtectionMode() && scrubbed) {
          for (const key of GDPR_STRIPPED_EVENT_PROPERTIES) {
            delete scrubbed[key]
          }
        }
        return {
          ...event,
          properties: scrubbed,
        }
      },
    })

    client.setPersonPropertiesForFlags(
      { app_variant: extra?.appVariant ?? 'unknown' },
      false
    )
    client.debug(logger.isEnabled())
    if (logger.isEnabled()) {
      logger.debug('[Analytics] Initializing PostHog', {
        host,
        appVariant: extra?.appVariant ?? 'unknown',
        errorTrackingEnabled,
      })
      void client
        .ready()
        .then(() => {
          logger.debug(
            client.optedOut
              ? '[Analytics] Disabled: SDK opted out'
              : '[Analytics] Enabled',
            {
              optedOut: client.optedOut,
            }
          )
        })
        .catch((error: unknown) => {
          logger.debug('[Analytics] Initialization failed', error)
        })
    }
    return client
  } catch (error) {
    logger.debug('[Analytics] Disabled: initialization failed', error)
    return null
  }
}

export const posthogClient = createClient()
