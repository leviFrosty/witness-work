import { afterEach, describe, expect, it, vi } from 'vitest'
import withBuildProperties from 'expo-build-properties'

type BuildPropertiesOptions = Parameters<typeof withBuildProperties>[1]

const ENV_KEYS = [
  'APP_VARIANT',
  'EXPO_PUBLIC_HOT_UPDATER_API_KEY',
  'EXPO_PUBLIC_PERF_PROBE',
  'POSTHOG_DISABLE_UPLOAD',
  'WW_WEB_BUILD',
] as const

const savedEnv = new Map<string, string | undefined>()

function setEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

afterEach(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
  vi.resetModules()
})

async function loadResolvedConfig(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string>>
) {
  setEnv(overrides)
  vi.resetModules()
  const { default: resolveConfig } = await import('./app.config')
  const config = resolveConfig({
    config: {},
    projectRoot: process.cwd(),
    staticConfigPath: null,
    packageJsonPath: null,
  })
  const entry = config.plugins?.find(
    (plugin): plugin is [string, BuildPropertiesOptions] =>
      Array.isArray(plugin) && plugin[0] === 'expo-build-properties'
  )
  return { config, props: entry?.[1] }
}

describe('app.config Android R8 ProGuard rules', () => {
  it('keeps no-arg constructors for RoomDatabase and InputMerger in production release builds', async () => {
    const { config, props } = await loadResolvedConfig({
      APP_VARIANT: 'production',
      EXPO_PUBLIC_HOT_UPDATER_API_KEY: 'test-key',
      POSTHOG_DISABLE_UPLOAD: 'true',
    })

    expect(props).toBeDefined()
    expect(() => withBuildProperties(config, props!)).not.toThrow()
    expect(props?.android?.extraProguardRules).toContain(
      '-keep class * extends androidx.room.RoomDatabase { <init>(); }'
    )
    expect(props?.android?.extraProguardRules).toContain(
      '-keep class * extends androidx.work.InputMerger { <init>(); }'
    )
    expect(props?.android?.usesCleartextTraffic).toBeUndefined()
  })

  it('preserves usesCleartextTraffic alongside extraProguardRules when PERF_PROBE is enabled', async () => {
    const { config, props } = await loadResolvedConfig({
      APP_VARIANT: 'development',
      EXPO_PUBLIC_PERF_PROBE: '1',
    })

    expect(props).toBeDefined()
    expect(() => withBuildProperties(config, props!)).not.toThrow()
    expect(props?.android?.usesCleartextTraffic).toBe(true)
    expect(props?.android?.extraProguardRules).toContain(
      '-keep class * extends androidx.room.RoomDatabase { <init>(); }'
    )
    expect(props?.android?.extraProguardRules).toContain(
      '-keep class * extends androidx.work.InputMerger { <init>(); }'
    )
  })
})
