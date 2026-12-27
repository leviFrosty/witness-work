import { describe, expect, test } from 'vitest'
import bemZM from './bem-ZM'

describe('bem-ZM landing copy', () => {
  test('buddies.body reflects the 50-buddy limit', () => {
    expect(bemZM.buddies.body).toContain('50')
    expect(bemZM.buddies.body).not.toContain('bashano')
  })
})
