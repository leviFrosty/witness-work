import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: enUS } = await import('@/locales/en-US.json')
  const i18n = new I18n({ 'en-us': enUS })
  i18n.locale = 'en-us'
  return { default: i18n }
})

vi.mock('@/lib/numbers', () => ({
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat('en-US', options).format(value),
}))

const { formatPlatformStorageDescription } = await import(
  '@/features/settings/lib/platformStorageDescription'
)

describe('formatPlatformStorageDescription', () => {
  it('returns undefined while loading with no usage and no error', () => {
    expect(formatPlatformStorageDescription(null, 0, false)).toBeUndefined()
  })

  it('returns an error message when loading failed with no cached usage', () => {
    expect(formatPlatformStorageDescription(null, 0, true)).toBe(
      "Couldn't load storage usage."
    )
  })

  it('shows sync data only when no photos are stored', () => {
    expect(
      formatPlatformStorageDescription(
        {
          dataBytes: 180_000,
          photoBytes: 0,
          photoCount: 0,
          photoLimit: null,
          account: null,
        },
        0,
        false
      )
    ).toBe('180 KB sync data')
  })

  it('shows both sync data and photo sizes for iCloud without faking a quota', () => {
    expect(
      formatPlatformStorageDescription(
        {
          dataBytes: 180_000,
          photoBytes: 12_400_000,
          photoCount: 8,
          photoLimit: null,
          account: null,
        },
        12_400_000,
        false
      )
    ).toBe('180 KB sync data · 12.4 MB photos')
  })

  it('appends Google Account storage when the provider exposes account quota', () => {
    expect(
      formatPlatformStorageDescription(
        {
          dataBytes: 180_000,
          photoBytes: 12_400_000,
          photoCount: 8,
          photoLimit: null,
          account: { used: 4_200_000_000, limit: 15_000_000_000 },
        },
        12_400_000,
        false
      )
    ).toBe(
      '180 KB sync data · 12.4 MB photos\n4.2 GB of 15 GB used in Google Account'
    )
  })

  it('handles Google accounts without a quota limit (unlimited)', () => {
    expect(
      formatPlatformStorageDescription(
        {
          dataBytes: 50_000,
          photoBytes: 0,
          photoCount: 0,
          photoLimit: null,
          account: { used: 2_500_000_000, limit: null },
        },
        0,
        false
      )
    ).toBe('50 KB sync data\n2.5 GB used in Google Account')
  })
})
