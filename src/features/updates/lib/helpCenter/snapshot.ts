import { inflateSync, strFromU8 } from 'fflate'
import links from '@/constants/links'
import { fromB64u } from '@/lib/bytes'
import { parseHelpBundle } from '@/features/updates/lib/helpCenter/validate'
import { DEFAULT_HELP_LOCALE } from '@/features/updates/lib/helpCenter/locale'
import {
  fetchSnapshot,
  snapshots,
} from '@/features/updates/lib/helpCenter/snapshots'
import type {
  HelpBundle,
  HelpLocale,
} from '@/features/updates/types/helpCenter'

type SnapshotEntry = Record<string, unknown> & {
  id: string
  slug: string
  category: string
}
type Snapshot = Record<string, unknown> & {
  locale: string
  entries: SnapshotEntry[]
}

export const helpEntryURL = (
  locale: HelpLocale,
  category: string,
  slug: string
) =>
  `${links.helpCenterSite}/help/${
    locale === DEFAULT_HELP_LOCALE ? '' : `${locale}/`
  }${category}/${slug}`

export function expandSnapshot(
  snapshot: Snapshot,
  english: Snapshot | null
): unknown {
  const withURL = (entry: SnapshotEntry) => ({
    ...entry,
    url: helpEntryURL(snapshot.locale, entry.category, entry.slug),
  })
  if (!english || snapshot.locale === english.locale)
    return { ...snapshot, entries: snapshot.entries.map(withURL) }
  const translated = new Map(snapshot.entries.map((e) => [e.id, e]))
  return {
    ...snapshot,
    entries: english.entries.map((entry) => {
      const own = translated.get(entry.id)
      return own ? withURL(own) : { ...withURL(entry), fallback: true as const }
    }),
  }
}

export const unpackSnapshot = (packed: unknown): Snapshot | undefined =>
  typeof packed === 'string'
    ? (JSON.parse(strFromU8(inflateSync(fromB64u(packed)))) as Snapshot)
    : undefined

const unpacked = new Map<HelpLocale, Snapshot | undefined>()

function unpack(locale: HelpLocale) {
  if (!unpacked.has(locale)) {
    const value = unpackSnapshot(snapshots[locale]?.())
    if (value !== undefined) unpacked.set(locale, value)
    return value
  }
  return unpacked.get(locale)
}

const parsed = new Map<HelpLocale, HelpBundle | null>()

export function readSnapshot(locale: HelpLocale): HelpBundle {
  const bundle = readSnapshotFor(locale) ?? readSnapshotFor(DEFAULT_HELP_LOCALE)
  if (!bundle) throw new Error('[HelpCenter] English snapshot is missing')
  return bundle
}

export async function loadSnapshot(locale: HelpLocale): Promise<void> {
  const fetches =
    locale === DEFAULT_HELP_LOCALE
      ? [fetchSnapshot(DEFAULT_HELP_LOCALE)]
      : [fetchSnapshot(DEFAULT_HELP_LOCALE), fetchSnapshot(locale)]
  const results = await Promise.allSettled(fetches)
  const rejected = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (rejected) throw rejected.reason
}

function readSnapshotFor(locale: HelpLocale): HelpBundle | null {
  if (!parsed.has(locale)) {
    const snapshot = unpack(locale)
    const english = unpack(DEFAULT_HELP_LOCALE)

    if (!snapshot || !english) return null
    parsed.set(locale, parseHelpBundle(expandSnapshot(snapshot, english)))
  }
  return parsed.get(locale) ?? null
}
