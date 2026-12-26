import { describe, expect, it } from 'vitest'
import { helpBundle, helpEntry } from '@/__tests__/helpers/helpCenterFixture'
import { searchFAQsFuzzy } from '@/features/updates/lib/faqSearch'
import { visibleEntries } from '@/features/updates/lib/helpCenter/visibility'

const english = visibleEntries(helpBundle(), 'ios', '4.0.0')

const arabic = [
  helpEntry(
    'darkMode',
    'كيف أُفعِّل الوضعَ الداكنَ؟',
    'اختر المظهر من الإعدادات.'
  ),
]

describe('FAQ search', () => {
  it.each(['', '   \t  '])(
    'keeps FAQ order for a blank query (%j)',
    (query) => {
      expect(searchFAQsFuzzy(query, english)).toBe(english)
    }
  )

  it('matches Arabic with or without harakat and across alef forms', () => {
    expect(searchFAQsFuzzy('الوضع الداكن', arabic)[0].id).toBe('darkMode')
    expect(searchFAQsFuzzy('اُفعّل', arabic)[0].id).toBe('darkMode')
    expect(searchFAQsFuzzy('الإعدادات', arabic)[0].id).toBe('darkMode')
  })
})
