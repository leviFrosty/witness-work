#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants,
  copyFileSync,
  createReadStream,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { androidRelease } from '../services/marketing/src/lib/android-release.ts'
import { isConfirmed, refusal } from './release-confirm.mjs'

const repo = 'leviFrosty/witness-work'
const assetName = 'WitnessWork.apk'
const playSigning =
  '4c139834372c855a6ea619cfaf03d46b9114142debcbcbcbf1c1c740553e1cac'
const androidPackage = 'com.leviwilkerson.jwtime'
const requiredAbis = ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64']
const manifestFile = fileURLToPath(
  new URL('../services/marketing/config/android.json', import.meta.url)
)

function buildTools() {
  const root =
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    join(homedir(), 'Library/Android/sdk')
  const dir = join(root, 'build-tools')
  const version = semver.maxSatisfying(readdirSync(dir), '*')
  if (!version)
    throw new Error('Install Android SDK Build Tools and set ANDROID_HOME')
  return join(dir, version)
}

export function inspectApk(signature, badging, current) {
  const certs = [
    ...signature.matchAll(
      /^(?:Signer #\d+|V[\d.]+ Signer:) certificate SHA-256 digest: ([0-9a-f]+)$/gim
    ),
  ]
  if (
    !/^Number of signers: 1$/m.test(signature) ||
    certs.length !== 1 ||
    certs[0][1].toLowerCase() !== playSigning
  )
    throw new Error('Expected exactly one Google Play app-signing certificate')
  const pkg = badging.match(/^package: (.+)$/m)?.[1] ?? ''
  if (
    pkg.match(/^name='([^']+)'/)?.[1] !== androidPackage ||
    /\bsplit=/.test(pkg)
  )
    throw new Error('Expected a standalone WitnessWork production APK')
  if (/^application-debuggable\b/m.test(badging))
    throw new Error('Refusing a debuggable APK')
  if (
    badging.includes('android.hardware.type.watch') ||
    badging.match(/^launchable-activity: name='([^']+)'/m)?.[1] !==
      androidPackage + '.MainActivity'
  )
    throw new Error(
      'Expected the phone app. Wear OS uses the same package and certificate.'
    )
  const abis = badging.match(/^native-code: (.+)$/m)?.[1] ?? ''
  if (!requiredAbis.every((abi) => abis.includes(`'${abi}'`)))
    throw new Error('Expected all four phone ABIs in one universal APK')
  const version = pkg.match(/\bversionName='([^']+)'/)?.[1]
  const versionCode = Number(pkg.match(/\bversionCode='(\d+)'/)?.[1])
  const release = androidRelease({ version, versionCode })
  if (
    current.version &&
    (semver.lte(version, current.version) || versionCode <= current.versionCode)
  )
    throw new Error(
      'The version and versionCode must both advance the published Android release'
    )
  return release
}

function publish(apk, version, digest, run) {
  if (!isConfirmed(version, process.env.WW_RELEASE_CONFIRM))
    throw new Error(refusal(version))
  const tag = 'v' + version
  const api = (suffix = '') =>
    JSON.parse(
      run('gh', ['api', '--hostname', 'github.com', `repos/${repo}${suffix}`])
    )
  if (api().private !== false)
    throw new Error('Expected a public GitHub repository')
  function getRelease() {
    const release = api('/releases/tags/' + tag)
    if (
      release.tag_name !== tag ||
      !release.published_at ||
      release.draft !== false ||
      release.prerelease !== false
    )
      throw new Error(`Expected a published stable GitHub Release for ${tag}`)
    if (
      release.assets.some(
        (asset) => /\.apk$/i.test(asset.name) && asset.name !== assetName
      )
    )
      throw new Error(
        'Another APK would make this release ambiguous for Obtainium'
      )
    return release
  }

  const release = getRelease()
  const findAsset = (item) =>
    item.assets.find((asset) => asset.name === assetName)
  let asset = findAsset(release)
  if (!asset) {
    run('gh', ['release', 'upload', tag, apk, '--repo', 'github.com/' + repo])
    const updated = getRelease()
    if (updated.id !== release.id)
      throw new Error('The GitHub Release changed during upload')
    asset = findAsset(updated)
  }
  if (asset?.state !== 'uploaded' || asset.digest !== 'sha256:' + digest)
    throw new Error(
      `GitHub asset digest missing or mismatched for ${tag}. No asset will be overwritten.`
    )
}

function execute(tool, args) {
  return execFileSync(tool, args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
}

export async function stageAndroidRelease(
  args,
  { manifest = manifestFile, run = execute, tools = buildTools } = {}
) {
  const [source, action] = args
  if (
    !source ||
    source.startsWith('-') ||
    args.length > 2 ||
    (action !== undefined && action !== '--publish')
  )
    throw new Error(
      'Usage: node scripts/android-release.mjs <apk-path> [--publish]'
    )

  const before = readFileSync(manifest, 'utf8')
  const current = androidRelease(JSON.parse(before))
  const sdk = tools()
  const directory = mkdtempSync(join(tmpdir(), 'ww-android-'))
  try {
    const apk = join(directory, assetName)
    copyFileSync(source, apk, constants.COPYFILE_FICLONE)
    const signature = run(join(sdk, 'apksigner'), [
      'verify',
      '--verbose',
      '--print-certs',
      apk,
    ])
    const badging = run(join(sdk, 'aapt2'), ['dump', 'badging', apk])
    const release = inspectApk(signature, badging, current)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(apk)) hash.update(chunk)
    const digest = hash.digest('hex')
    if (action === '--publish') {
      publish(apk, release.version, digest, run)
      if (readFileSync(manifest, 'utf8') !== before)
        throw new Error(
          'Android config changed. Check the published asset and rerun.'
        )
      const temporary = manifest + '.' + process.pid + '.tmp'
      writeFileSync(temporary, JSON.stringify(release, null, 2) + '\n', {
        flag: 'wx',
      })
      renameSync(temporary, manifest)
    }
    return { ...release, digest, published: action === '--publish' }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const result = await stageAndroidRelease(process.argv.slice(2))
    console.log(
      `Verified universal phone APK ${result.version} (${result.versionCode}) SHA-256 ${result.digest}`
    )
    console.log(
      result.published
        ? 'GitHub digest verified. Review and merge the local Android config to enable the website.'
        : 'Local check only. No upload or config change.'
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
