import { useCallback, useEffect, useState } from 'react'
import { fetchWebSignupConfig } from '@/lib/appUpdate'

const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA'

export type WebSignupConfigState =
  | { status: 'loading' }
  | { status: 'ready'; siteKey: string }
  | { status: 'paused' }
  | { status: 'failed' }

export function useWebSignupConfig({
  enabled = true,
  respectPaused = false,
}: {
  enabled?: boolean
  respectPaused?: boolean
} = {}) {
  const [config, setConfig] = useState<WebSignupConfigState>({
    status: 'loading',
  })
  const [loadTry, setLoadTry] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setConfig({ status: 'loading' })
    fetchWebSignupConfig()
      .then((read) => {
        if (cancelled) return
        if (respectPaused && read?.enabled === false) {
          setConfig({ status: 'paused' })
          return
        }
        const siteKey =
          read?.turnstileSiteKey ?? (__DEV__ ? TURNSTILE_TEST_SITE_KEY : null)
        setConfig(siteKey ? { status: 'ready', siteKey } : { status: 'failed' })
      })
      .catch(() => {
        if (!cancelled) setConfig({ status: 'failed' })
      })
    return () => {
      cancelled = true
    }
  }, [enabled, respectPaused, loadTry])

  const retry = useCallback(() => setLoadTry((n) => n + 1), [])

  return { config, retry }
}
