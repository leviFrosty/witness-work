type Flags = Record<string, string | true>
type Environment = Record<string, string | undefined>

export function isPrivateContinuityRunId(value: unknown): boolean
export function parseFlags(args: string[]): Flags
export function resolveContinuityProbeRoutesEnabled(flags: Flags, env?: Environment): boolean
export function buildVarsFile(
  flags: Flags,
  previousTokens?: Record<string, string>,
  vars?: Record<string, string>,
  env?: Environment
): {
  content: string
  tokens: Record<string, string>
  configured: Record<string, boolean>
  revenueCatApiUrl: string | null
}
