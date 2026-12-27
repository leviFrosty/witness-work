import { describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  write: vi.fn(async () => {}),
  shareAsync: vi.fn(async () => {}),
  isAvailableAsync: vi.fn(async () => true),
}))
vi.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' } },
  File: class {
    readonly uri: string
    constructor(dir: { uri: string }, name: string) {
      this.uri = `${dir.uri}${name}`
    }
    write = native.write
  },
}))
vi.mock('expo-sharing', () => ({
  shareAsync: native.shareAsync,
  isAvailableAsync: native.isAvailableAsync,
}))

import {
  canExportFiles,
  deliverExport,
  prepareExport,
} from '@/lib/files/exportFile'

describe('native file export', () => {
  it('writes text to the cache folder and opens the share sheet', async () => {
    await expect(canExportFiles()).resolves.toBe(true)
    const prepared = await prepareExport({
      fileName: 'trips.csv',
      mimeType: 'text/csv',
      uti: 'public.comma-separated-values-text',
      dialogTitle: 'Export CSV',
      text: 'a,b',
      purpose: 'save',
    })
    expect(native.write).toHaveBeenCalledWith('a,b')
    await deliverExport(prepared)
    expect(native.shareAsync).toHaveBeenCalledWith('file:///cache/trips.csv', {
      mimeType: 'text/csv',
      UTI: 'public.comma-separated-values-text',
      dialogTitle: 'Export CSV',
    })
  })

  it('writes images as base64', async () => {
    const prepared = await prepareExport({
      fileName: 'pet.png',
      mimeType: 'image/png',
      base64: 'iVBORw0KGgo=',
      purpose: 'send',
    })
    expect(prepared.uri).toBe('file:///cache/pet.png')
    expect(native.write).toHaveBeenLastCalledWith('iVBORw0KGgo=', {
      encoding: 'base64',
    })
  })
})
