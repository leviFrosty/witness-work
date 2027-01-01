import type { HelpCenter } from '../lib/help-center/load.ts'
import { HELP_LOCALES } from '../lib/help-center/locales.ts'
import { helpPageUrl } from '../lib/help-center/paths.ts'
import {
  androidPath,
  GET_PATH,
  landingPath,
  PRIVACY_PATH,
  supportPath,
  TERMS_PATH,
} from '../lib/paths.ts'

export function sitePages(center: HelpCenter): string[] {
  return [
    ...HELP_LOCALES.map(landingPath),
    ...HELP_LOCALES.map(supportPath),
    ...HELP_LOCALES.map(androidPath),
    PRIVACY_PATH,
    TERMS_PATH,
    GET_PATH,
    '/404',
    ...HELP_LOCALES.flatMap((locale) => [
      helpPageUrl(locale),
      ...center.categories.map((category) => helpPageUrl(locale, category)),
      ...center.questions.map((q) => helpPageUrl(locale, q.category, q.slug)),
    ]),
  ]
}
