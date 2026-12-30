import { inflateSync } from 'fflate'
import { fromB64u, fromUtf8 } from '@/lib/bytes'

type PackedLocale = { __wwDeflate: string }

function isPackedLocale(value: unknown): value is PackedLocale {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__wwDeflate' in value &&
    typeof (value as PackedLocale).__wwDeflate === 'string'
  )
}

export function unpackLocale<T extends Record<string, unknown>>(
  raw: unknown
): T {
  if (!isPackedLocale(raw)) return raw as T
  return JSON.parse(fromUtf8(inflateSync(fromB64u(raw.__wwDeflate)))) as T
}
