export type ScopedSettingSource = 'subject' | 'all'

export type ResolvedScopedSettings<T> = {
  settings: T
  sources: Record<keyof T, ScopedSettingSource>
}

export function resolveScopedSettings<T extends object>(
  defaults: T,
  overrides: Partial<T> | undefined
): ResolvedScopedSettings<T> {
  const settings = { ...defaults }
  const sources = {} as Record<keyof T, ScopedSettingSource>
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const own = overrides?.[key]
    if (own !== undefined) settings[key] = own as T[keyof T]
    sources[key] = own !== undefined ? 'subject' : 'all'
  }
  return { settings, sources }
}

export function withScopedOverride<T extends object, K extends keyof T>(
  overrides: Partial<T> | undefined,
  key: K,
  value: T[K] | undefined
): Partial<T> | undefined {
  const next: Partial<T> = { ...overrides }
  if (value === undefined) delete next[key]
  else next[key] = value
  return Object.keys(next).length > 0 ? next : undefined
}
