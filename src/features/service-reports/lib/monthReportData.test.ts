import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: en } = await import('@/locales/en-US.json')
  const i18n = new I18n({ en }, { locale: 'en' })
  return { default: i18n, _i18n: i18n }
})
vi.mock('@/stores/preferences', () => ({
  usePreferences: { getState: () => ({}) },
}))

import { LDC_BUILTIN_CATEGORY_ID } from '@/constants/categories'
import {
  buildMonthReportData,
  type MonthReportInputs,
} from '@/features/service-reports/lib/monthReportData'
import type { TimeEntry } from '@/types/timeEntry'

const entry = (id: string, hours: number, categoryId?: string): TimeEntry => ({
  id,
  date: new Date(2026, 7, 10, 12),
  hours,
  minutes: 0,
  ...(categoryId ? { categoryId, credit: true } : {}),
})

const build = (
  entries: TimeEntry[],
  overrides: Partial<MonthReportInputs> = {}
) =>
  buildMonthReportData({
    month: 7,
    year: 2026,
    publisher: 'regularPioneer',
    entryMode: 'hours',
    serviceReports: { 2026: { 7: entries } },
    categories: [
      { id: 'bethel', name: 'Bethel', isCredit: true },
      { id: LDC_BUILTIN_CATEGORY_ID, name: 'LDC', isCredit: true },
    ] as MonthReportInputs['categories'],
    contacts: [],
    conversations: [],
    overrideCreditLimit: false,
    customCreditLimitHours: 55,
    reportsFullCredit: false,
    reportCommentOverrides: {},
    ...overrides,
  })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 8, 5, 12))
})
afterEach(() => vi.useRealTimers())

describe('month report text', () => {
  it('reports all credit over the cap when asked', () => {
    const data = build([entry('a', 30), entry('b', 40, 'bethel')], {
      reportsFullCredit: true,
    })
    expect(data.hours).toBe(30)
    expect(data.credit).toBe(40)
    expect(data.creditOverageHours).toBe(0)
    expect(data.defaultNotes).toContain('Credit shown on report: 40h')
    expect(data.defaultNotes).not.toContain('over credit cap')
  })

  it('keeps the cap for roles that cannot adjust it', () => {
    const data = build([entry('a', 30), entry('b', 40, 'bethel')], {
      publisher: 'regularAuxiliary',
      reportsFullCredit: true,
    })
    expect(data.credit).toBe(25)
    expect(data.creditOverageHours).toBe(15)
  })
})
