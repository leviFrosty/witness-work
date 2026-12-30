import { useEffect } from 'react'
import { create } from 'zustand'
import { loadPlatformSyncStorageUsage } from '@/app/sync/photoStorage'
import { logger } from '@/lib/logger'
import type { SyncStorageUsage } from '@/lib/syncTransport/types'

type PlatformStorageState = {
  usage: SyncStorageUsage | null
  loading: boolean
  failed: boolean
}

const usePlatformStorageStore = create<PlatformStorageState>(() => ({
  usage: null,
  loading: false,
  failed: false,
}))

let latest = 0

export function reloadPlatformSyncStorage(): Promise<void> {
  const run = ++latest
  usePlatformStorageStore.setState({ loading: true, failed: false })
  return loadPlatformSyncStorageUsage()
    .then((usage) => {
      if (run !== latest) return
      usePlatformStorageStore.setState({
        usage,
        loading: false,
        failed: false,
      })
    })
    .catch((error: unknown) => {
      if (run !== latest) return
      logger.warn('[platformSyncStorage] reading storage usage failed', error)
      usePlatformStorageStore.setState({ loading: false, failed: true })
    })
}

export function resetPlatformSyncStorage(): void {
  latest += 1
  usePlatformStorageStore.setState({
    usage: null,
    loading: false,
    failed: false,
  })
}

export default function usePlatformSyncStorage({
  shown,
  focused = true,
  available,
  refreshKey,
}: {
  shown: boolean
  focused?: boolean
  available: boolean
  refreshKey?: string | number | boolean | null
}) {
  const state = usePlatformStorageStore()

  useEffect(() => {
    if (!shown) {
      resetPlatformSyncStorage()
      return
    }
    if (!focused || !available) return
    void reloadPlatformSyncStorage()
  }, [shown, focused, available, refreshKey])

  return {
    ...state,
    reload: reloadPlatformSyncStorage,
  }
}
