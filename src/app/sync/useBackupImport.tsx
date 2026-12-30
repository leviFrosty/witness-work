import { useState } from 'react'
import { Alert } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import i18n, { type TranslationKey } from '@/lib/locales'
import { analytics } from '@/lib/analytics'
import { errorTracking } from '@/lib/errorTracking'
import { backupFromImport } from '@/app/account/portableDataFormat'
import type { BackupFile } from '@/lib/backupFile'
import { readPickedText } from '@/lib/files/readPicked'
import { recordImport } from '@/stores/importSession'
import {
  type BackupFileLock,
  BackupUnlockError,
  isLockedBackupFile,
  type LockedBackupFile,
  readLockedBackupFile,
} from '@/lib/backupFileLock'
import { restoreBackupFile } from '@/app/sync/backupFileRestore'
import { unlockWithThisAccount } from '@/app/sync/lockedBackupFile'
import { migrateServiceReports } from '@/stores/serviceReport'
import UnlockBackupSheet, {
  type PasswordUnlockResult,
} from '@/features/settings/components/backup/UnlockBackupSheet'

interface Options {
  source: 'settings' | 'onboarding'
  entryPoint?: string
}

type UnlockProblem =
  | 'invalid_file'
  | 'newer_version'
  | 'no_account_key'
  | 'wrong_account'

type Unlocked =
  | { backup: unknown; protection: BackupFileLock; wrongPasswords: number }
  | { problem: UnlockProblem }
  | { cancelled: true; wrongPasswords: number }

const UNLOCK_ALERTS: Partial<
  Record<UnlockProblem, [title: TranslationKey, body: TranslationKey]>
> = {
  no_account_key: [
    'backupUnlock_noAccount_title',
    'backupUnlock_noAccount_description',
  ],
  wrong_account: [
    'backupUnlock_otherAccount_title',
    'backupUnlock_otherAccount_description',
  ],
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const arrayCount = (store: unknown, key: string): number => {
  if (!isRecord(store)) return 0
  const list = store[key]
  return Array.isArray(list) ? list.length : 0
}

function countBackupFileRecords(data: BackupFile): number {
  let count =
    arrayCount(data.contactStore, 'contacts') +
    arrayCount(data.conversationStore, 'conversations') +
    arrayCount(data.serviceReportStore, 'dayPlans') +
    arrayCount(data.serviceReportStore, 'recurringPlans') +
    arrayCount(data.mileageStore, 'trips') +
    arrayCount(data.routineStore, 'routineEntries') +
    arrayCount(data.territoryStore, 'territoryRecords')
  const reports = isRecord(data.serviceReportStore)
    ? data.serviceReportStore.serviceReports
    : null
  if (isRecord(reports)) {
    for (const months of Object.values(reports)) {
      if (!isRecord(months)) continue
      for (const entries of Object.values(months)) {
        if (Array.isArray(entries)) count += entries.length
      }
    }
  }
  return count
}

const problemOf = (error: unknown): UnlockProblem => {
  if (!(error instanceof BackupUnlockError)) throw error
  return error.problem === 'newer' ? 'newer_version' : 'invalid_file'
}

async function unlockToAccount(file: LockedBackupFile): Promise<Unlocked> {
  try {
    const opened = await unlockWithThisAccount(file)
    if (!opened) return { problem: 'no_account_key' }
    return { backup: opened.file, protection: 'account', wrongPasswords: 0 }
  } catch (error) {
    if (error instanceof BackupUnlockError && error.problem === 'key')
      return { problem: 'wrong_account' }
    return { problem: problemOf(error) }
  }
}

export function useBackupImport({ source, entryPoint }: Options) {
  const [importing, setImporting] = useState(false)
  const [passwordFile, setPasswordFile] = useState<{
    file: LockedBackupFile
    resolve: (result: PasswordUnlockResult) => void
  } | null>(null)

  const askPassword = (file: LockedBackupFile) =>
    new Promise<PasswordUnlockResult>((resolve) =>
      setPasswordFile({ file, resolve })
    )

  const unlock = async (data: unknown): Promise<Unlocked> => {
    let file: LockedBackupFile
    try {
      file = readLockedBackupFile(data)
    } catch (error) {
      return { problem: problemOf(error) }
    }
    if (file.lock === 'account') return unlockToAccount(file)
    const result = await askPassword(file)
    const { wrongPasswords } = result
    if (result.outcome === 'cancelled')
      return { cancelled: true, wrongPasswords }
    if (result.outcome === 'unlocked')
      return {
        backup: result.unlocked.file,
        protection: 'password',
        wrongPasswords,
      }

    if (result.problem === 'unexpected')
      throw new Error("Couldn't unlock the backup file")
    return {
      problem: result.problem === 'newer' ? 'newer_version' : 'invalid_file',
    }
  }

  const importBackup = async (): Promise<boolean> => {
    const startedAt = Date.now()
    let stage = 'file_picker'
    const properties = {
      import_type: 'backup_json',
      source,
      ...(entryPoint ? { entry_point: entryPoint } : {}),
    }
    const rejectInvalidFile = () => {
      analytics.capture('import_failed', {
        ...properties,
        stage,
        elapsed_ms: Date.now() - startedAt,
        error_code: 'invalid_file',
      })
      Alert.alert(
        i18n.t('importErrorInvalidFile_title'),
        i18n.t('importErrorInvalidFile_description')
      )
      return false
    }
    setImporting(true)
    analytics.capture('import_started', properties)

    try {
      const { assets, canceled } = await DocumentPicker.getDocumentAsync({
        multiple: false,
        copyToCacheDirectory: true,
        type: 'application/json',
      })

      if (canceled || !assets?.length) {
        analytics.capture('import_cancelled', {
          ...properties,
          stage,
          elapsed_ms: Date.now() - startedAt,
        })
        return false
      }

      stage = 'read_file'
      const contents = await readPickedText(assets[0])

      stage = 'validate_file'
      let input: unknown = JSON.parse(contents)
      let protection: BackupFileLock | 'none' = 'none'
      let wrongPasswords = 0
      if (isLockedBackupFile(input)) {
        stage = 'unlock'
        const unlocked = await unlock(input)
        if ('cancelled' in unlocked) {
          analytics.capture('import_cancelled', {
            ...properties,
            stage,
            elapsed_ms: Date.now() - startedAt,
            ...(unlocked.wrongPasswords > 0
              ? { wrong_passwords: unlocked.wrongPasswords }
              : {}),
          })
          return false
        }
        if ('problem' in unlocked) {
          if (unlocked.problem === 'invalid_file') return rejectInvalidFile()
          analytics.capture('import_failed', {
            ...properties,
            stage,
            elapsed_ms: Date.now() - startedAt,
            error_code: unlocked.problem,
          })
          const [title, body] = UNLOCK_ALERTS[unlocked.problem] ?? [
            'importErrorNewerFile_title',
            'importErrorNewerFile_description',
          ]
          Alert.alert(i18n.t(title), i18n.t(body))
          return false
        }
        ;({ backup: input, protection, wrongPasswords } = unlocked)
        stage = 'validate_file'
      }
      const data = backupFromImport(input)
      if (!data) return rejectInvalidFile()

      stage = 'migrate'
      if (
        data.serviceReportStore &&
        Array.isArray((data.serviceReportStore as any).serviceReports)
      ) {
        ;(data.serviceReportStore as any).serviceReports =
          migrateServiceReports((data.serviceReportStore as any).serviceReports)
      }
      stage = 'restore'

      const restore = restoreBackupFile(data)
      if (!restore.ok && restore.problem === 'newer') {
        analytics.capture('import_failed', {
          ...properties,
          stage,
          elapsed_ms: Date.now() - startedAt,
          error_code: 'newer_version',
        })
        Alert.alert(
          i18n.t('importErrorNewerFile_title'),
          i18n.t('importErrorNewerFile_description')
        )
        return false
      }
      if (!restore.ok) return rejectInvalidFile()
      recordImport({
        method: 'backup_json',
        source,
        kind: 'restored',
        itemCount: countBackupFileRecords(data),
      })
      analytics.capture('backup_imported', {
        ...properties,
        protection,
        ...(wrongPasswords > 0 ? { wrong_passwords: wrongPasswords } : {}),
        elapsed_ms: Date.now() - startedAt,
        ...(restore.droppedRecords > 0
          ? { dropped_records: restore.droppedRecords }
          : {}),
      })
      if (restore.droppedRecords > 0)
        Alert.alert(
          i18n.t('importPartial_title'),

          i18n.t('importPartial_description', {
            count: restore.droppedRecords,
          })
        )
      return true
    } catch (error) {
      analytics.capture('import_failed', {
        ...properties,
        stage,
        elapsed_ms: Date.now() - startedAt,
        error_code:
          stage === 'validate_file' && error instanceof SyntaxError
            ? 'invalid_json'
            : 'unexpected',
      })
      errorTracking.captureException(error)
      Alert.alert(
        i18n.t('importError_title'),
        i18n.t('importError_description')
      )
      return false
    } finally {
      setImporting(false)
    }
  }

  const unlockSheet = (
    <UnlockBackupSheet
      file={passwordFile?.file ?? null}
      onFinished={(result) => {
        passwordFile?.resolve(result)
        setPasswordFile(null)
      }}
    />
  )

  return { importing, importBackup, unlockSheet }
}
