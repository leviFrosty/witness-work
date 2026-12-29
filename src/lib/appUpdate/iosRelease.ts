import * as Application from 'expo-application'
import { getLocales } from 'expo-localization'
import { Platform } from 'react-native'
import { z } from 'zod'
import apis from '@/constants/apis'
import { BUILD_ENVIRONMENT } from '@/constants/buildVariant'
import { compareVersions } from '@/lib/appUpdate/compareVersions'
import { listing, resolveListing } from '@/lib/appUpdate/appleListing'
import { request } from '@/lib/http/request'
import { getPurchasesSync } from '@/lib/purchasesModule'
import { mmkvStorage } from '@/stores/mmkv'

const DAY = 86_400_000
const CACHE_KEY = 'iosRelease.cache'
const DISMISSED_KEY = 'iosRelease.dismissed'
const version = z.string().regex(/^\d{1,9}(?:\.\d{1,9}){0,2}$/)
const cache = z.object({
  country: z.string(),
  checkedAt: z.number(),
  data: listing,
})

export type StoreCheck =
  | { kind: 'disabled' | 'failed' | 'current' }
  | {
      kind: 'available'
      version: string
      installed: string
      releasedAt: number
    }

export function shouldRemind(
  release: Extract<StoreCheck, { kind: 'available' }>
) {
  return (
    Date.now() - release.releasedAt >= 3 * DAY &&
    mmkvStorage.getString(DISMISSED_KEY) !== release.version
  )
}

export function dismissRelease(releaseVersion: string) {
  mmkvStorage.set(DISMISSED_KEY, releaseVersion)
}

async function storefront() {
  const purchases = getPurchasesSync()?.default
  const store = await purchases?.getStorefront().catch(() => null)
  return store?.countryCode ?? getLocales()[0]?.regionCode
}

async function lookup(country: string, manual: boolean) {
  if (!manual) {
    const raw = mmkvStorage.getString(CACHE_KEY)
    if (raw) {
      try {
        const cached = cache.parse(JSON.parse(raw))
        const age = Date.now() - cached.checkedAt
        if (country === cached.country && age >= 0 && age < DAY)
          return cached.data
      } catch {
        mmkvStorage.delete(CACHE_KEY)
      }
    }
  }
  const response = await request({
    url: `${apis.iosRelease}?country=${encodeURIComponent(country)}`,
    timeoutMs: 6500,
  })
  const data = await resolveListing(response.data)
  mmkvStorage.set(
    CACHE_KEY,
    JSON.stringify({ country, checkedAt: Date.now(), data })
  )
  return data
}

async function readRelease(manual: boolean): Promise<StoreCheck> {
  const installed = Application.nativeApplicationVersion
  if (!installed || !version.safeParse(installed).success)
    return { kind: 'failed' }
  const environment = await Application.getAppleStoreEnvironmentAsync()
  if (!environment) return { kind: 'failed' }
  if (environment !== 'production') return { kind: 'disabled' }
  const country = await storefront()
  if (!country || !/^[A-Z]{2,3}$/.test(country)) return { kind: 'failed' }
  const data = await lookup(country, manual)
  if (
    !data.version ||
    compareVersions(data.version, installed) <= 0 ||
    compareVersions(data.minimumOsVersion, String(Platform.Version)) > 0 ||
    Date.parse(data.releasedAt) > Date.now()
  )
    return { kind: 'current' }
  return {
    kind: 'available',
    version: data.version,
    installed,
    releasedAt: Date.parse(data.releasedAt),
  }
}

export function storeBuild() {
  return (
    Platform.OS === 'ios' &&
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
      readRelease(manual),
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
