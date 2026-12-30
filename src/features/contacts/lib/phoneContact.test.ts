import { describe, expect, it } from 'vitest'
import {
  contactMatches,
  initialDraft,
  reviewedFields,
  reviewOptions,
  selectedDetail,
} from './phoneContact'

const address = {
  line1: ' 123 Example St\r\nUnit B ',
  city: 'Sample',
  state: 'CA',
  zip: '90210',
  country: 'US',
}
const selection = {
  name: ' Avery Example ',
  phones: [' ', ' (415) 555-0132 ', '(415) 555-0132', '4155550133'],
  emails: ['one@example.com', '', 'two@example.com'],
  addresses: [address, address, { ...address, city: 'Other' }],
}
const options = reviewOptions(selection)
const draft = initialDraft(options)
const saved = {
  id: 'local',
  createdAt: new Date(),
  ...reviewedFields(draft, 'US'),
}

const duplicateKind = contactMatches([saved], 'US')

describe('phone contact review', () => {
  it('offers each nonempty value and preserves the second street line', () => {
    expect(options.phones).toEqual(['(415) 555-0132', '4155550133'])
    expect(options.emails).toEqual(['one@example.com', 'two@example.com'])
    expect(options.addresses).toHaveLength(2)
    expect(draft.address).toMatchObject({
      line1: '123 Example St',
      line2: 'Unit B',
    })
  })

  it('saves only reviewed values, including a corrected international number', () => {
    const result = reviewedFields(
      {
        ...draft,
        name: ' Jordan ',
        phone: '+44 20 7946 0123',
        email: options.emails[1],
        address: options.addresses[1],
      },
      'US'
    )
    expect(result).toEqual({
      name: 'Jordan',
      phone: '+44 20 7946 0123',
      phoneRegionCode: 'GB',
      email: 'two@example.com',
      address: options.addresses[1],
    })
  })

  it('accepts only the requested detail from the same Android contact', () => {
    const row = { ...selection, selectionId: '1' }
    expect(selectedDetail(row, 'phone', row)).toEqual({ phone: draft.phone })
    expect(selectedDetail(row, 'email', row)).toEqual({ email: draft.email })
    expect(selectedDetail(row, 'address', row)).toEqual({
      address: draft.address,
    })
    expect(
      selectedDetail(row, 'phone', { ...row, selectionId: '2' })
    ).toBeNull()
    expect(selectedDetail(row, 'email', { ...row, emails: [] })).toBeNull()
    expect(selectedDetail(selection, 'phone', selection)).toBeNull()
  })

  it('leaves incomplete contacts editable without guessing a name', () => {
    expect(
      initialDraft(
        reviewOptions({ name: ' ', phones: [], emails: [], addresses: [] })
      )
    ).toEqual({ name: '', phone: '', email: '', address: {} })
  })

  it('blocks retries across whitespace, case and phone formatting changes', () => {
    expect(
      duplicateKind({
        ...draft,
        name: ' avery  example ',
        phone: '+14155550132',
        email: 'ONE@example.com',
      })
    ).toBe('exact')
    expect(
      duplicateKind({ ...draft, name: 'Different', email: '', address: {} })
    ).toBe('possible')
    expect(duplicateKind({ ...draft, phone: '', email: '' })).toBe('possible')
    expect(
      duplicateKind({ name: 'New', phone: '', email: '', address: {} })
    ).toBeNull()
  })
})
