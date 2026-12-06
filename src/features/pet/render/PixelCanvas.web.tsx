import { useImperativeHandle, useLayoutEffect, useRef } from 'react'
import type { Viewport } from '@/lib/pixelArt'
import type { PixelImage } from '@/features/pet/render/pixelImage'
import type { WebPixelImage } from '@/features/pet/render/pixelImage.web'
import type {
  LivePixelCanvasProps,
  PixelCanvasProps,
} from '@/features/pet/render/PixelCanvas.types'

export type {
  LivePixelCanvasProps,
  PixelCanvasHandle,
  PixelCanvasProps,
} from '@/features/pet/render/PixelCanvas.types'

function paintBuffer(
  canvas: HTMLCanvasElement,
  image: PixelImage | null,
  viewport?: Viewport
) {
  if (!image) {
    const ctx = canvas.getContext('2d')
    ctx?.clearRect(0, 0, canvas.width, canvas.height)
    return
  }
  const webImage = image as unknown as WebPixelImage
  const targetW = viewport ? viewport[2] : webImage.width
  const targetH = viewport ? viewport[3] : webImage.height
  if (targetW <= 0 || targetH <= 0) return
  if (canvas.width !== targetW) canvas.width = targetW
  if (canvas.height !== targetH) canvas.height = targetH
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  if (viewport) {
    const [vx, vy, vw, vh] = viewport
    ctx.putImageData(webImage.imageData, -vx, -vy, vx, vy, vw, vh)
  } else {
    ctx.putImageData(webImage.imageData, 0, 0)
  }
}

export function PixelCanvas({ image, width, height }: PixelCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    paintBuffer(canvas, image)
  }, [image])

  if (!image) return null

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      style={{
        display: 'block',
        width,
        height,
        pointerEvents: 'none',
        imageRendering: 'pixelated',
      }}
    />
  )
}

export function LivePixelCanvas({
  initialImage = null,
  width,
  height,
  viewport,
  ref,
}: LivePixelCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imageRef = useRef<PixelImage | null>(initialImage)
  const viewportRef = useRef<Viewport | undefined>(viewport)

  const vx = viewport?.[0]
  const vy = viewport?.[1]
  const vw = viewport?.[2]
  const vh = viewport?.[3]

  useImperativeHandle(
    ref,
    () => ({
      setImage: (next) => {
        imageRef.current = next
        const canvas = canvasRef.current
        if (canvas) paintBuffer(canvas, next, viewportRef.current)
      },
    }),
    []
  )

  useLayoutEffect(() => {
    const nextViewport: Viewport | undefined =
      vx !== undefined &&
      vy !== undefined &&
      vw !== undefined &&
      vh !== undefined
        ? [vx, vy, vw, vh]
        : undefined
    viewportRef.current = nextViewport
    const canvas = canvasRef.current
    if (canvas) paintBuffer(canvas, imageRef.current, nextViewport)
  }, [vx, vy, vw, vh])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      style={{
        display: 'block',
        width,
        height,
        pointerEvents: 'none',
        imageRendering: 'pixelated',
      }}
    />
  )
}
