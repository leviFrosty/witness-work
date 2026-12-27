import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const SQLITE_HEADER = new TextEncoder().encode('SQLite format 3\0')
const PNG_HEADER = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
])

const native = vi.hoisted(() => ({
  header: new Uint8Array(),
  getAllAsync: vi.fn(),
  captureException: vi.fn(),
}))

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/analytics', () => ({ analytics: { capture: vi.fn() } }))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: native.captureException },
}))
vi.mock('@/lib/import/writeMappedData', () => ({
  writeMappedDataToStores: vi.fn(),
}))
vi.mock('expo-document-picker', () => ({
  getDocumentAsync: vi.fn(async () => ({
    canceled: false,
    assets: [{ uri: 'file:///picked/backup.mytimedb' }],
  })),
}))
vi.mock('expo-file-system', () => {
  class MockDirectory {
    create() {}
  }
  class MockFile {
    exists = true
    async copy() {}
    delete() {}
    open() {
      return {
        readBytes: vi.fn(async () => native.header),
        close: vi.fn(),
      }
    }
  }
  return {
    Directory: MockDirectory,
    File: MockFile,
    FileMode: { ReadOnly: 'r' },
    Paths: { document: new MockDirectory() },
  }
})
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn(async () => ({
    execAsync: vi.fn(async () => undefined),
    getAllAsync: native.getAllAsync,
    closeAsync: vi.fn(async () => undefined),
  })),
}))

import * as SQLite from 'expo-sqlite'
import { useMytimeImport } from '@/features/mytime-import/hooks/useMytimeImport'

type Hook = ReturnType<typeof useMytimeImport>

const renderImport = () => {
  let latest: Hook | undefined
  const Probe = ({ onResult }: { onResult: (hook: Hook) => void }) => {
    onResult(useMytimeImport({ publisherMode: 'fillIfUnset' }))
    return null
  }
  act(() => {
    create(
      createElement(Probe, {
        onResult: (hook) => {
          latest = hook
        },
      })
    )
  })
  return () => latest as Hook
}

describe('useMytimeImport — files that are not a SQLite database', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    native.header = SQLITE_HEADER
  })

  it('shows the invalid-file message when SQLite rejects the first read', async () => {
    native.getAllAsync.mockRejectedValue(
      new Error(
        "Call to function 'NativeStatement.finalizeAsync' has been rejected.\n→ Caused by: Error code 26: file is not a database"
      )
    )
    const result = renderImport()
    await act(() => result().pickAndParse())

    expect(result().status).toBe('error')
    expect(result().errorKind).toBe('invalidFile')
    expect(native.captureException).not.toHaveBeenCalled()
  })

  it('rejects a file without the SQLite header before opening it', async () => {
    native.header = PNG_HEADER
    const result = renderImport()
    await act(() => result().pickAndParse())

    expect(SQLite.openDatabaseAsync).not.toHaveBeenCalled()
    expect(result().status).toBe('error')
    expect(result().errorKind).toBe('invalidFile')
    expect(native.captureException).not.toHaveBeenCalled()
  })

  it('still reports a genuine failure past the first read', async () => {
    native.getAllAsync.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT name FROM sqlite_master'))
        return [{ name: 'ZCALL' }, { name: 'ZRETURNVISIT' }]
      throw new Error('Something unrelated broke')
    })
    const result = renderImport()
    await act(() => result().pickAndParse())

    expect(result().errorKind).toBe('unexpected')
    expect(native.captureException).toHaveBeenCalledTimes(1)
  })
})
