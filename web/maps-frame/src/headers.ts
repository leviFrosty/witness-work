import {
  buildFrameHeaders,
  collectAppOrigins,
  formatFrameHeadersFile,
  type FrameEnvironment,
} from '../../frameHeaders.mjs'

export type { FrameEnvironment }

export type AppProfile = { host: string; mapsOrigin: string }

export const FRAME_ENVIRONMENTS: Record<string, FrameEnvironment> = {
  beta: { worker: 'ww-maps-beta', origin: 'https://maps-beta.witnesswork.app' },
  production: { worker: 'ww-maps', origin: 'https://maps.witnesswork.app' },
}

export const MAPKIT_SCRIPT_ORIGIN = 'https://cdn.apple-mapkit.com'

export const MAPKIT_HOSTS = [
  'https://*.apple-mapkit.com',
  'https://*.ls.apple.com',
]

export function appOriginsFor(
  frameOrigin: string,
  profiles: Record<string, AppProfile>
): string[] {
  return collectAppOrigins(frameOrigin, profiles, 'mapsOrigin')
}

export function frameContentSecurityPolicy(appOrigins: string[]): string {
  if (appOrigins.length === 0) throw new Error('A frame needs its app origins')
  const directives: [string, ...string[]][] = [
    ['default-src', "'none'"],
    ['script-src', "'self'", MAPKIT_SCRIPT_ORIGIN],
    ['style-src', "'self'", "'unsafe-inline'", MAPKIT_SCRIPT_ORIGIN],
    ['img-src', "'self'", 'data:', 'blob:', ...MAPKIT_HOSTS],
    ['font-src', "'self'", ...MAPKIT_HOSTS],
    ['connect-src', ...MAPKIT_HOSTS],
    ['worker-src', 'blob:'],
    ['frame-src', "'none'"],
    ['frame-ancestors', ...appOrigins],
    ['base-uri', "'none'"],
    ['form-action', "'none'"],
    ['object-src', "'none'"],
  ]
  return directives.map((directive) => directive.join(' ')).join('; ')
}

export function frameHeaders(appOrigins: string[]): Record<string, string> {
  return buildFrameHeaders(frameContentSecurityPolicy(appOrigins))
}

export function frameHeadersFile(appOrigins: string[]): string {
  return formatFrameHeadersFile(frameHeaders(appOrigins))
}
