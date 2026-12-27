import { describe, expect, test } from 'vitest'
import ar from './ar'

describe('ar landing copy', () => {
  test('buddies.body reflects the 50-buddy limit', () => {
    expect(ar.buddies.body).toContain('٥٠')
    expect(ar.buddies.body).not.toContain('خمسة')
  })
})
