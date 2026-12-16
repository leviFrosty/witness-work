import { syncNow } from '@/lib/syncClock'
import type { Contact } from '@/types/contact'
import { stripContactForTombstone } from '@/lib/dataProtection'

export const DELETED_CONTACT_RETENTION_MS = 90 * 24 * 60 * 60_000

export function expireDeletedContactDetails(
  contacts: Contact[],
  now = syncNow()
): Contact[] {
  let copy: Contact[] | null = null
  for (let i = 0; i < contacts.length; i++) {
    const contact = contacts[i]
    const deletedAt = contact.updatedAt ?? 0
    if (contact.redacted) continue
    let next: Contact = contact
    if (deletedAt <= 1) {
      if (!contact.detailsRetainUntil) {
        next = {
          ...contact,
          detailsRetainUntil: now + DELETED_CONTACT_RETENTION_MS,
        }
      } else if (now >= contact.detailsRetainUntil) {
        next = stripContactForTombstone(contact, deletedAt)
      }
    } else if (now - deletedAt >= DELETED_CONTACT_RETENTION_MS) {
      next = stripContactForTombstone(contact, deletedAt)
    }
    if (next !== contact) {
      if (!copy) copy = contacts.slice()
      copy[i] = next
    }
  }
  return copy ?? contacts
}
