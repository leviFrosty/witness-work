import { formatBytes } from '@/lib/formatBytes'
import i18n from '@/lib/locales'
import type { SyncStorageUsage } from '@/lib/syncTransport/types'

export function formatPlatformStorageDescription(
  usage: SyncStorageUsage | null,
  photoBytes: number,
  failed: boolean
): string | undefined {
  if (!usage)
    return failed ? i18n.t('platformSyncStorage_loadFailed') : undefined
  const lines: string[] = []
  if (usage.dataBytes !== null && photoBytes > 0) {
    lines.push(
      i18n.t('platformSyncStorage_breakdown', {
        data: formatBytes(usage.dataBytes),
        photos: formatBytes(photoBytes),
      })
    )
  } else if (usage.dataBytes !== null) {
    lines.push(
      i18n.t('platformSyncStorage_dataOnly', {
        data: formatBytes(usage.dataBytes),
      })
    )
  } else if (photoBytes > 0) {
    lines.push(
      i18n.t('platformSyncStorage_photosOnly', {
        photos: formatBytes(photoBytes),
      })
    )
  }
  if (usage.account) {
    lines.push(
      usage.account.limit !== null
        ? i18n.t('platformSyncStorage_googleAccountUsage', {
            used: formatBytes(usage.account.used),
            limit: formatBytes(usage.account.limit),
          })
        : i18n.t('platformSyncStorage_googleAccountUsed', {
            used: formatBytes(usage.account.used),
          })
    )
  }
  return lines.length > 0 ? lines.join('\n') : undefined
}
