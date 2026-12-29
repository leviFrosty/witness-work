import { describeRoute } from 'hono-openapi'
import { z } from 'zod'
import {
  errorResponse,
  jsonResponse,
  rateLimitedResponse,
} from '../openapi/schemas'
import { weatherKinds } from './forecast'

export const weatherDocs = describeRoute({
  tags: ['Service'],
  summary: 'Regional weather for the Pet room',
  description:
    'Only call while in use and opted in. Takes no location input. Cloudflare’s approximate network location is rounded to whole degrees for a shared MET Norway forecast. Returns a visual effect, not a weather warning.',
  security: [{ bearerAuth: [] }],
  responses: {
    200: jsonResponse(
      'Current effect or null when disabled or unavailable. `Cache-Control: no-store`.',
      z.object({ weather: z.enum(weatherKinds).nullable() })
    ),
    401: errorResponse('Missing or expired access token.', ['unauthorized']),
    ...rateLimitedResponse,
    503: errorResponse('Account sessions are unavailable.', ['disabled']),
  },
})
