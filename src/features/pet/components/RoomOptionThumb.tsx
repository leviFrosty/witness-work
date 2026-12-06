import { PixelRatio, View } from 'react-native'
import {
  createLru,
  crop,
  type PixelBuffer,
  type Viewport,
} from '@/lib/pixelArt'
import {
  composeScene,
  silhouetteOf,
  type SceneInput,
  type SilhouetteStyle,
} from '@/features/pet/art'
import { crispScale } from '@/features/pet/render/crispScale'
import { PixelCanvas } from '@/features/pet/render/PixelCanvas'
import {
  createPixelImage,
  type PixelImage,
} from '@/features/pet/render/pixelImage'

const thumbs = createLru<PixelImage | null>(320)

const references = createLru<PixelBuffer>(24)

const still = (input: SceneInput, view: Viewport): PixelBuffer =>
  crop(composeScene(input, 0), view)

const referenceStill = (input: SceneInput, view: Viewport): PixelBuffer =>
  references.getOrCreate(JSON.stringify([input, view]), () =>
    still(input, view)
  )

export type ThumbSilhouette = {
  references: readonly SceneInput[]
  style: SilhouetteStyle
}

function thumbImage(
  input: SceneInput,
  view: Viewport,
  silhouette?: ThumbSilhouette
): PixelImage | null {
  return thumbs.getOrCreate(JSON.stringify([input, view, silhouette]), () => {
    const shown = still(input, view)
    if (!silhouette) return createPixelImage(shown)
    return createPixelImage(
      silhouetteOf(
        shown,
        silhouette.references.map((ref) => referenceStill(ref, view)),
        silhouette.style
      )
    )
  })
}

export default function RoomOptionThumb({
  input,
  view,
  width,
  silhouette,
}: {
  input: SceneInput
  view: Viewport

  width: number

  silhouette?: ThumbSilhouette
}) {
  const ratio = PixelRatio.get()
  let scale = crispScale(width, view[2], ratio)

  if (scale * view[2] < width) scale += 1 / ratio
  const w = scale * view[2]
  const h = scale * view[3]
  const image = width > 0 ? thumbImage(input, view, silhouette) : null

  return (
    <View
      style={{
        width,
        height: h,
        alignItems: 'center',
        overflow: 'hidden',
      }}
    >
      {image && <PixelCanvas image={image} width={w} height={h} />}
    </View>
  )
}
