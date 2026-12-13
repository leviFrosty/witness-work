import type { Contact } from '@/types/contact'
import {
  suggestedRowDetail,
  type SuggestedContacts,
  type SuggestedRowDetail,
  type SuggestedSectionKey,
} from '@/lib/suggestedContacts'

export type ContactsListSectionKey =
  | SuggestedSectionKey
  | 'sharedFollowUps'
  | 'other'

export type ContactsListItem =
  | { kind: 'header'; key: string; section: ContactsListSectionKey }
  | {
      kind: 'contact'
      key: string
      contact: Contact
      section: ContactsListSectionKey | null
      detail?: SuggestedRowDetail
    }

export type ContactsList = {
  items: ContactsListItem[]
  contacts: Contact[]
  sectioned: boolean
}

const flat = (contacts: Contact[]): ContactsList => ({
  items: contacts.map((contact) => ({
    kind: 'contact',
    key: contact.id,
    contact,
    section: null,
  })),
  contacts,
  sectioned: false,
})

const header = (section: ContactsListSectionKey): ContactsListItem => ({
  kind: 'header',
  key: `header:${section}`,
  section,
})

const isPinnedSharedFollowUp = (contact: Contact): boolean =>
  contact.shared?.scope === 'followUp' &&
  contact.shared.role !== 'owner' &&
  !contact.shared.guestDismissedAt

export const buildContactsList = ({
  contacts,
  suggested,
  currentTime = new Date(),
  pinSharedFollowUps = true,
}: {
  contacts: Contact[]
  suggested: SuggestedContacts | null
  currentTime?: Date
  pinSharedFollowUps?: boolean
}): ContactsList => {
  const pinned = pinSharedFollowUps
    ? contacts.filter(isPinnedSharedFollowUp)
    : []

  if (pinned.length === 0 && (!suggested || suggested.sections.length === 0)) {
    return flat(contacts)
  }

  const listed = new Set(contacts.map((contact) => contact.id))
  const items: ContactsListItem[] = []
  const ordered: Contact[] = []
  const placed = new Set<string>()

  if (pinned.length > 0) {
    items.push(header('sharedFollowUps'))
    for (const contact of pinned) {
      placed.add(contact.id)
      ordered.push(contact)
      items.push({
        kind: 'contact',
        key: contact.id,
        contact,
        section: 'sharedFollowUps',
      })
    }
  }

  if (suggested) {
    for (const { key: section, contacts: members } of suggested.sections) {
      const shown = members.filter(
        (contact) => listed.has(contact.id) && !placed.has(contact.id)
      )
      if (shown.length === 0) continue
      items.push(header(section))
      for (const contact of shown) {
        placed.add(contact.id)
        ordered.push(contact)
        items.push({
          kind: 'contact',
          key: contact.id,
          contact,
          section,
          detail: suggestedRowDetail(section, contact, suggested, currentTime),
        })
      }
    }
  }

  if (ordered.length === 0) return flat(contacts)

  const others = contacts.filter((contact) => !placed.has(contact.id))
  if (others.length > 0) {
    items.push(header('other'))
    for (const contact of others) {
      ordered.push(contact)
      items.push({
        kind: 'contact',
        key: contact.id,
        contact,
        section: 'other',
      })
    }
  }
  return { items, contacts: ordered, sectioned: true }
}

export const contactItemIndex = (
  items: readonly ContactsListItem[],
  contactId: string
): number =>
  items.findIndex(
    (item) => item.kind === 'contact' && item.contact.id === contactId
  )
