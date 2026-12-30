import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  patchPodfile,
  patchXcodeProject,
} = require('../plugins/with-ios-size-optimizations')

describe('with-ios-size-optimizations', () => {
  it('injects Release size settings into Podfile post_install idempotently', () => {
    const podfile = `
post_install do |installer|
  react_native_post_install(installer)
end
`
    const patched = patchPodfile(podfile)
    expect(patched).toContain("SWIFT_OPTIMIZATION_LEVEL'] = '-Osize'")
    expect(patched).toContain("DEAD_CODE_STRIPPING'] = 'YES'")
    expect(patched).toContain("STRIP_SWIFT_SYMBOLS'] = 'YES'")
    expect(patchPodfile(patched)).toBe(patched)
  })

  it('sets Release build settings without touching Debug configs', () => {
    const configs: Record<
      string,
      { name: string; buildSettings: Record<string, string> }
    > = {
      debugId: {
        name: 'Debug',
        buildSettings: { SWIFT_OPTIMIZATION_LEVEL: '"-Onone"' },
      },
      releaseId: {
        name: 'Release',
        buildSettings: { SWIFT_OPTIMIZATION_LEVEL: '"-O"' },
      },
    }
    patchXcodeProject({ pbxXCBuildConfigurationSection: () => configs })
    expect(configs.debugId.buildSettings.SWIFT_OPTIMIZATION_LEVEL).toBe(
      '"-Onone"'
    )
    expect(configs.releaseId.buildSettings.SWIFT_OPTIMIZATION_LEVEL).toBe(
      '"-Osize"'
    )
    expect(configs.releaseId.buildSettings.DEAD_CODE_STRIPPING).toBe('YES')
    expect(configs.releaseId.buildSettings.STRIP_SWIFT_SYMBOLS).toBe('YES')
  })
})
