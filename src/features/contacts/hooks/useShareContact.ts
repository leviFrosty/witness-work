import { shareContactPayload } from '@/lib/contactShare/shareContact'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import type { Contact } from '@/types/contact'

export default function useShareContact(contact: Contact | undefined) {
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)

  if (!contact || dataProtectionMode) return undefined

  return async () => {
    const visits = useConversations
      .getState()
      .conversations.filter((visit) => visit.contact.id === contact.id)
    const { customFieldDefs } = useContacts.getState()
    await shareContactPayload(contact, visits, customFieldDefs)
  }
}
