import { MIN_IMAGE_SCALE, normalizeImageScale } from '@/lib/richText/imageScale'
import type {
  RichTextBlock,
  RichTextDoc,
  RichTextImage,
  RichTextImageAttrs,
} from '@/types/richText'

export const MAX_IMAGES_PER_ROW = 4
export const IMAGE_ROW_GAP = 8
export const DEFAULT_IMAGE_MAX_HEIGHT = 360

export type ImageDimensions = Pick<
  RichTextImageAttrs,
  'width' | 'height' | 'scale'
>

export type ImageRowLayout = {
  widthPercent: number | null
  maxWidthPx: number | null
  weights: number[]
}

export function imageAspectRatio(
  image: Pick<RichTextImageAttrs, 'width' | 'height'>
): number {
  const width = Number(image.width)
  const height = Number(image.height)
  if (!Number.isFinite(width) || !Number.isFinite(height) || height <= 0) {
    return 1
  }
  const ratio = width / height
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
}

export function computeImageRowLayout(
  images: ImageDimensions[]
): ImageRowLayout {
  if (!images.length) {
    return { widthPercent: null, maxWidthPx: null, weights: [] }
  }
  const scales = images.map((image) => normalizeImageScale(image.scale))
  const ratios = images.map(imageAspectRatio)
  const hasScale = scales.some((scale) => scale !== undefined)

  if (!hasScale) {
    const ratioSum = ratios.reduce((sum, ratio) => sum + ratio, 0)
    const maxWidthPx = Math.round(
      ratioSum * DEFAULT_IMAGE_MAX_HEIGHT + (images.length - 1) * IMAGE_ROW_GAP
    )
    return { widthPercent: null, maxWidthPx, weights: ratios }
  }

  let scaledSum = 0
  let unscaledRatioSum = 0
  let unscaledCount = 0
  for (let i = 0; i < images.length; i++) {
    const scale = scales[i]
    if (scale !== undefined) {
      scaledSum += scale
    } else {
      unscaledCount++
      unscaledRatioSum += ratios[i]
    }
  }

  const remaining = unscaledCount
    ? Math.max(unscaledCount * MIN_IMAGE_SCALE, 1 - scaledSum)
    : 0

  const weights = images.map((_, index) => {
    const scale = scales[index]
    if (scale !== undefined) return scale
    return unscaledRatioSum > 0
      ? remaining * (ratios[index] / unscaledRatioSum)
      : remaining / unscaledCount
  })

  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const widthPercent = total < 1 ? Math.round(total * 10000) / 100 : null
  return { widthPercent, maxWidthPx: null, weights }
}

export type BlockGroup =
  | { type: 'block'; block: RichTextBlock; index: number }
  | { type: 'imageRow'; images: RichTextImage[]; index: number }

export function groupImageRows(blocks: RichTextBlock[]): BlockGroup[] {
  const groups: BlockGroup[] = []
  let i = 0
  while (i < blocks.length) {
    const block = blocks[i]
    if (block.type !== 'image') {
      groups.push({ type: 'block', block, index: i })
      i++
      continue
    }
    const row: RichTextImage[] = [block]
    let j = i + 1
    while (j < blocks.length && row.length < MAX_IMAGES_PER_ROW) {
      const next = blocks[j]
      if (next.type !== 'image' || !next.attrs.sameRow) break
      row.push(next)
      j++
    }
    if (row.length > 1) {
      groups.push({ type: 'imageRow', images: row, index: i })
    } else {
      groups.push({ type: 'block', block, index: i })
    }
    i = j
  }
  return groups
}

function stripSameRow(image: RichTextImage): Record<string, unknown> {
  const { sameRow: _sameRow, ...attrs } = image.attrs
  return { type: 'image', attrs }
}

function blocksToEditor(blocks: RichTextBlock[]): Record<string, unknown>[] {
  return groupImageRows(blocks).map((group) => {
    if (group.type === 'imageRow') {
      return {
        type: 'imageRow',
        content: group.images.map(stripSameRow),
      }
    }
    const { block } = group
    switch (block.type) {
      case 'image':
        return stripSameRow(block)
      case 'bulletList':
      case 'orderedList':
        return {
          ...block,
          content: block.content.map((item) => ({
            ...item,
            content: blocksToEditor(item.content),
          })),
        }
      case 'taskList':
        return {
          ...block,
          content: block.content.map((item) => ({
            ...item,
            content: blocksToEditor(item.content),
          })),
        }
      default:
        return block
    }
  })
}

export function toEditorDoc(doc: RichTextDoc): Record<string, unknown> {
  return {
    type: 'doc',
    content: blocksToEditor(doc.content),
  }
}
