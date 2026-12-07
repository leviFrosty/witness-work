import { formatRelative } from '@/lib/dates'
import i18n, { type TranslationKey } from '@/lib/locales'
import type { ImportMethodSummary } from '@/stores/importSession'

export function formatImportStatus(summary: ImportMethodSummary): string {
  const when = formatRelative(summary.completedAt)
  if (summary.kind === 'imported') {
    return summary.itemCount && summary.itemCount > 0
      ? i18n.t('importOption_importedCount' as TranslationKey, {
          count: summary.itemCount,
          when,
        })
      : i18n.t('importOption_imported', { when })
  }
  if (summary.kind === 'restored') {
    return summary.itemCount && summary.itemCount > 0
      ? i18n.t('importOption_restoredCount' as TranslationKey, {
          count: summary.itemCount,
          when,
        })
      : i18n.t('importOption_restored', { when })
  }
  if (summary.kind === 'synced') {
    return i18n.t('importOption_synced', { when })
  }
  return i18n.t('importOption_signedIn', { when })
}
