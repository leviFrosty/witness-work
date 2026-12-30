import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Contact } from '@/types/contact'
import PhoneContactImport from './PhoneContactImport'
import PhoneContactReview from './PhoneContactReview'
import Sheet from '@/components/ui/Sheet'

const mocks = vi.hoisted(() => ({
  allowed: true,
  contacts: [] as Contact[],
  pick: vi.fn(),
  capture: vi.fn(),
  record: vi.fn(),
  error: vi.fn(),
}))
vi.mock('react-native', () => ({ Keyboard: { dismiss: vi.fn() } }))
vi.mock('expo-crypto', () => ({ randomUUID: () => 'local-id' }))
vi.mock('@/contexts/theme', () => ({ default: () => ({ colors: {} }) }))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/lib/analytics', () => ({ analytics: { capture: mocks.capture } }))
vi.mock('@/stores/toasts', () => ({
  toast: { error: mocks.error, success: vi.fn() },
}))
vi.mock('@/stores/importSession', () => ({ recordImport: mocks.record }))
vi.mock('@/stores/contactsStore', () => ({
  default: {
    getState: () => ({
      contacts: mocks.contacts,
      addContact: (contact: Contact) => mocks.contacts.push(contact),
    }),
  },
}))
vi.mock('../../../../modules/phone-contacts', () => ({
  PhoneContacts: { pick: mocks.pick },
}))
vi.mock('@/features/contacts/hooks/usePhoneContactsAvailable', () => ({
  usePhoneContactsAvailable: () => mocks.allowed,
  canImportPhoneContacts: () => mocks.allowed,
}))
vi.mock('./PhoneContactReview', () => ({ default: () => null }))
vi.mock('@/components/ui/Sheet', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}))
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const chosen = {
  name: 'Fictional Person',
  emails: ['fiction@example.com'],
  phones: [],
  addresses: [],
}
const fields = {
  name: 'Reviewed Person',
  email: 'reviewed@example.com',
  phone: '',
  address: {},
  phoneRegionCode: 'US',
}
let tree: ReactTestRenderer
let pick: () => void
const review = () => tree.root.findByType(PhoneContactReview).props
beforeEach(() => {
  mocks.allowed = true
  mocks.contacts = []
  vi.clearAllMocks()
  act(() => {
    tree = create(
      <PhoneContactImport source='onboarding'>
        {(trigger) => {
          pick = trigger
          return null
        }}
      </PhoneContactImport>
    )
  })
})
afterEach(() => act(() => tree.unmount()))

describe('phone contact picker', () => {
  it('waits for an explicit tap and keeps cancellation and errors private', async () => {
    expect(mocks.pick).not.toHaveBeenCalled()
    mocks.pick
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error(chosen.name))
    await act(async () => {
      pick()
      pick()
    })
    expect(mocks.pick).toHaveBeenCalledTimes(1)
    await act(async () => pick())
    expect(mocks.error).toHaveBeenCalledOnce()
    expect(mocks.contacts).toHaveLength(0)
    expect(tree.root.findAllByType(PhoneContactReview)).toHaveLength(0)
    expect(JSON.stringify(mocks.capture.mock.calls)).not.toContain(chosen.name)
  })

  it('saves only reviewed fields once, skips the next person and records progress without PII', async () => {
    mocks.pick.mockResolvedValueOnce([chosen, chosen])
    await act(async () => pick())
    expect(mocks.contacts).toHaveLength(0)
    const first = review()
    act(() => {
      first.save(fields, false, false, 'US')
      first.save(fields, false, false, 'US')
    })
    expect(review().index).toBe(1)
    act(() => review().skip())
    expect(mocks.contacts).toEqual([
      { ...fields, id: 'local-id', createdAt: expect.any(Date) },
    ])
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith({
      method: 'phone_contacts',
      source: 'onboarding',
      kind: 'imported',
      itemCount: 1,
    })
    expect(mocks.capture).toHaveBeenCalledWith('import_completed', {
      source: 'onboarding',
      import_type: 'phone_contacts',
      selected_count: 2,
      item_count: 1,
    })
    expect(JSON.stringify(mocks.capture.mock.calls)).not.toMatch(
      /Person|@example/
    )
  })

  it('rechecks protection and duplicates after review opens and after a retry', async () => {
    mocks.pick.mockResolvedValue([chosen])
    await act(async () => pick())
    mocks.allowed = false
    act(() => review().save(fields, false, false, 'US'))
    expect(mocks.contacts).toHaveLength(0)
    mocks.allowed = true
    act(() => review().save(fields, true, false, 'US'))
    await act(async () => tree.root.findByType(Sheet).props.onClosed())
    expect(mocks.pick).toHaveBeenCalledTimes(2)
    act(() => review().save(fields, false, true, 'US'))
    expect(mocks.contacts).toHaveLength(1)
    act(() => review().close())
    expect(mocks.record).toHaveBeenCalledOnce()
  })
})
