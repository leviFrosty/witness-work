import {
  buildFrameHeaders,
  collectAppOrigins,
  formatFrameHeadersFile,
  type FrameEnvironment,
} from '../../frameHeaders.mjs'

export type { FrameEnvironment }

export type AppProfile = { host: string; verifyOrigin: string }

export const FRAME_ENVIRONMENTS: Record<string, FrameEnvironment> = {
  beta: {
    worker: 'ww-verify-beta',
    origin: 'https://verify-beta.witnesswork.app',
  },
  production: { worker: 'ww-verify', origin: 'https://verify.witnesswork.app' },
}

export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com'

export function appOriginsFor(
  frameOrigin: string,
  profiles: Record<string, AppProfile>
): string[] {
  return collectAppOrigins(frameOrigin, profiles, 'verifyOrigin')
}

export function frameContentSecurityPolicy(appOrigins: string[]): string {
  if (appOrigins.length === 0) throw new Error('A frame needs its app origins')
  const directives: [string, ...string[]][] = [
    ['default-src', "'none'"],
    ['script-src', "'self'", TURNSTILE_ORIGIN],
    ['style-src', "'self'"],
    ['frame-src', TURNSTILE_ORIGIN],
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
