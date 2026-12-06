import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import {
  parseLatestRuntime,
  parseLatestVersion,
  resolveBetaMode,
} from '../lib/beta-mode.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const fixtures = []

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-build-beta-test-'))
  fixtures.push(dir)
  return dir
}

function write(dir, file, contents, mode) {
  const full = path.join(dir, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, contents)
  if (mode !== undefined) fs.chmodSync(full, mode)
}

afterEach(() => {
  for (const dir of fixtures.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const HASH_A = 'a'.repeat(40)
const HASH_B = 'b'.repeat(40)

test('parseLatestRuntime extracts the 40-char fingerprint from asc JSON', () => {
  assert.equal(
    parseLatestRuntime(
      JSON.stringify({
        data: {
          attributes: {
            whatsNew: `main @ 1234567\nchore: bump\n\nHot Updater runtime: ${HASH_A}`,
          },
        },
      })
    ),
    HASH_A
  )
  assert.equal(parseLatestRuntime(JSON.stringify({ data: {} })), '')
  assert.equal(parseLatestRuntime('not json'), '')
  assert.equal(parseLatestRuntime(''), '')
})

test('parseLatestVersion extracts marketing version across asc JSON shapes', () => {
  assert.equal(
    parseLatestVersion(
      JSON.stringify({
        data: {
          type: 'preReleaseVersions',
          id: 'prv-1',
          attributes: { version: '1.49.0', platform: 'IOS' },
        },
      })
    ),
    '1.49.0'
  )
  assert.equal(
    parseLatestVersion(JSON.stringify({ attributes: { version: '1.50.0' } })),
    '1.50.0'
  )
  assert.equal(
    parseLatestVersion(JSON.stringify({ version: ' 1.50.1 ' })),
    '1.50.1'
  )
  assert.equal(parseLatestVersion(JSON.stringify({ data: null })), '')
  assert.equal(parseLatestVersion('{'), '')
})

test('resolveBetaMode picks native on version bump even when native runtime matches', () => {
  assert.deepEqual(
    resolveBetaMode({
      requestedMode: 'auto',
      runtime: HASH_A,
      latestRuntime: HASH_A,
      version: '1.50.0',
      latestVersion: '1.49.0',
    }),
    { mode: 'native', reason: 'version-changed' }
  )
  assert.deepEqual(
    resolveBetaMode({
      requestedMode: 'auto',
      runtime: HASH_A,
      latestRuntime: HASH_A,
      version: '1.50.0',
      latestVersion: '',
    }),
    { mode: 'native', reason: 'version-changed' }
  )
})

test('resolveBetaMode picks ota when both runtime and version match', () => {
  assert.deepEqual(
    resolveBetaMode({
      requestedMode: 'auto',
      runtime: HASH_A,
      latestRuntime: HASH_A,
      version: '1.50.0',
      latestVersion: '1.50.0',
    }),
    { mode: 'ota', reason: 'unchanged' }
  )
})

test('resolveBetaMode picks native when runtime differs or is absent', () => {
  assert.deepEqual(
    resolveBetaMode({
      requestedMode: 'auto',
      runtime: HASH_B,
      latestRuntime: HASH_A,
      version: '1.50.0',
      latestVersion: '1.50.0',
    }),
    { mode: 'native', reason: 'runtime-changed' }
  )
  assert.deepEqual(
    resolveBetaMode({
      requestedMode: 'auto',
      runtime: HASH_A,
      latestRuntime: '',
      version: '1.50.0',
      latestVersion: '1.50.0',
    }),
    { mode: 'native', reason: 'runtime-changed' }
  )
})

test('resolveBetaMode honors explicit modes and blocks incompatible forced ota', () => {
  assert.deepEqual(
    resolveBetaMode({
      requestedMode: 'native',
      runtime: HASH_A,
      latestRuntime: HASH_A,
      version: '1.50.0',
      latestVersion: '1.50.0',
    }),
    { mode: 'native', reason: 'forced' }
  )
  assert.deepEqual(
    resolveBetaMode({
      requestedMode: 'ota',
      runtime: HASH_A,
      latestRuntime: HASH_A,
      version: '1.50.0',
      latestVersion: '1.49.0',
    }),
    { mode: 'ota', reason: 'forced' }
  )
  assert.throws(
    () =>
      resolveBetaMode({
        requestedMode: 'ota',
        runtime: HASH_B,
        latestRuntime: HASH_A,
        version: '1.50.0',
        latestVersion: '1.50.0',
      }),
    /native code differs from the latest TestFlight build/
  )
})

function runDryRun({
  packageVersion,
  localRuntime,
  latestRuntime,
  latestVersion,
  extraArgs = [],
}) {
  const dir = fixture()
  const binDir = path.join(dir, 'bin')
  const tmpDir = path.join(dir, 'tmp')
  fs.mkdirSync(tmpDir, { recursive: true })

  write(
    dir,
    'scripts/build-beta.sh',
    fs.readFileSync(path.join(root, 'scripts/build-beta.sh')),
    0o755
  )
  write(
    dir,
    'scripts/lib/beta-mode.mjs',
    fs.readFileSync(path.join(root, 'scripts/lib/beta-mode.mjs'))
  )
  write(
    dir,
    'scripts/ota-fingerprint.mjs',
    `console.log(${JSON.stringify(localRuntime)})\n`
  )
  write(dir, 'scripts/release-api.sh', '#!/usr/bin/env bash\nexit 0\n', 0o755)
  write(dir, 'scripts/web-host.mjs', 'process.exit(0)\n')
  write(
    dir,
    'config/web-environments.json',
    JSON.stringify({ beta: { helpManifest: 'https://example.invalid/m.json' } })
  )
  write(dir, 'package.json', JSON.stringify({ version: packageVersion }))
  write(dir, '.gitignore', '.env.beta\nbin/\ntmp/\n')

  for (const args of [
    ['init', '-q'],
    ['config', 'user.name', 'Test'],
    ['config', 'user.email', 'test@example.com'],
    ['add', '.'],
    ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'chore: bump version'],
  ]) {
    const gitRes = spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
    assert.equal(gitRes.status, 0, gitRes.stderr)
  }

  write(dir, '.env.beta', 'EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY=appl_test\n')

  const ascLog = path.join(tmpDir, 'asc-calls.log')
  write(dir, 'bin/pnpm', '#!/usr/bin/env bash\nexit 0\n', 0o755)
  write(dir, 'bin/curl', '#!/usr/bin/env bash\nexit 1\n', 0o755)
  write(
    dir,
    'bin/asc',
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(ascLog)}
if [ "$1" = "builds" ] && [ "$2" = "test-notes" ]; then
  printf '%s\\n' ${JSON.stringify(
    JSON.stringify({
      data: {
        attributes: {
          whatsNew: latestRuntime
            ? `Hot Updater runtime: ${latestRuntime}`
            : '',
        },
      },
    })
  )}
  exit 0
fi
if [ "$1" = "builds" ] && [ "$2" = "pre-release-version" ]; then
  printf '%s\\n' ${JSON.stringify(
    JSON.stringify({
      data: latestVersion
        ? { type: 'preReleaseVersions', attributes: { version: latestVersion } }
        : null,
    })
  )}
  exit 0
fi
exit 1
`,
    0o755
  )

  const result = spawnSync(
    'bash',
    ['scripts/build-beta.sh', '--dry-run', ...extraArgs],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        TMPDIR: tmpDir,
      },
    }
  )

  const ascCalls = fs.existsSync(ascLog)
    ? fs.readFileSync(ascLog, 'utf8').trim().split('\n')
    : []
  return { result, ascCalls }
}

test('build-beta.sh --dry-run picks native when package version bumped past TestFlight', () => {
  const { result, ascCalls } = runDryRun({
    packageVersion: '1.50.0',
    localRuntime: HASH_A,
    latestRuntime: HASH_A,
    latestVersion: '1.49.0',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Mode:\s+native \(version-changed\)/)
  assert.match(
    result.stdout,
    /BETA_RESULT mode=native reason=version-changed .* version=1\.50\.0 .* dry_run=true/
  )
  assert.ok(
    ascCalls.some((line) =>
      line.includes(
        'builds pre-release-version view --app com.leviwilkerson.jwtimebeta --latest --exclude-expired --output json'
      )
    ),
    `expected pre-release-version query, got: ${ascCalls.join('; ')}`
  )
})

test('build-beta.sh --dry-run picks ota when both runtime and version match TestFlight', () => {
  const { result } = runDryRun({
    packageVersion: '1.50.0',
    localRuntime: HASH_A,
    latestRuntime: HASH_A,
    latestVersion: '1.50.0',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Mode:\s+ota \(unchanged\)/)
  assert.match(
    result.stdout,
    /BETA_RESULT mode=ota reason=unchanged .* version=1\.50\.0 .* dry_run=true/
  )
})

test('build-beta.sh --dry-run rejects forced --mode ota when native runtime changed', () => {
  const { result } = runDryRun({
    packageVersion: '1.50.0',
    localRuntime: HASH_B,
    latestRuntime: HASH_A,
    latestVersion: '1.50.0',
    extraArgs: ['--mode', 'ota'],
  })
  assert.equal(result.status, 1)
  assert.match(
    result.stderr,
    /native code differs from the latest TestFlight build/
  )
})
