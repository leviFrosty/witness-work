import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LockedBackupFile } from '@/lib/backupFileLock'

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  canExportFiles: vi.fn<() => Promise<boolean>>(),
  prepareExport: vi.fn(),
  deliverExport: vi.fn(),
  setPreferences: vi.fn(),
  capture: vi.fn(),
  captureException: vi.fn(),
}))

vi.mock('react-native', () => ({
  Alert: { alert: mocks.alert },
  Platform: { OS: 'ios' },
}))
vi.mock('@/app/sync/lockedBackupFile', () => ({
  createLockedBackupFile: vi.fn(),
}))
vi.mock('@/lib/analytics', () => ({
  analytics: { capture: mocks.capture },
}))
vi.mock('@/lib/files/exportFile', () => ({
  canExportFiles: mocks.canExportFiles,
  prepareExport: mocks.prepareExport,
  deliverExport: mocks.deliverExport,
}))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: mocks.captureException },
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/temporaryCopies', () => ({
  BACKUP_EXPORT_FILE_NAME: 'backup.json',
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: {
    getState: () => ({ set: mocks.setPreferences }),
  },
}))

import useBackupExport from '@/features/settings/hooks/useBackupExport'

const FILE = { version: 1 } as unknown as LockedBackupFile

describe('useBackupExport', () => {
  let renderer: ReactTestRenderer | null = null
  let latest!: ReturnType<typeof useBackupExport>
  const capture = (next: ReturnType<typeof useBackupExport>) => {
    latest = next
  }

  function Probe({
    onValue,
  }: {
    onValue: (next: ReturnType<typeof useBackupExport>) => void
  }) {
    onValue(useBackupExport('settings'))
    return null
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.canExportFiles.mockResolvedValue(true)
    mocks.prepareExport.mockResolvedValue({ uri: 'file:///backup.json' })
    mocks.deliverExport.mockResolvedValue(undefined)
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('updates lastBackupDate only after deliverExport succeeds', async () => {
    const order: string[] = []
    mocks.prepareExport.mockImplementation(async () => {
      order.push('prepare')
      return { uri: 'file:///backup.json' }
    })
    mocks.deliverExport.mockImplementation(async () => {
      order.push('deliver')
    })
    mocks.setPreferences.mockImplementation(() => {
      order.push('setLastBackupDate')
    })

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    await act(async () => {
      await latest.share(FILE)
    })

    expect(order).toEqual(['prepare', 'deliver', 'setLastBackupDate'])
    expect(mocks.setPreferences).toHaveBeenCalledWith({
      lastBackupDate: expect.any(Date),
    })
  })

  it('does not update lastBackupDate when prepareExport fails', async () => {
    mocks.prepareExport.mockRejectedValueOnce(new Error('disk full'))

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    await act(async () => {
      await latest.share(FILE)
    })

    expect(mocks.setPreferences).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith(
      'errorExporting',
      'errorExporting_description'
    )
  })

  it('does not update lastBackupDate when deliverExport fails', async () => {
    mocks.deliverExport.mockRejectedValueOnce(new Error('share sheet failed'))

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    await act(async () => {
      await latest.share(FILE)
    })

    expect(mocks.setPreferences).not.toHaveBeenCalled()
    expect(mocks.alert).toHaveBeenCalledWith(
      'errorExporting',
      'errorExporting_description'
    )
  })
})
