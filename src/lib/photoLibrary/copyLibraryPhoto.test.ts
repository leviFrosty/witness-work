import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  info: {
    id: 'asset-1',
    uri: 'file:///var/mobile/Media/DCIM/100APPLE/IMG_0001.HEIC',
    width: 1200,
    height: 900,
    filename: 'IMG_0001.HEIC',
  },
  exif: {
    '{TIFF}': { Make: 'Apple' },
    '{Exif}': { FNumber: 1.8 },
    '{GPS}': { Latitude: 40.7128 },
  } as Record<string, unknown>,
  fileInfo: { exists: true, size: 42_000 } as
    | { exists: true; size: number }
    | { exists: false; size?: number },
  createDir: vi.fn(),
  copyFile: vi.fn<(from: string, to: string) => Promise<void> | void>(
    async () => undefined
  ),
  getInfo: vi.fn(async () => state.info),
  getExif: vi.fn(async () => state.exif),
}))

vi.mock('expo-file-system', () => {
  const join = (...parts: Array<string | { uri: string }>) =>
    parts
      .map((part) => (typeof part === 'string' ? part : part.uri))
      .reduce((acc, part) =>
        acc ? `${acc.replace(/\/$/, '')}/${part.replace(/^\//, '')}` : part
      )

  class MockDirectory {
    uri: string
    constructor(...parts: Array<string | { uri: string }>) {
      const joined = join(...parts)
      this.uri = joined.endsWith('/') ? joined : `${joined}/`
    }
    create(options?: unknown) {
      state.createDir(this.uri, options)
    }
  }

  class MockFile {
    uri: string
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = join(...parts)
    }
    get exists() {
      return state.fileInfo.exists
    }
    get size() {
      return state.fileInfo.exists ? state.fileInfo.size : 0
    }
    async copy(destination: { uri: string }) {
      await state.copyFile(this.uri, destination.uri)
    }
  }

  return {
    Directory: MockDirectory,
    File: MockFile,
    Paths: { cache: new MockDirectory('file:///cache/') },
  }
})

vi.mock('expo-crypto', () => ({
  randomUUID: () => 'uuid-123',
}))

vi.mock('expo-media-library', () => ({
  Asset: class {
    id: string
    constructor(id: string) {
      this.id = id
    }
    getInfo = state.getInfo
    getExif = state.getExif
  },
}))

import { copyLibraryPhoto } from '@/lib/photoLibrary/copyLibraryPhoto'

beforeEach(() => {
  vi.clearAllMocks()
  state.info = {
    id: 'asset-1',
    uri: 'file:///var/mobile/Media/DCIM/100APPLE/IMG_0001.HEIC',
    width: 1200,
    height: 900,
    filename: 'IMG_0001.HEIC',
  }
  state.fileInfo = { exists: true, size: 42_000 }
})

describe('copyLibraryPhoto', () => {
  it('lowercases the URI extension and maps its mimeType', async () => {
    const asset = await copyLibraryPhoto('asset-1', { exif: true })

    expect(state.createDir).toHaveBeenCalledWith('file:///cache/ImagePicker/', {
      intermediates: true,
      idempotent: true,
    })
    expect(state.copyFile).toHaveBeenCalledWith(
      'file:///var/mobile/Media/DCIM/100APPLE/IMG_0001.HEIC',
      'file:///cache/ImagePicker/uuid-123.heic'
    )
    expect(asset).toEqual({
      uri: 'file:///cache/ImagePicker/uuid-123.heic',
      assetId: 'asset-1',
      width: 1200,
      height: 900,
      type: 'image',
      fileName: 'IMG_0001.HEIC',
      fileSize: 42_000,
      mimeType: 'image/heic',
      exif: {
        Make: 'Apple',
        FNumber: 1.8,
        GPSLatitude: 40.7128,
      },
    })
  })

  it('strips query strings and fragments before reading the extension', async () => {
    state.info.uri = 'file:///var/mobile/photo.PNG?size=full#top'

    const asset = await copyLibraryPhoto('asset-1', { exif: false })

    expect(asset.uri).toBe('file:///cache/ImagePicker/uuid-123.png')
    expect(asset.mimeType).toBe('image/png')
    expect(asset.exif).toBeNull()
    expect(state.getExif).not.toHaveBeenCalled()
  })

  it.each([
    ['extensionless URI', 'file:///var/mobile/IMG_0001'],
    ['trailing-dot URI', 'file:///var/mobile/IMG_0001.'],
    ['dot in directory only', 'file:///var/mobile/com.apple.photos/IMG_0001'],
    ['dotfile basename', 'file:///var/mobile/.hidden'],
    ['dot in query string only', 'file:///var/mobile/IMG_0001?version=1.2'],
    ['ph:// URI', 'ph://CC95F08C-88C3-4012-9D6D-64A413D254B3/L0/001'],
    ['empty URI', ''],
  ])('falls back to jpg for %s', async (_label, uri) => {
    state.info.uri = uri

    const asset = await copyLibraryPhoto('asset-1', { exif: false })

    expect(state.copyFile).toHaveBeenCalledWith(
      uri,
      'file:///cache/ImagePicker/uuid-123.jpg'
    )
    expect(asset.uri).toBe('file:///cache/ImagePicker/uuid-123.jpg')
    expect(asset.mimeType).toBe('image/jpeg')
  })

  it('omits fileSize when copied file info reports missing', async () => {
    state.fileInfo = { exists: false }

    const asset = await copyLibraryPhoto('asset-1', { exif: false })

    expect(asset.fileSize).toBeUndefined()
  })
})
