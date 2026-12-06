import type { Ref } from 'react'
import type { Viewport } from '@/lib/pixelArt'
import type { PixelImage } from '@/features/pet/render/pixelImage'

export type PixelCanvasHandle = {
  setImage: (image: PixelImage | null) => void
}

export type PixelCanvasProps = {
  image: PixelImage | null
  width: number
  height: number
  remountOnForeground?: boolean
}

export type LivePixelCanvasProps = {
  initialImage?: PixelImage | null
  width: number
  height: number
  viewport?: Viewport
  sourceWidth?: number
  sourceHeight?: number
  ref?: Ref<PixelCanvasHandle>
}
