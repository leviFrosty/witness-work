import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import packageJson from '../../../../package.json'
import openSourceLicenses from '@/features/settings/constants/openSourceLicenses.json'

describe('openSourceLicenses', () => {
  it('credits every production dependency', () => {
    const credited = new Set(openSourceLicenses.map(({ name }) => name))
    const missing = Object.keys(packageJson.dependencies).filter(
      (name) => !credited.has(name)
    )

    expect(missing).toEqual([])
  })

  it('credits the pinned Android Bouncy Castle dependency', () => {
    const gradle = readFileSync(
      fileURLToPath(
        new URL(
          '../../../../modules/android-account-proofs/android/build.gradle',
          import.meta.url
        )
      ),
      'utf8'
    )
    const match = gradle.match(
      /implementation\s+['"]org\.bouncycastle:bcprov-jdk18on:([0-9]+\.[0-9]+(?:\.[0-9]+)?)['"]/
    )
    expect(match).not.toBeNull()
    const version = match![1]
    const notice = readFileSync(
      new URL(
        `../../../../modules/android-account-proofs/android/src/main/assets/licenses/bcprov-jdk18on-${version}.txt`,
        import.meta.url
      ),
      'utf8'
    )
    expect(notice).toContain('The Legion of the Bouncy Castle Inc.')
    expect(notice).toContain('Permission is hereby granted, free of charge')
    expect(notice).toContain('THE SOFTWARE IS PROVIDED "AS IS"')
    const entry = openSourceLicenses.find(
      (pkg) => pkg.name === 'org.bouncycastle:bcprov-jdk18on'
    )
    expect(entry).toEqual({
      name: 'org.bouncycastle:bcprov-jdk18on',
      version,
      license: 'MIT',
      author: 'The Legion of the Bouncy Castle Inc.',
      url: `https://central.sonatype.com/artifact/org.bouncycastle/bcprov-jdk18on/${version}`,
    })
  })
})
