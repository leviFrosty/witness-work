import { z } from 'zod'
import { APP_STORE_APP_ID } from '../appStoreRatings/ratings'

const appleFetch = globalThis.fetch.bind(globalThis)
const bundleId = z.literal('com.leviwilkerson.jwtime')
const version = z.string().regex(/^\d{1,6}(?:\.\d{1,6}){1,2}$/)
export const releaseSchema = z.object({
  version,
  releasedAt: z.iso.datetime({ offset: true }),
  minimumOsVersion: version,
})

const lookupSchema = z.union([
  z.object({ resultCount: z.literal(0), results: z.tuple([]) }),
  z.object({
    resultCount: z.literal(1),
    results: z.tuple([
      releaseSchema.omit({ releasedAt: true }).extend({
        trackId: z.literal(Number(APP_STORE_APP_ID)),
        bundleId,
        kind: z.literal('software'),
        currentVersionReleaseDate: releaseSchema.shape.releasedAt,
      }),
    ]),
  }),
])

async function readAppleBody(response: Response, limit: number) {
  if (response.status !== 200) throw new Error('Apple request failed')
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    throw new Error('Invalid Apple response')
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
  let text = ''
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > limit) throw new Error('Oversized Apple response')
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

export async function lookupRelease(country: string, fetchFn = appleFetch) {
  const signal = AbortSignal.timeout(5_000)
  const lookup = await fetchFn(
    `https://itunes.apple.com/lookup?id=${APP_STORE_APP_ID}&country=${country}`,
    { signal, redirect: 'manual' }
  )
  if (lookup.status === 403) {
    await lookup.body?.cancel()
    return { lookupCountry: country }
  }
  const result = lookupSchema.parse(
    JSON.parse(await readAppleBody(lookup, 128 * 1024))
  )
  if (result.resultCount === 0) return { version: null }
  const { version, currentVersionReleaseDate, minimumOsVersion } =
    result.results[0]
  return { version, releasedAt: currentVersionReleaseDate, minimumOsVersion }
}
