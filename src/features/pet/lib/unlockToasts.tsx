import PetUnlockArt from '@/features/pet/components/PetUnlockArt'
import { petUnlockKey, unlockText } from '@/features/pet/lib/unlockNews'
import {
  revealPetUnlock,
  settlePetUnlocks,
} from '@/features/pet/stores/petUnlockNews'
import { toast, toastSettlesUnlock } from '@/stores/toasts'
import type { RoomItemId } from '@/types/pet'

export function showPetUnlockToasts(
  items: readonly RoomItemId[],
  petName: string,
  expiresAt?: number
) {
  for (const item of items) {
    const text = unlockText(item, petName)
    toast.unlock({
      key: petUnlockKey(item),
      ...text,
      art: (size) => <PetUnlockArt item={item} size={size} />,
      expiresAt,
      onOpen: () => revealPetUnlock(item),
      onClose: (reason) => {
        if (toastSettlesUnlock(reason)) settlePetUnlocks([item])
      },
    })
  }
}
