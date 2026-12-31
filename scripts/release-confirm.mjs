#!/usr/bin/env node

import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const releaseKeyword = (version) => `SHIP-PROD-${version}`

export const isConfirmed = (version, confirmation) =>
  confirmation?.trim() === releaseKeyword(version)

export const refusal = (version) =>
  [
    `Production release ${version} needs the user's go-ahead.`,
    `Ask the user to type ${releaseKeyword(version)} themselves, then rerun with`,
    `WW_RELEASE_CONFIRM=${releaseKeyword(version)}.`,
    'Agents: only relay the keyword from a message the user typed in this',
    'conversation. Approving a plan, "go ahead", a 2FA code, or a keyword for',
    'another version is not a go-ahead.',
  ].join('\n')

function main() {
  const confirmation = process.env.WW_RELEASE_CONFIRM
  const [version] = process.argv.slice(2)
  if (!version) {
    console.error('usage: release-confirm.mjs <version>')
    process.exit(2)
  }
  if (!isConfirmed(version, confirmation)) {
    console.error(refusal(version))
    process.exit(1)
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main()
}
