import { Platform } from 'react-native'
import { getRandomBytes } from 'expo-crypto'
import { accountKey } from '@/app/account/accountKey'
import { backupFileFromPayload } from '@/app/account/backupData'
import type { DownloadedSlot } from '@/app/account/backupRestore'
import { analytics } from '@/lib/analytics'
import { lockWithAccountKey } from '@/lib/backupFileLock'
import {
  canExportFiles,
  deliverExport,
  prepareExport,
} from '@/lib/files/exportFile'

export async function downloadSnapshotFile(
  slot: Extract<DownloadedSlot, { ok: true }>
): Promise<'shared' | 'unavailable'> {
  if (!(await canExportFiles())) return 'unavailable'
  const key = await accountKey.peek()
  if (!key) throw new Error('Account key unavailable')
  const locked = await lockWithAccountKey(
    backupFileFromPayload(slot.payload),
    key,
    {
      origin: {
        deviceName: slot.deviceName,
        platform: slot.platform,
        createdAt: slot.createdAt,
      },
      randomBytes: getRandomBytes,
    }
  )
  const date = new Date(slot.uploadedAt).toISOString().slice(0, 10)
  const prepared = await prepareExport({
    fileName: `witness-work-snapshot-${date}.json`,
    mimeType: 'application/json',
    text: JSON.stringify(locked),
    purpose: 'save',
  })
  await deliverExport(prepared)
  analytics.capture('backup_exported', {
    source: 'snapshot',
    entry_point: 'settings',
    destination: Platform.OS === 'web' ? 'download' : 'share_sheet',
    protection: 'account',
  })
  return 'shared'
}
