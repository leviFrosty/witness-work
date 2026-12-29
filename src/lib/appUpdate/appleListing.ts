import { z } from 'zod'
import { request } from '@/lib/http/request'

const version = z.string().regex(/^\d{1,6}(?:\.\d{1,6}){1,2}$/)
const release = z.object({
  version,
  releasedAt: z.iso.datetime({ offset: true }),
  minimumOsVersion: version,
})
export const listing = z.union([z.object({ version: z.null() }), release])
const lookup = z.object({ lookupCountry: z.string().regex(/^[a-z]{2}$/) })
const itemId = 6469723047
const appleResponse = z.union([
  z.object({ resultCount: z.literal(0), results: z.tuple([]) }),
  z.object({
    resultCount: z.literal(1),
    results: z.tuple([
      release.omit({ releasedAt: true }).extend({
        kind: z.literal('software'),
        trackId: z.literal(itemId),
        bundleId: z.literal('com.leviwilkerson.jwtime'),
        currentVersionReleaseDate: release.shape.releasedAt,
      }),
    ]),
  }),
])

export async function resolveListing(data: unknown) {
  const fallback = lookup.safeParse(data)
  if (!fallback.success) return listing.parse(data)
  const response = await request({
    url: `https://itunes.apple.com/lookup?id=${itemId}&country=${fallback.data.lookupCountry}`,
    timeoutMs: 4000,
  })
  const result = appleResponse.parse(response.data)
  if (result.resultCount === 0) return { version: null }
  const { version, minimumOsVersion, currentVersionReleaseDate } =
    result.results[0]
  return { version, minimumOsVersion, releasedAt: currentVersionReleaseDate }
}
