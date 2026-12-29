import Constants from 'expo-constants'
import { MMKV } from 'react-native-mmkv'
import semver from 'semver'
import { useLocalOnly } from '@/lib/appUpdate/localOnly'
import type { UpdateRequired } from '@/lib/appUpdate/updateRequired'

const key = 'offlineUntilUpdate'

export function restoredRestriction(raw: string, installed: string | null) {
  const saved: UpdateRequired = JSON.parse(raw)
  if (saved?.source !== 'config' && saved?.source !== 'server') return null
  const current = semver.valid(installed)
  const previous = semver.valid(saved.currentVersion)
  const minimum = semver.valid(saved.minVersion)
  if (
    current &&
    (previous ? semver.gt(current, previous) : minimum) &&
    (!minimum || semver.gte(current, minimum))
  )
    return null
  return { ...saved, currentVersion: installed }
}

export function restoreLocalOnly() {
  try {
    const storage = new MMKV()
    const raw = storage.getString(key)
    if (!raw) return
    const restriction = restoredRestriction(
      raw,
      Constants.expoConfig?.version ?? null
    )
    if (restriction) useLocalOnly.setState({ restriction })
    else storage.delete(key)
  } catch {}
}

export function continueOffline(restriction: UpdateRequired) {
  try {
    new MMKV().set(key, JSON.stringify(restriction))
  } catch {}
  useLocalOnly.setState({ restriction })
}
