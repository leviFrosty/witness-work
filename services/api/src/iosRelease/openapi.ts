import { describeRoute } from 'hono-openapi'
import { z } from 'zod'
import {
  errorResponse,
  jsonResponse,
  rateLimitedResponse,
} from '../openapi/schemas'
import { releaseSchema } from './apple'

export const iosReleaseDocs = describeRoute({
  tags: ['Service'],
  summary: 'WitnessWork iOS release by App Store storefront',
  description:
    'Public. Release date is for the current version, not the original app launch.',
  parameters: [
    {
      name: 'country',
      in: 'query',
      required: true,
      description:
        'One App Store country code, alpha-2 or alpha-3 (US or USA), case insensitive.',
      schema: { type: 'string', pattern: '^[a-zA-Z]{2,3}$' },
    },
  ],
  responses: {
    200: jsonResponse(
      'Current listing, null version when absent, or the storefront for a device lookup if Apple refuses Worker requests.',
      z.union([
        releaseSchema,
        z.object({ version: z.null() }),
        z.object({ lookupCountry: z.string().regex(/^[a-z]{2}$/) }),
      ])
    ),
    400: errorResponse('Missing, repeated or unsupported country.', [
      'invalid_country',
    ]),
    ...rateLimitedResponse,
    502: errorResponse('Apple lookup failed or returned invalid data.', [
      'ios_release_unavailable',
    ]),
  },
})
