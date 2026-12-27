import * as SQLite from 'expo-sqlite'
import {
  Directory,
  File,
  FileMode,
  Paths,
  type FileHandle,
} from 'expo-file-system'
import type { MytimeRawTables } from '@/features/mytime-import/lib/mytimeSchema'
import {
  classifyFileHead,
  FILE_HEAD_LENGTH,
  MytimeImportError,
  readMytimeTables,
  type MytimeFileKind,
  type MytimeTableSource,
} from '@/features/mytime-import/lib/readMytimeTables'

export * from '@/features/mytime-import/lib/readMytimeTables'

export const canReadMytimeDb = true

const nativeSource = (db: SQLite.SQLiteDatabase): MytimeTableSource => ({
  async listTables() {
    const rows = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    )
    return new Set(rows.map((r) => r.name))
  },
  async listColumns(table) {
    const rows = await db.getAllAsync<{ name: string }>(
      `PRAGMA table_info("${table}")`
    )
    return new Set(rows.map((r) => r.name))
  },
  async selectAll<T>(table: string, columns: readonly string[]) {
    const cols = columns.map((c) => `"${c}"`).join(', ')
    return db.getAllAsync<T>(`SELECT ${cols} FROM "${table}"`)
  },
})

const IMPORT_DB_FILENAME = 'mytime-import-source.sqlite'

const deleteIfExists = (file: File): void => {
  try {
    if (file.exists) file.delete()
  } catch {
    return
  }
}

const closeQuietly = (handle: FileHandle | undefined): void => {
  try {
    handle?.close()
  } catch {
    return
  }
}

const copyIntoSqliteDir = async (uri: string): Promise<File> => {
  const sqliteDir = new Directory(Paths.document, 'SQLite')
  sqliteDir.create({ intermediates: true, idempotent: true })
  const dest = new File(sqliteDir, IMPORT_DB_FILENAME)
  await new File(uri).copy(dest, { overwrite: true })
  return dest
}

const readFileKind = async (file: File): Promise<MytimeFileKind> => {
  let handle: FileHandle | undefined
  try {
    handle = file.open(FileMode.ReadOnly)
    const head = await handle.readBytes(FILE_HEAD_LENGTH)
    return classifyFileHead(head)
  } catch {
    return 'unknown'
  } finally {
    closeQuietly(handle)
  }
}

export async function readMytimeDb(
  uri: string,
  _file?: Blob
): Promise<MytimeRawTables> {
  const dbFile = await copyIntoSqliteDir(uri)

  let db: SQLite.SQLiteDatabase | undefined
  try {
    const fileKind = await readFileKind(dbFile)
    if (fileKind !== 'sqlite') {
      throw new MytimeImportError(
        'openFailed',
        `File does not start with the SQLite header (${fileKind}).`,
        fileKind
      )
    }
    try {
      db = await SQLite.openDatabaseAsync(IMPORT_DB_FILENAME)
      await db.execAsync('PRAGMA query_only = ON')
    } catch (e) {
      throw new MytimeImportError(
        'openFailed',
        `Could not open the file as a database: ${String(e)}`
      )
    }
    return await readMytimeTables(nativeSource(db))
  } finally {
    if (db) await db.closeAsync().catch(() => undefined)
    deleteIfExists(dbFile)
  }
}
