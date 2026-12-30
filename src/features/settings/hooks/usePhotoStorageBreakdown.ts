import { useEffect } from 'react'
import { create } from 'zustand'
import {
  loadPhotoStorageBreakdown,
  type PhotoStorageBreakdown,
} from '@/app/sync/photoStorage'
import { logger } from '@/lib/logger'
import { syncProvider, type SyncProvider } from '@/lib/syncTransport/provider'
import { usePreferences } from '@/stores/preferences'

type BreakdownState = {
  provider: SyncProvider | null
  breakdown: PhotoStorageBreakdown | null
  loading: boolean
  failed: boolean
}

const useBreakdownStore = create<BreakdownState>(() => ({
  provider: null,
  breakdown: null,
  loading: false,
  failed: false,
}))

let latest = 0

export function reloadPhotoStorageBreakdown(): Promise<void> {
  const run = ++latest
  const provider = syncProvider()
  useBreakdownStore.setState((prev) => ({
    provider,
    breakdown: prev.provider === provider ? prev.breakdown : null,
    loading: true,
    failed: false,
  }))
  return loadPhotoStorageBreakdown()
    .then((breakdown) => {
      if (run !== latest) return
      useBreakdownStore.setState({
        provider,
        breakdown,
        loading: false,
        failed: false,
      })
    })
    .catch((error: unknown) => {
      if (run !== latest) return
      logger.warn('[photoStorage] listing photos failed', error)
      useBreakdownStore.setState({ loading: false, failed: true })
    })
}

export function resetPhotoStorageBreakdown(): void {
  latest += 1
  useBreakdownStore.setState({
    provider: null,
    breakdown: null,
    loading: false,
    failed: false,
  })
}

export default function usePhotoStorageBreakdown(
  shown: boolean,
  refreshKey?: string | number | boolean | null
) {
  const state = useBreakdownStore()
  const provider = usePreferences(() => syncProvider())
  useEffect(() => {
    if (shown) void reloadPhotoStorageBreakdown()
  }, [shown, provider, refreshKey])
  const matches = state.provider === provider
  return {
    breakdown: matches ? state.breakdown : null,
    loading: state.loading,
    failed: matches ? state.failed : false,
    reload: reloadPhotoStorageBreakdown,
  }
}
