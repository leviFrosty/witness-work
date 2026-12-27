import { File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import type { ExportFile } from '@/lib/files/exportFile.types'

export type { ExportFile } from '@/lib/files/exportFile.types'

export type PreparedExport = { uri: string; file: ExportFile }

export const canExportFiles = (): Promise<boolean> => Sharing.isAvailableAsync()

export async function prepareExport(file: ExportFile): Promise<PreparedExport> {
  const target = new File(Paths.cache, file.fileName)
  if ('base64' in file) await target.write(file.base64, { encoding: 'base64' })
  else await target.write(file.text)
  return { uri: target.uri, file }
}

export async function deliverExport({
  uri,
  file,
}: PreparedExport): Promise<void> {
  await Sharing.shareAsync(uri, {
    mimeType: file.mimeType,
    ...(file.uti ? { UTI: file.uti } : {}),
    ...(file.dialogTitle ? { dialogTitle: file.dialogTitle } : {}),
  })
}
