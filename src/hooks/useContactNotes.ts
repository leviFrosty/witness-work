import { useMemo } from 'react'
import { useSharedContacts } from '@/contexts/sharedContacts'
import {
  buildContactNoteItems,
  formatNoteAccessWho as formatRawAccessWho,
} from '@/lib/contactNotes'
import i18n from '@/lib/locales'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import type { Contact } from '@/types/contact'
import type { Visit } from '@/types/visit'

const EMPTY_PRIVATE_NOTES: never[] = []

export function formatNoteAccessWho(names: string[]): string {
  return formatRawAccessWho(names, (first, count) =>
    i18n.t('sharedContacts.noteAccessSharedPlus', { first, count })
  )
}

export function useContactNotes({
  contact,
  visits,
  visitId,
}: {
  contact: Contact
  visits: Visit[]
  visitId?: string
}) {
  const { myInboxId, myName } = useSharedContacts()
  const followUpChildSpaces = useSharedContactsStore(
    (s) => s.followUpChildSpaces
  )
  const privateNotes = useSharedContactsStore(
    (s) => s.privateNotes[contact.id] ?? EMPTY_PRIVATE_NOTES
  )

  return useMemo(
    () =>
      buildContactNoteItems({
        contact,
        visits,
        privateNotes,
        followUpChildSpaces,
        myInboxId,
        myName,
        fallbackYouLabel: i18n.t('sharedContacts.visitedByYou'),
        visitId,
      }),
    [
      contact,
      followUpChildSpaces,
      myInboxId,
      myName,
      privateNotes,
      visitId,
      visits,
    ]
  )
}
