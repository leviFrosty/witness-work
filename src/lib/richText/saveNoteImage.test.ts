import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  platform: { OS: 'ios' as string },
  move: vi.fn<(from: string, to: string) => Promise<void>>(
    async () => undefined
  ),
  manipulateAsync: vi.fn(async () => ({
    uri: 'file:///cache/resized.jpg',
    width: 1200,
    height: 900,
  })),
  ensureNoteImageDirectory: vi.fn(async () => undefined),
  markNoteImagesLocal: vi.fn(),
  putWebPhoto: vi.fn(),
  renderJpeg: vi.fn(async () => ({
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }),
    width: 800,
    height: 600,
  })),
}))

vi.mock('react-native', () => ({ Platform: mocks.platform }))
vi.mock('expo-file-system', () => {
  class MockFile {
    readonly uri: string
    constructor(uri: string) {
      this.uri = uri
    }
    move(destination: MockFile) {
      return mocks.move(this.uri, destination.uri)
    }
  }
  return { File: MockFile }
})
vi.mock('expo-image-manipulator', () => ({
  manipulateAsync: mocks.manipulateAsync,
  SaveFormat: { JPEG: 'jpeg' },
}))
vi.mock('expo-crypto', () => ({
  randomUUID: () => '11111111-2222-3333-4444-555555555555',
}))
vi.mock('@/lib/richText/noteImages', () => ({
  ensureNoteImageDirectory: mocks.ensureNoteImageDirectory,
  markNoteImagesLocal: mocks.markNoteImagesLocal,
  noteImagePath: (id: string) => `file:///docs/note-images/${id}.jpg`,
}))
vi.mock('@/lib/files/webPhotoStore', () => ({
  putWebPhoto: mocks.putWebPhoto,
}))
vi.mock('@/lib/files/webImages', () => ({
  renderJpeg: mocks.renderJpeg,
}))
vi.mock('@/lib/photoEncoding', () => ({
  notePhotoEncoding: () => ({ maxSide: 2048, quality: 0.8, optimized: false }),
  resizeToFit: () => null,
}))

import { saveNoteImage } from '@/lib/richText/saveNoteImage'

describe('saveNoteImage', () => {
  beforeEach(() => {
    mocks.platform.OS = 'ios'
    vi.clearAllMocks()
  })

  it('moves the encoded JPEG into note-images via modern File.move on native', async () => {
    const saved = await saveNoteImage('file:///picked/photo.jpg', {
      width: 1200,
      height: 900,
    })

    expect(mocks.ensureNoteImageDirectory).toHaveBeenCalledTimes(1)
    expect(mocks.move).toHaveBeenCalledWith(
      'file:///cache/resized.jpg',
      'file:///docs/note-images/11111111-2222-3333-4444-555555555555.jpg'
    )
    expect(mocks.markNoteImagesLocal).toHaveBeenCalledWith([
      '11111111-2222-3333-4444-555555555555',
    ])
    expect(saved).toEqual({
      id: '11111111-2222-3333-4444-555555555555',
      width: 1200,
      height: 900,
    })
  })

  it('stores encoded JPEGs in webPhotoStore without touching native File on web', async () => {
    mocks.platform.OS = 'web'

    const saved = await saveNoteImage('blob:source')

    expect(mocks.move).not.toHaveBeenCalled()
    expect(mocks.putWebPhoto).toHaveBeenCalledTimes(1)
    expect(mocks.putWebPhoto.mock.calls[0][0]).toBe(
      '11111111-2222-3333-4444-555555555555'
    )
    expect(mocks.markNoteImagesLocal).toHaveBeenCalledWith([
      '11111111-2222-3333-4444-555555555555',
    ])
    expect(saved).toEqual({
      id: '11111111-2222-3333-4444-555555555555',
      width: 800,
      height: 600,
    })
  })
})
