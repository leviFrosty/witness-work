import { describe, expect, test } from 'vitest'
import {
  EU_27_COUNTRIES,
  NO_WEB_SALE_COUNTRIES,
  NO_WEB_SALE_REGIONS,
} from '../../src/lib/noWebSaleCountries.ts'
import { noWebSaleNames } from '../../src/lib/noWebSaleNames.ts'

describe('noWebSaleNames', () => {
  const names = noWebSaleNames()

  test('shows the EU-27 as one name, first', () => {
    expect(names[0]).toBe('the European Union')
    for (const name of ['Germany', 'France', 'Sweden']) {
      expect(names).not.toContain(name)
    }
  })

  test('names every other country, and each country’s provinces, once, alphabetically', () => {
    const rest = names.slice(1)
    expect(rest).toHaveLength(
      NO_WEB_SALE_COUNTRIES.length -
        EU_27_COUNTRIES.length +
        Object.keys(NO_WEB_SALE_REGIONS).length
    )
    expect(new Set(rest).size).toBe(rest.length)
    const key = (name: string) => name.replace(/^the /, '')
    const keys = rest.map(key)
    expect(keys).toEqual(keys.toSorted(new Intl.Collator('en').compare))
  })

  test('uses readable names', () => {
    expect(names).toContain('the United Kingdom')
    expect(names).toContain('the United Arab Emirates')
    expect(names).toContain('Isle of Man')
    expect(names).toContain('the Åland Islands')
    expect(names).toContain('Saint Martin (French part)')
    expect(names).toContain('Manitoba and Saskatchewan (Canada)')
    expect(names).not.toContain('Canada')
    expect(names.join(' ')).not.toMatch(/\b[A-Z]{2}\b/)
  })
})
