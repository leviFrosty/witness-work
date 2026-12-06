import { useState, type ReactNode } from 'react'
import {
  PixelRatio,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native'
import { createLru, type PixelBuffer } from '@/lib/pixelArt'
import {
  cssColor,
  coinIcon,
  gameFrame,
  gamePaper,
  type CoinIconSize,
  type GameFrameKind,
  type GamePalette,
} from '@/features/pet/art/gameUi'
import { crispScale, pixelsIn } from '@/features/pet/render/crispScale'
import { PixelCanvas } from '@/features/pet/render/PixelCanvas'
import {
  createPixelImage,
  pixelImageSize,
  type PixelImage,
} from '@/features/pet/render/pixelImage'

const SHOP_PIXEL_PT = 2.4

export const gamePixelScale = (): number =>
  crispScale(SHOP_PIXEL_PT, 1, PixelRatio.get())

const images = createLru<PixelImage | null>(96)

const cachedImage = (key: string, make: () => PixelBuffer): PixelImage | null =>
  images.getOrCreate(key, () => createPixelImage(make()))

export function GamePixelImage({
  cacheKey,
  make,
  scale = gamePixelScale(),
  style,
}: {
  cacheKey: string
  make: () => PixelBuffer
  scale?: number
  style?: StyleProp<ViewStyle>
}) {
  const image = cachedImage(cacheKey, make)
  if (!image) return null
  const size = pixelImageSize(image)
  const width = size.width * scale
  const height = size.height * scale
  return (
    <View style={[{ width, height }, style]} pointerEvents='none'>
      <PixelCanvas
        image={image}
        width={width}
        height={height}
        remountOnForeground
      />
    </View>
  )
}

export function CoinIcon({
  size = 'small',
  scale,
  style,
}: {
  size?: CoinIconSize

  scale?: number
  style?: StyleProp<ViewStyle>
}) {
  return (
    <GamePixelImage
      cacheKey={`coin|${size}`}
      make={() => coinIcon(size)}
      scale={scale}
      style={style}
    />
  )
}

function useMeasured(scale: number) {
  const [size, setSize] = useState({ w: 0, h: 0 })
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout
    const w = pixelsIn(width, scale)
    const h = pixelsIn(height, scale)
    setSize((last) => (last.w === w && last.h === h ? last : { w, h }))
  }
  return { ...size, onLayout }
}

function Backdrop({
  image,
  w,
  h,
  scale,
}: {
  image: PixelImage | null
  w: number
  h: number
  scale: number
}) {
  if (!image) return null
  const width = w * scale
  const height = h * scale
  return (
    <View
      pointerEvents='none'
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height,
      }}
    >
      <PixelCanvas
        image={image}
        width={width}
        height={height}
        remountOnForeground
      />
    </View>
  )
}

export function GameArtBox({
  cacheKey,
  make,
  style,
  children,
}: {
  cacheKey: string
  make: (w: number, h: number) => PixelBuffer
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}) {
  const scale = gamePixelScale()
  const { w, h, onLayout } = useMeasured(scale)
  const image =
    w > 0 && h > 0
      ? cachedImage(`${cacheKey}|${w}|${h}`, () => make(w, h))
      : null
  return (
    <View onLayout={onLayout} style={style}>
      <Backdrop image={image} w={w} h={h} scale={scale} />
      {children}
    </View>
  )
}

export function GameFrame({
  kind,
  palette,
  style,
  children,
}: {
  kind: GameFrameKind
  palette: GamePalette
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}) {
  return (
    <GameArtBox
      cacheKey={`frame|${kind}|${palette.dark ? 1 : 0}`}
      make={(w, h) => gameFrame(palette, kind, w, h)}
      style={style}
    >
      {children}
    </GameArtBox>
  )
}

export function GamePaper({
  palette,
  style,
  children,
}: {
  palette: GamePalette
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}) {
  const scale = gamePixelScale()
  const { w, h, onLayout } = useMeasured(scale)

  const image =
    w > 0 && h > 0
      ? cachedImage(`paper|${palette.dark ? 1 : 0}|${w + 1}|${h + 1}`, () =>
          gamePaper(palette, w + 1, h + 1)
        )
      : null
  return (
    <View
      onLayout={onLayout}
      style={[{ backgroundColor: cssColor(palette.paper) }, style]}
    >
      <Backdrop image={image} w={w + 1} h={h + 1} scale={scale} />
      {children}
    </View>
  )
}
