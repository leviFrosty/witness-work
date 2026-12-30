import { supportsPhoneContacts } from '@/features/contacts/hooks/usePhoneContactsAvailable'
import { labIds } from '@/lib/labs'
import { PixelLight } from '../../../../modules/pixel-light'

export const availableLabs = () =>
  labIds().filter((id) => {
    if (id === 'phoneContacts') return supportsPhoneContacts()
    return id !== 'pixelLight' || PixelLight !== null
  })
