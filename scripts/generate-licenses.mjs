#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const output = fileURLToPath(
  new URL(
    '../src/features/settings/constants/openSourceLicenses.json',
    import.meta.url
  )
)

const raw = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})

const authorName = (author) => {
  if (!author) return undefined
  if (typeof author === 'object') return author.name

  return author
    .replace(/\s*<[^>]*>/g, '')
    .replace(/\s*\([^)]*\)/g, '')
    .trim()
}

const androidAccountProofsGradle = fileURLToPath(
  new URL(
    '../modules/android-account-proofs/android/build.gradle',
    import.meta.url
  )
)

const readNativePackages = () => {
  const gradle = fs.readFileSync(androidAccountProofsGradle, 'utf8')
  const match = gradle.match(
    /implementation\s+['"]org\.bouncycastle:bcprov-jdk18on:([0-9]+\.[0-9]+(?:\.[0-9]+)?)['"]/
  )
  if (!match) {
    throw new Error(
      'Missing pinned org.bouncycastle:bcprov-jdk18on dependency in modules/android-account-proofs/android/build.gradle'
    )
  }
  const version = match[1]
  return [
    {
      name: 'org.bouncycastle:bcprov-jdk18on',
      version,
      license: 'MIT',
      author: 'The Legion of the Bouncy Castle Inc.',
      url: `https://central.sonatype.com/artifact/org.bouncycastle/bcprov-jdk18on/${version}`,
    },
  ]
}

const packages = [
  ...Object.values(JSON.parse(raw))
    .flat()
    .flatMap(({ name, versions, license, author }) =>
      versions.map((version) => {
        const entry = { name, version, license }
        const authorLabel = authorName(author)
        if (authorLabel) entry.author = authorLabel
        return entry
      })
    )
    .filter(({ name }) => name !== 'witness-work'),
  ...readNativePackages(),
].sort(
  (a, b) =>
    a.name.localeCompare(b.name, 'en') ||
    a.version.localeCompare(b.version, 'en', { numeric: true })
)

fs.writeFileSync(output, `${JSON.stringify(packages, null, 2)}\n`)
console.log(`Wrote ${packages.length} packages to ${output}`)
