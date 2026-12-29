import {
  HelpBundle,
  HelpCategory,
  HelpEntry,
} from '@/features/updates/types/helpCenter'

import { compareVersions } from '@/lib/appUpdate/compareVersions'
export { compareVersions }

export function isEntryVisible(
  entry: HelpEntry,
  platform: string,
  version: string | null | undefined
): boolean {
  if (!entry.platforms.some((p) => p === platform)) return false
  if (!entry.minAppVersion || !version) return true
  return compareVersions(version, entry.minAppVersion) >= 0
}

const visible = new WeakMap<HelpBundle, Map<string, HelpEntry[]>>()

export function visibleEntries(
  bundle: HelpBundle,
  platform: string,
  version: string | null | undefined
): HelpEntry[] {
  let byFilter = visible.get(bundle)
  if (!byFilter) visible.set(bundle, (byFilter = new Map()))
  const key = `${platform}@${version ?? ''}`
  let entries = byFilter.get(key)
  if (!entries) {
    entries = bundle.entries.filter((entry) =>
      isEntryVisible(entry, platform, version)
    )
    byFilter.set(key, entries)
  }
  return entries
}

export const categoriesFor = (
  bundle: HelpBundle,
  entries: HelpEntry[]
): HelpCategory[] =>
  bundle.categories.filter((category) =>
    entries.some((entry) => entry.category === category.id)
  )
