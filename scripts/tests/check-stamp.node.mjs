import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import {
  hasValidStamp,
  recordStamp,
  requiredChecks,
  stampNameForJob,
  worktreeFingerprint,
} from '../lib/check-stamp.mjs'

const dirs = []
function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-check-stamp-'))
  dirs.push(dir)
  const git = (...args) => spawnSync('git', args, { cwd: dir })
  git('init', '-q')
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1\n')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
  return dir
}
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

test('worktreeFingerprint is stable on clean trees and changes on edits or untracked files', () => {
  const repo = makeRepo()
  const clean = worktreeFingerprint(repo)
  assert.match(clean, /^tree:[0-9a-f]{40}$/)
  assert.equal(worktreeFingerprint(repo), clean)

  fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2\n')
  const dirty = worktreeFingerprint(repo)
  assert.match(dirty, /^dirty:[0-9a-f]{64}$/)
  assert.notEqual(dirty, clean)

  fs.writeFileSync(path.join(repo, 'b.ts'), 'export const b = 1\n')
  const withUntracked = worktreeFingerprint(repo)
  assert.notEqual(withUntracked, dirty)
})

test('recordStamp and hasValidStamp invalidate on tree change or expiry', () => {
  const repo = makeRepo()
  const fp = worktreeFingerprint(repo)
  assert.equal(
    hasValidStamp('testFinal', { root: repo, fingerprint: fp }),
    false
  )
  assert.equal(
    recordStamp('testFinal', { root: repo, fingerprint: fp, now: 1000 }),
    true
  )
  assert.equal(
    recordStamp('lint', { root: repo, fingerprint: fp, now: 1200 }),
    true
  )
  assert.equal(
    hasValidStamp('testFinal', { root: repo, fingerprint: fp, now: 2000 }),
    true
  )
  assert.equal(
    hasValidStamp('lint', { root: repo, fingerprint: fp, now: 2000 }),
    true
  )
  assert.equal(
    hasValidStamp('testFinal', {
      root: repo,
      fingerprint: fp,
      maxAgeMs: 500,
      now: 2000,
    }),
    false
  )
  fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 3\n')
  assert.equal(hasValidStamp('testFinal', { root: repo, now: 2000 }), false)
})

test('requiredChecks skips deps and testFinal only for provably unaffected paths', () => {
  assert.deepEqual(requiredChecks(null), {
    deps: true,
    lint: true,
    testFinal: true,
  })
  assert.deepEqual(requiredChecks([]), {
    deps: true,
    lint: true,
    testFinal: true,
  })
  assert.deepEqual(
    requiredChecks(['docs/build.md', '.github/workflows/tests.yml']),
    {
      deps: false,
      lint: true,
      testFinal: false,
    }
  )
  assert.deepEqual(
    requiredChecks(['services/api/src/index.ts', 'e2e/web/fixtures.ts']),
    {
      deps: false,
      lint: true,
      testFinal: false,
    }
  )
  assert.deepEqual(requiredChecks(['scripts/lint.mjs']), {
    deps: false,
    lint: true,
    testFinal: true,
  })
  assert.deepEqual(requiredChecks(['src/app/App.tsx']), {
    deps: true,
    lint: true,
    testFinal: true,
  })
})

test('stampNameForJob recognizes only full-suite lint and testFinal invocations', () => {
  assert.equal(stampNameForJob('test', ['vitest', 'run']), 'testFinal')
  assert.equal(
    stampNameForJob('test', ['vitest', 'run', 'src/a.test.ts']),
    null
  )
  assert.equal(stampNameForJob('lint', ['eslint', '.', '--cache']), 'lint')
  assert.equal(stampNameForJob('lint', ['eslint', 'src/a.ts']), null)
  assert.equal(stampNameForJob('lint', ['node', 'scripts/lint.mjs']), 'lint')
  assert.equal(
    stampNameForJob('typecheck', ['pnpm', 'run', 'typecheck:run']),
    null
  )
})
