import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application'
import { z } from 'zod'
import links from '@/constants/links'
import { request } from '@/lib/http/request'
import { mmkvStorage } from '@/stores/mmkv'
import { compareVersions } from './compareVersions'
import type { StoreCheck } from './storeRelease'

const CACHE_KEY = 'androidRelease.cache'
const DAY = 86_400_000
const listing = z.union([
  z.object({ version: z.null(), versionCode: z.null() }),
  z.object({
    version: z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/),
    versionCode: z.number().int().positive().max(2_100_000_000),
  }),
])
const cachedListing = z.object({ checkedAt: z.number(), data: listing })

async function lookup(manual: boolean) {
  const raw = !manual && mmkvStorage.getString(CACHE_KEY)
  if (raw) {
    try {
      const cached = cachedListing.parse(JSON.parse(raw))
      const age = Date.now() - cached.checkedAt
      if (age >= 0 && age < DAY) return cached.data
    } catch {
      mmkvStorage.delete(CACHE_KEY)
    }
  }
  const response = await request({ url: links.androidVersion, timeoutMs: 6500 })
  const data = listing.parse(response.data)
  mmkvStorage.set(CACHE_KEY, JSON.stringify({ checkedAt: Date.now(), data }))
  return data
}

export async function readAndroidRelease(manual: boolean): Promise<StoreCheck> {
  const installed = nativeApplicationVersion
  const build = Number(nativeBuildVersion)
  if (!installed || !Number.isSafeInteger(build) || build < 1)
    return { kind: 'failed' }
  const data = await lookup(manual)
  if (data.version === null) return { kind: 'disabled' }
  if (data.versionCode <= build || compareVersions(data.version, installed) < 0)
    return { kind: 'current' }
  return {
    kind: 'available',
    version: data.version,
    installed,
    releasedAt: null,
  }
}
