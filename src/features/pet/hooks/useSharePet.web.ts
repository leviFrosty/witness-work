import useTheme from '@/contexts/theme'
import { analytics } from '@/lib/analytics'
import {
  canExportFiles,
  deliverExport,
  prepareExport,
} from '@/lib/files/exportFile'
import i18n, { type TranslationKey } from '@/lib/locales'
import { logger } from '@/lib/logger'
import { scaleNearest, type PixelBuffer } from '@/lib/pixelArt'
import { toast } from '@/stores/toasts'
import { heartsRow } from '@/features/pet/art'
import { localDayKey } from '@/features/pet/lib/dayKeys'
import { petShareFileName, petShareImage } from '@/features/pet/lib/share'
import type { PetShareRequest } from '@/features/pet/hooks/useSharePet.types'

const SCALE = 2
const CARD_PAD = 32
const ROOM_SCALE = 4
const HEARTS_SCALE = 4
const RADIUS = 48
const ROOM_RADIUS = 24

function drawPixelBuffer(
  ctx: CanvasRenderingContext2D,
  buffer: PixelBuffer,
  dx: number,
  dy: number,
  radius = 0
) {
  const offscreen = document.createElement('canvas')
  offscreen.width = buffer.width
  offscreen.height = buffer.height
  const octx = offscreen.getContext('2d')
  if (!octx) return
  octx.putImageData(
    new ImageData(
      new Uint8ClampedArray(buffer.data),
      buffer.width,
      buffer.height
    ),
    0,
    0
  )
  ctx.save()
  if (radius > 0) {
    ctx.beginPath()
    ctx.roundRect(dx, dy, buffer.width, buffer.height, radius)
    ctx.clip()
  }
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(offscreen, dx, dy)
  ctx.restore()
}

function renderCardPngBase64(
  request: PetShareRequest,
  colors: {
    background: string
    border: string
    text: string
    textAlt: string
  }
): string | null {
  if (typeof document === 'undefined') return null
  const room = petShareImage(request.input, ROOM_SCALE, request.showSign)
  const hearts = scaleNearest(
    heartsRow(request.hearts, request.gold),
    HEARTS_SCALE
  )

  const stats: { value: number; label: string }[] = []
  if (request.stats.streak) {
    stats.push({
      value: request.stats.streak.count,
      label: i18n.t(
        (request.stats.streak.kind === 'plans'
          ? 'pet.shareCard.streakPlans'
          : 'pet.shareCard.streakMonths') as TranslationKey,
        { count: request.stats.streak.count }
      ),
    })
  }
  stats.push({
    value: request.stats.daysTogether,
    label: i18n.t('pet.shareCard.together' as TranslationKey, {
      count: request.stats.daysTogether,
    }),
  })
  if (request.stats.hats > 0) {
    stats.push({
      value: request.stats.hats,
      label: i18n.t('pet.shareCard.hats' as TranslationKey, {
        count: request.stats.hats,
      }),
    })
  }

  const width = room.width + CARD_PAD * 2
  const headerH = 92 * SCALE
  const statsH = 74 * SCALE
  const footerH = 38 * SCALE
  const height = CARD_PAD + room.height + headerH + statsH + footerH + CARD_PAD

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.beginPath()
  ctx.roundRect(0, 0, width, height, RADIUS)
  ctx.fillStyle = colors.background
  ctx.fill()
  ctx.lineWidth = SCALE
  ctx.strokeStyle = colors.border
  ctx.stroke()

  drawPixelBuffer(ctx, room, CARD_PAD, CARD_PAD, ROOM_RADIUS)

  const fontStack = 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif'
  let y = CARD_PAD + room.height + 24 * SCALE

  ctx.fillStyle = colors.text
  ctx.font = `700 ${26 * SCALE}px ${fontStack}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.fillText(request.name, width / 2, y, width - CARD_PAD * 2)

  y += 38 * SCALE
  drawPixelBuffer(ctx, hearts, Math.round((width - hearts.width) / 2), y)

  y += hearts.height + 28 * SCALE
  const colW = (width - CARD_PAD * 2) / stats.length
  stats.forEach((stat, index) => {
    const cx = CARD_PAD + colW * (index + 0.5)
    ctx.fillStyle = colors.text
    ctx.font = `700 ${22 * SCALE}px ${fontStack}`
    ctx.fillText(String(stat.value), cx, y, colW - 12)
    ctx.fillStyle = colors.textAlt
    ctx.font = `500 ${12 * SCALE}px ${fontStack}`
    ctx.fillText(stat.label, cx, y + 28 * SCALE, colW - 12)
  })

  y = height - CARD_PAD - 20 * SCALE
  ctx.fillStyle = colors.textAlt
  ctx.font = `600 ${14 * SCALE}px ${fontStack}`
  ctx.fillText(i18n.t('witnessWork'), width / 2, y)

  const dataUrl = canvas.toDataURL('image/png')
  const prefix = 'data:image/png;base64,'
  return dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : null
}

export default function useSharePet() {
  const theme = useTheme()
  return async (request: PetShareRequest) => {
    try {
      const png = renderCardPngBase64(request, {
        background: theme.colors.backgroundLighter,
        border: theme.colors.border,
        text: theme.colors.text,
        textAlt: theme.colors.textAlt,
      })
      if (!png || !(await canExportFiles()))
        throw new Error('Pet card or share sheet unavailable')
      await deliverExport(
        await prepareExport({
          fileName: petShareFileName(request.name, localDayKey()),
          mimeType: 'image/png',
          uti: 'public.png',
          dialogTitle: i18n.t('pet.share.dialogTitle', { name: request.name }),
          base64: png,
          purpose: 'send',
        })
      )
      analytics.capture('pet_shared', { sign: request.showSign })
    } catch (error) {
      logger.error('Sharing the pet failed', error)
      toast.error(i18n.t('pet.share.failed'))
    }
  }
}
