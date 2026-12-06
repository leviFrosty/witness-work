import { useImperativeHandle, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import {
  Canvas,
  FilterMode,
  Image,
  MipmapMode,
  type SkImage,
} from '@shopify/react-native-skia'
import { useSharedValue } from 'react-native-reanimated'
import type {
  LivePixelCanvasProps,
  PixelCanvasProps,
} from '@/features/pet/render/PixelCanvas.types'

export type {
  LivePixelCanvasProps,
  PixelCanvasHandle,
  PixelCanvasProps,
} from '@/features/pet/render/PixelCanvas.types'

const SAMPLING = { filter: FilterMode.Nearest, mipmap: MipmapMode.None }

let canvasEpoch = 0
const epochListeners = new Set<() => void>()
let lastAppState = AppState.currentState
AppState.addEventListener('change', (state) => {
  const returning = state === 'active' && lastAppState === 'background'
  lastAppState = state
  if (!returning) return
  canvasEpoch += 1
  epochListeners.forEach((listener) => listener())
})
const subscribeEpoch = (listener: () => void) => {
  epochListeners.add(listener)
  return () => {
    epochListeners.delete(listener)
  }
}
const useCanvasEpoch = (): number =>
  useSyncExternalStore(subscribeEpoch, () => canvasEpoch)

export function PixelCanvas({
  image,
  width,
  height,
  remountOnForeground = false,
}: PixelCanvasProps) {
  const epoch = useCanvasEpoch()
  if (!image) return null
  return (
    <Canvas
      key={remountOnForeground ? epoch : undefined}
      style={{ width, height }}
      pointerEvents='none'
    >
      <Image
        image={image}
        x={0}
        y={0}
        width={width}
        height={height}
        sampling={SAMPLING}
      />
    </Canvas>
  )
}

export function LivePixelCanvas({
  initialImage = null,
  width,
  height,
  viewport,
  sourceWidth,
  sourceHeight,
  ref,
}: LivePixelCanvasProps) {
  const image = useSharedValue<SkImage | null>(initialImage)
  useImperativeHandle(
    ref,
    () => ({
      setImage: (next) => {
        image.set(next)
      },
    }),
    [image]
  )

  const scale = viewport && viewport[2] > 0 ? width / viewport[2] : 1
  const x = viewport ? -viewport[0] * scale : 0
  const y = viewport ? -viewport[1] * scale : 0
  const drawW =
    viewport && sourceWidth !== undefined ? sourceWidth * scale : width
  const drawH =
    viewport && sourceHeight !== undefined ? sourceHeight * scale : height

  return (
    <Canvas style={{ width, height }} pointerEvents='none'>
      <Image
        image={image}
        x={x}
        y={y}
        width={drawW}
        height={drawH}
        sampling={SAMPLING}
      />
    </Canvas>
  )
}
