import {
  AlphaType,
  ColorType,
  ImageFormat,
  Skia,
  type SkImage,
} from '@shopify/react-native-skia'
import type { PixelBuffer } from '@/lib/pixelArt'

export type PixelImage = SkImage

export function createPixelImage(buffer: PixelBuffer): PixelImage | null {
  const data = Skia.Data.fromBytes(
    new Uint8Array(
      buffer.data.buffer,
      buffer.data.byteOffset,
      buffer.data.byteLength
    )
  )
  return Skia.Image.MakeImage(
    {
      width: buffer.width,
      height: buffer.height,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    },
    data,
    buffer.width * 4
  )
}

export function disposePixelImage(image: PixelImage): void {
  image.dispose()
}

export function pixelImageSize(image: PixelImage): {
  width: number
  height: number
} {
  return { width: image.width(), height: image.height() }
}

export function bufferToPngBase64(buffer: PixelBuffer): string | null {
  const image = createPixelImage(buffer)
  if (!image) return null
  try {
    return image.encodeToBase64(ImageFormat.PNG, 100)
  } finally {
    image.dispose()
  }
}
