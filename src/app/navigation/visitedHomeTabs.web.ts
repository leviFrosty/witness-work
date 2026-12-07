import type { HomeTabName } from '@/app/navigation/homeTabScreens'

const STORAGE_KEY = 'ww-visited-home-tabs-v1'

const TRACKABLE_TABS = new Set<HomeTabName>([
  'Home',
  'Schedule',
  'Contacts',
  'Map',
  'Progress',
  'Territories',
  'Buddies',
  'Settings',
])

const isTrackableTab = (value: unknown): value is HomeTabName =>
  typeof value === 'string' && TRACKABLE_TABS.has(value as HomeTabName)

const storage = (): Storage | undefined => {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function readVisitedHomeTabs(): HomeTabName[] {
  try {
    const raw = storage()?.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<HomeTabName>()
    const tabs: HomeTabName[] = []
    for (const item of parsed) {
      if (!isTrackableTab(item) || seen.has(item)) continue
      seen.add(item)
      tabs.push(item)
    }
    return tabs
  } catch {
    return []
  }
}

export function recordVisitedHomeTab(name: string): void {
  if (!isTrackableTab(name)) return
  try {
    const previous = readVisitedHomeTabs()
    if (previous[0] === name) return
    const next: HomeTabName[] = [
      name,
      ...previous.filter((entry) => entry !== name),
    ]
    storage()?.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {}
}

export function clearVisitedHomeTabs(): void {
  try {
    storage()?.removeItem(STORAGE_KEY)
  } catch {}
}
