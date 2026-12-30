import { requireOptionalNativeModule } from 'expo-modules-core'

export type ContactField = 'phone' | 'email' | 'address'

export type PhoneContact = {
  selectionId?: string
  pickableFields?: ContactField[]
  name: string
  phones: string[]
  emails: string[]
  addresses: {
    line1: string
    city: string
    state: string
    zip: string
    country: string
  }[]
}

type PhoneContactsModule = {
  isSupported(): boolean
  pickField?(field: ContactField): Promise<PhoneContact[]>
  pick(): Promise<PhoneContact[]>
}

export const PhoneContacts =
  requireOptionalNativeModule<PhoneContactsModule>('PhoneContacts')
