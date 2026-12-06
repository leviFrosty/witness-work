import { afterEach, describe, expect, it, vi } from 'vitest'

describe('loadCanvasKit (web)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('uses a HEAD probe and clears a failed load promise so a subsequent attempt retries', async () => {
    const loseContext = vi.fn()
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({ getExtension: () => ({ loseContext }) }),
      }),
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, status: 200 })
    vi.stubGlobal('fetch', fetchMock)

    const loadSkiaWeb = vi.fn().mockResolvedValue(undefined)
    vi.doMock('@shopify/react-native-skia/lib/module/web', () => ({
      LoadSkiaWeb: loadSkiaWeb,
    }))

    const { loadCanvasKit } = await import('./loadCanvasKit.web')

    await expect(loadCanvasKit()).rejects.toThrow(
      "CanvasKit didn't download (503)"
    )
    await expect(loadCanvasKit()).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/canvaskit.wasm', {
      method: 'HEAD',
    })
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/canvaskit.wasm', {
      method: 'HEAD',
    })
    expect(loadSkiaWeb).toHaveBeenCalledTimes(1)
  })
})
