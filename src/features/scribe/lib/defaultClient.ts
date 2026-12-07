import { fetch as expoFetch } from 'expo/fetch'
import apis from '@/constants/apis'
import { accountSessions } from '@/lib/serverAccount'
import { linkBeforePaidCall } from '@/lib/serverAccount/revenueCatLinkRuntime'
import {
  createScribeClient,
  type ScribeClient,
} from '@/features/scribe/lib/scribeClient'
import { useScribeStatusStore } from '@/features/scribe/stores/status'
import { scribeTermsPending } from '@/features/scribe/stores/consent'
import { ScribeClientError } from '@/features/scribe/lib/errors'
import { analyticsEventsAllowed } from '@/lib/analyticsPolicy'
import { logger } from '@/lib/logger'
import { usePreferences } from '@/stores/preferences'

let defaultClient: ScribeClient | null = null
let override: ScribeClient | null = null

const requireAgreement = () => {
  if (!scribeTermsPending()) return
  logger.warn('[scribe] stopped a call before the Terms of Use were accepted')
  throw new ScribeClientError('cancelled')
}

export const withAgreement = (client: ScribeClient): ScribeClient => ({
  ...client,
  suggestions: async (...args) => {
    requireAgreement()
    return client.suggestions(...args)
  },
  step: async (...args) => {
    requireAgreement()
    return client.step(...args)
  },
  transcribe: async (...args) => {
    requireAgreement()
    return client.transcribe(...args)
  },
  territoryNotes: async (...args) => {
    requireAgreement()
    return client.territoryNotes(...args)
  },
})

const buildDefaultClient = (): ScribeClient =>
  withAgreement(
    createScribeClient({
      urls: {
        status: apis.scribeStatus,
        usage: apis.scribeUsage,
        suggestions: apis.scribeSuggestions,
        step: apis.scribeStep,
        transcribe: apis.scribeTranscribe,
        territoryNotes: apis.scribeTerritoryNotes,
      },

      streamFetch: ((input, init) =>
        expoFetch(input as never, init as never)) as typeof fetch,
      sessions: {
        withSession: (run, call) =>
          accountSessions.withSession((authorization) => run(authorization), {
            signal: call?.signal,
          }),
      },
      linkBeforePaidCall,
      extraHeaders: () => ({
        ...(!analyticsEventsAllowed() ? { 'x-ww-analytics-opt-out': '1' } : {}),
        ...(usePreferences.getState().dataProtectionMode
          ? { 'x-ww-data-protection': '1' }
          : {}),
      }),
    })
  )

export function scribeClient(): ScribeClient {
  if (override) return override
  return (defaultClient ??= buildDefaultClient())
}

export function setScribeClientOverride(client: ScribeClient | null): void {
  if (!__DEV__) return
  override = client
  useScribeStatusStore.setState({ devClient: client !== null })
}

export const hasScribeClientOverride = (): boolean => override !== null
