import { ImageFormat, makeImageFromView } from '@shopify/react-native-skia'
import { analytics } from '@/lib/analytics'
import {
  canExportFiles,
  deliverExport,
  prepareExport,
} from '@/lib/files/exportFile'
import i18n from '@/lib/locales'
import { toast } from '@/stores/toasts'
import { logger } from '@/lib/logger'
import { localDayKey } from '@/features/pet/lib/dayKeys'
import { petShareFileName } from '@/features/pet/lib/share'
import type { PetShareRequest } from '@/features/pet/hooks/useSharePet.types'

export default function useSharePet() {
  return async ({ card, name, showSign }: PetShareRequest) => {
    try {
      const image = await makeImageFromView(card)
      const png = image?.encodeToBase64(ImageFormat.PNG, 100)
      image?.dispose()
      if (!png || !(await canExportFiles()))
        throw new Error('Pet card or share sheet unavailable')
      await deliverExport(
        await prepareExport({
          fileName: petShareFileName(name, localDayKey()),
          mimeType: 'image/png',
          uti: 'public.png',
          dialogTitle: i18n.t('pet.share.dialogTitle', { name }),
          base64: png,
          purpose: 'send',
        })
      )
      analytics.capture('pet_shared', { sign: showSign })
    } catch (error) {
      logger.error('Sharing the pet failed', error)
      toast.error(i18n.t('pet.share.failed'))
    }
  }
}
