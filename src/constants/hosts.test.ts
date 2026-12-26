import { afterEach, describe, expect, it, vi } from 'vitest'

type Platform = 'ios' | 'android' | 'web'

async function load(
  env: Record<string, string | undefined>,
  platform: Platform = 'ios'
) {
  vi.resetModules()
  vi.doUnmock('@/constants/betaBuildEnvironment')
  if (platform === 'android')
    vi.doMock(
      '@/constants/betaBuildEnvironment',
      () => import('@/constants/betaBuildEnvironment.android')
    )
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  return {
    apis: (await import('@/constants/apis')).default,
    links: (await import('@/constants/links')).default,
    build: await import('@/constants/buildVariant'),
  }
}

const loadBuild = (variant: string | undefined, platform?: Platform) =>
  load(
    { EXPO_PUBLIC_APP_VARIANT: variant, EXPO_PUBLIC_API_BASE_URL: undefined },
    platform
  )

afterEach(() => {
  vi.unstubAllEnvs()
  vi.doUnmock('@/constants/betaBuildEnvironment')
})

describe('each web profile', () => {
  it('calls its own API, Help Center and frames, so its CSP allows them', async () => {
    const profiles = (await import('../../config/web-environments.json'))
      .default
    expect(Object.keys(profiles)).toEqual(['local', 'beta', 'production'])
    for (const profile of Object.values(profiles)) {
      const { apis, links } = await loadBuild(profile.variant, 'web')
      expect(apis.accounts).toBe(profile.apiOrigin)
      expect(links.helpCenterManifest).toBe(profile.helpManifest)
      expect(links.helpCenterSearch).toBe(
        `${profile.helpSearchOrigin}/v1/search`
      )
      expect(links.mapsFrame).toBe(profile.mapsOrigin)
      expect(links.turnstileFrame).toBe(profile.verifyOrigin)
    }
  })
})
