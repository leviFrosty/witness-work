import { describe, expect, it } from 'vitest'
import { addressToString } from '@/lib/addressToString'

describe('addressToString', () => {
  it('returns an empty string for undefined or all-empty addresses', () => {
    expect(addressToString()).toBe('')
    expect(addressToString({})).toBe('')
    expect(
      addressToString({
        line1: '',
        line2: '',
        city: '',
        state: '',
        zip: '',
        country: '',
      })
    ).toBe('')
  })

  it('joins non-empty fields with a single space', () => {
    expect(
      addressToString({
        line1: '12 Oak St',
        line2: 'Apt 4',
        city: 'Springfield',
        state: 'IL',
        zip: '62701',
        country: 'USA',
      })
    ).toBe('12 Oak St Apt 4 Springfield IL 62701 USA')
  })

  it('does not prepend a leading space when line1 is empty', () => {
    expect(
      addressToString({
        line1: '',
        line2: '',
        city: 'Springfield',
        state: 'IL',
        zip: '',
        country: '',
      })
    ).toBe('Springfield IL')

    expect(
      addressToString({
        line1: '',
        line2: 'Suite 200',
        city: '',
        state: '',
        zip: '90210',
        country: '',
      })
    ).toBe('Suite 200 90210')
  })

  it('strips line breaks and ignores newline-only leading fields', () => {
    expect(
      addressToString({
        line1: '\r\n',
        line2: '12 Oak\nSt',
        city: 'Spring\rfield',
      })
    ).toBe('12 OakSt Springfield')
  })
})
