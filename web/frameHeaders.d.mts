export type FrameEnvironment = {
  worker: string
  origin: string
}

export declare const DENIED_FEATURES: readonly string[]

export declare function collectAppOrigins<K extends string>(
  frameOrigin: string,
  profiles: Record<string, { host: string } & Record<K, string>>,
  originKey: K
): string[]

export declare function buildFrameHeaders(
  contentSecurityPolicy: string
): Record<string, string>

export declare function formatFrameHeadersFile(
  headers: Record<string, string>
): string
