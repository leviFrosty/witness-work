import type { PixelBuffer } from '@/lib/pixelArt'

export type WebPixelImage = {
  readonly width: number
  readonly height: number
  readonly imageData: ImageData
}

export type PixelImage = WebPixelImage

function toImageData(buffer: PixelBuffer): ImageData | null {
  if (typeof ImageData === 'undefined') return null
  const copy = new Uint8ClampedArray(buffer.data)
  return new ImageData(copy, buffer.width, buffer.height)
}

export function createPixelImage(buffer: PixelBuffer): PixelImage | null {
  if (buffer.width <= 0 || buffer.height <= 0) return null
  const imageData = toImageData(buffer)
  if (!imageData) return null
  return {
    width: buffer.width,
    height: buffer.height,
    imageData,
  }
}

export function disposePixelImage(_image: PixelImage): void {}

export function pixelImageSize(image: PixelImage): {
  width: number
  height: number
} {
  return { width: image.width, height: image.height }
}

export function bufferToPngBase64(buffer: PixelBuffer): string | null {
  if (typeof document === 'undefined') return null
  const imageData = toImageData(buffer)
  if (!imageData) return null
  const canvas = document.createElement('canvas')
  canvas.width = buffer.width
  canvas.height = buffer.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.putImageData(imageData, 0, 0)
  const url = canvas.toDataURL('image/png')
  const prefix = 'data:image/png;base64,'
  return url.startsWith(prefix) ? url.slice(prefix.length) : null
}
