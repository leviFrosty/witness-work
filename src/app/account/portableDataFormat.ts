import { isBackupFile, type BackupFile } from '@/lib/backupFile'

export const PORTABLE_EXPORT_HEADER = {
  format: 'witnesswork-portable-export',
  version: 1,
} as const

export function backupFromImport(data: unknown): BackupFile | null {
  if (
    typeof data === 'object' &&
    data !== null &&
    'format' in data &&
    data.format === PORTABLE_EXPORT_HEADER.format
  ) {
    if (
      !('version' in data) ||
      data.version !== PORTABLE_EXPORT_HEADER.version ||
      !('local' in data) ||
      typeof data.local !== 'object' ||
      data.local === null ||
      !('backupStores' in data.local)
    )
      return null
    data = data.local.backupStores
  }
  return isBackupFile(data) ? data : null
}
