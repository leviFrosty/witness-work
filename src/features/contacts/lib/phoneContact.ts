import { parsePhoneNumber } from '@/lib/parsePhoneNumber'
import type { Address, Contact } from '@/types/contact'
import type {
  ContactField,
  PhoneContact,
} from '../../../../modules/phone-contacts'

export type ContactDraft = {
  name: string
  phone: string
  email: string
  address: Address
}

const distinct = (values: string[]) => [
  ...new Set(values.map((v) => v.trim()).filter(Boolean)),
]

export function reviewOptions(selection: PhoneContact) {
  const addresses = selection.addresses
    .map((address) => {
      const [line1, ...rest] = address.line1
        .split(/[\r\n]+/)
        .map((part) => part.trim())
        .filter(Boolean)
      return {
        line1: line1 || '',
        line2: rest.join(', '),
        city: address.city.trim(),
        state: address.state.trim(),
        zip: address.zip.trim(),
        country: address.country.trim(),
      }
    })
    .filter((address) => Object.values(address).some(Boolean))
  return {
    name: selection.name.trim(),
    phones: distinct(selection.phones),
    emails: distinct(selection.emails),
    addresses: [
      ...new Map(addresses.map((a) => [JSON.stringify(a), a])).values(),
    ],
  }
}

export function initialDraft(
  options: ReturnType<typeof reviewOptions>
): ContactDraft {
  return {
    name: options.name,
    phone: options.phones[0] ?? '',
    email: options.emails[0] ?? '',
    address: options.addresses[0] ?? {},
  }
}

export function selectedDetail(
  selection: PhoneContact,
  field: ContactField,
  row: PhoneContact
): Partial<ContactDraft> | null {
  if (!selection.selectionId || selection.selectionId !== row.selectionId)
    return null
  const { phones, emails, addresses } = reviewOptions(row)
  if (field === 'phone' && phones[0]) return { phone: phones[0] }
  if (field === 'email' && emails[0]) return { email: emails[0] }
  if (field === 'address' && addresses[0]) return { address: addresses[0] }
  return null
}

const normalized = (value?: string) =>
  value?.trim().replace(/\s+/g, ' ').toLowerCase() ?? ''

const phoneKey = (value: string | undefined, regionCode: string) => {
  if (!value) return ''
  const parsed = parsePhoneNumber(value, { regionCode })
  return parsed.valid ? parsed.number.e164 : value.replace(/\D/g, '')
}

const addressKey = (a?: Address) =>
  [a?.line1, a?.line2, a?.city, a?.state, a?.zip, a?.country]
    .map(normalized)
    .join('|')

export function contactMatches(contacts: Contact[], region: string) {
  const names = new Set<string>()
  const phones = new Set<string>()
  const emails = new Set<string>()
  const exact = new Set<string>()
  for (const c of contacts) {
    const name = normalized(c.name)
    const phone = phoneKey(c.phone, c.phoneRegionCode || region)
    const email = normalized(c.email)
    if (name) names.add(name)
    if (phone) phones.add(phone)
    if (email) emails.add(email)
    exact.add(JSON.stringify([name, phone, email, addressKey(c.address)]))
  }
  return (draft: ContactDraft) => {
    const name = normalized(draft.name)
    const phone = phoneKey(draft.phone, region)
    const email = normalized(draft.email)
    if (
      name &&
      exact.has(JSON.stringify([name, phone, email, addressKey(draft.address)]))
    )
      return 'exact'
    if (names.has(name) || phones.has(phone) || emails.has(email))
      return 'possible'
    return null
  }
}

export function reviewedFields(draft: ContactDraft, region: string) {
  const phone = draft.phone.trim()
  const parsed = phone ? parsePhoneNumber(phone, { regionCode: region }) : null
  const address = Object.fromEntries(
    Object.entries(draft.address).map(([key, value]) => [key, value.trim()])
  )
  return {
    name: draft.name.trim(),
    phone,
    phoneRegionCode: parsed?.regionCode || region,
    email: draft.email.trim(),
    address,
  }
}
