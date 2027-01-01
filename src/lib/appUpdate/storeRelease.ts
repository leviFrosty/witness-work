import * as Application from 'expo-application'
import { Platform } from 'react-native'
import { BUILD_ENVIRONMENT } from '@/constants/buildVariant'
import { mmkvStorage } from '@/stores/mmkv'
import { readAppleRelease } from './iosRelease'
import { readAndroidRelease } from './androidRelease'
import { androidUpdateSource } from './androidSource'

const DAY = 86_400_000
const DISMISSED_KEY =
  Platform.OS === 'ios' ? 'iosRelease.dismissed' : 'androidRelease.dismissed'

export type StoreCheck =
  | { kind: 'disabled' | 'failed' | 'current' }
  | {
      kind: 'available'
      version: string
      installed: string
      releasedAt: number | null
    }

export function shouldRemind(
  release: Extract<StoreCheck, { kind: 'available' }>
) {
  return (
    (release.releasedAt === null ||
      Date.now() - release.releasedAt >= 3 * DAY) &&
    mmkvStorage.getString(DISMISSED_KEY) !== release.version
  )
}

export function dismissRelease(releaseVersion: string) {
  mmkvStorage.set(DISMISSED_KEY, releaseVersion)
}

export function storeBuild() {
  return (
    (Platform.OS === 'ios' || androidUpdateSource() === 'direct') &&
    !__DEV__ &&
    BUILD_ENVIRONMENT === 'production' &&
    Application.applicationId === 'com.leviwilkerson.jwtime'
  )
}

export async function checkStoreRelease(manual: boolean): Promise<StoreCheck> {
  if (!storeBuild()) return { kind: 'disabled' }
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Platform.OS === 'ios'
        ? readAppleRelease(manual)
        : readAndroidRelease(manual),
      new Promise<StoreCheck>((resolve) => {
        timeout = setTimeout(() => resolve({ kind: 'failed' }), 9000)
      }),
    ])
  } catch {
    return { kind: 'failed' }
  } finally {
    clearTimeout(timeout)
  }
}
