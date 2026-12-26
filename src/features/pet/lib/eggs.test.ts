import { describe, expect, it } from 'vitest'
import { createPatCounter } from '@/features/pet/lib/eggs'

describe('hidden moments', () => {
  it('does a trick on the 15th pat within 5 seconds', () => {
    const counter = createPatCounter()
    for (let i = 0; i < 14; i++) expect(counter.pat(i * 300)).toBe(false)
    expect(counter.pat(14 * 300)).toBe(true)

    expect(counter.pat(14 * 300 + 10)).toBe(false)
  })

  it('needs the pats close together', () => {
    const counter = createPatCounter()

    for (let i = 0; i < 15; i++) expect(counter.pat(i * 500)).toBe(false)
    counter.reset()
    for (let i = 0; i < 14; i++) counter.pat(i)
    counter.reset()
    expect(counter.pat(20)).toBe(false)
  })
})
