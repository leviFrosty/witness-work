import { describe, expect, test } from 'vitest'
import deDE from './de-DE'

describe('de-DE landing copy', () => {
  test('buddies.body reflects the 50-buddy limit', () => {
    expect(deDE.buddies.body).toContain('50')
    expect(deDE.buddies.body).not.toContain('fünf')
  })
})
