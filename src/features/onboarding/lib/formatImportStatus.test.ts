import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
}))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US', regionCode: 'US' }],
  getCalendars: () => [{ timeZone: 'UTC' }],
}))
vi.mock('@/lib/dates', () => ({
  applyFormatRegion: vi.fn(),
  formatRelative: () => 'a few seconds ago',
}))

import { formatImportStatus } from '@/features/onboarding/lib/formatImportStatus'

describe('formatImportStatus', () => {
  it('formats singular and plural imported item counts', () => {
    expect(
      formatImportStatus({
        kind: 'imported',
        itemCount: 1,
        completedAt: 1000,
        imports: 1,
      })
    ).toBe('Imported 1 item · a few seconds ago')
    expect(
      formatImportStatus({
        kind: 'imported',
        itemCount: 5,
        completedAt: 1000,
        imports: 2,
      })
    ).toBe('Imported 5 items · a few seconds ago')
  })

  it('formats imported without count when itemCount is null', () => {
    expect(
      formatImportStatus({
        kind: 'imported',
        itemCount: null,
        completedAt: 1000,
        imports: 1,
      })
    ).toBe('Imported · a few seconds ago')
  })

  it('formats restored with and without count', () => {
    expect(
      formatImportStatus({
        kind: 'restored',
        itemCount: 24,
        completedAt: 1000,
        imports: 1,
      })
    ).toBe('Restored 24 items · a few seconds ago')
    expect(
      formatImportStatus({
        kind: 'restored',
        itemCount: null,
        completedAt: 1000,
        imports: 1,
      })
    ).toBe('Restored · a few seconds ago')
  })

  it('formats synced and signed_in outcomes', () => {
    expect(
      formatImportStatus({
        kind: 'synced',
        itemCount: null,
        completedAt: 1000,
        imports: 1,
      })
    ).toBe('Synced · a few seconds ago')
    expect(
      formatImportStatus({
        kind: 'signed_in',
        itemCount: null,
        completedAt: 1000,
        imports: 1,
      })
    ).toBe('Signed in · a few seconds ago')
  })
})
