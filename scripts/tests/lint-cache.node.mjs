import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import {
  configHash,
  eslintArgs,
  publishCache,
  remapCache,
  seedCache,
} from '../lint.mjs'

const dirs = []
function tmpDir(prefix = 'ww-lint-cache-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

test('remapCache rewrites both index keys and embedded file paths across worktrees', () => {
  const raw = JSON.stringify([
    {
      '/worktrees/a/src/foo.ts': '1',
      '/worktrees/a/src/bar.ts': '2',
    },
    { hash: 'aaa', results: '3' },
    { hash: 'bbb', results: '4' },
    { filePath: '5' },
    { filePath: '6' },
    '/worktrees/a/src/foo.ts',
    '/worktrees/a/src/bar.ts',
  ])
  const remapped = JSON.parse(remapCache(raw, '/worktrees/a', '/worktrees/b'))
  assert.deepEqual(Object.keys(remapped[0]).sort(), [
    '/worktrees/b/src/bar.ts',
    '/worktrees/b/src/foo.ts',
  ])
  assert.equal(remapped[5], '/worktrees/b/src/foo.ts')
  assert.equal(remapped[6], '/worktrees/b/src/bar.ts')
})

test('publishCache and seedCache share a baseline across fresh worktrees', () => {
  const cacheDir = tmpDir('ww-shared-')
  const wtA = tmpDir('ww-a-')
  const wtB = tmpDir('ww-b-')
  const cacheA = path.join(wtA, '.cache/.eslintcache')
  const cacheB = path.join(wtB, '.cache/.eslintcache')
  fs.mkdirSync(path.dirname(cacheA), { recursive: true })
  const raw = JSON.stringify([
    { [path.join(wtA, 'src/a.ts')]: '1' },
    { hash: '123', results: '2' },
    { filePath: '3' },
    path.join(wtA, 'src/a.ts'),
  ])
  fs.writeFileSync(cacheA, raw)

  assert.equal(
    publishCache({ root: wtA, localCache: cacheA, cacheDir, hash: 'deadbeef' }),
    true
  )
  assert.equal(
    seedCache({ root: wtB, localCache: cacheB, cacheDir, hash: 'deadbeef' }),
    true
  )
  const seeded = JSON.parse(fs.readFileSync(cacheB, 'utf8'))
  assert.equal(seeded[0][path.join(wtB, 'src/a.ts')], '1')
  assert.equal(seeded[3], path.join(wtB, 'src/a.ts'))

  assert.equal(
    seedCache({ root: wtB, localCache: cacheB, cacheDir, hash: 'deadbeef' }),
    false
  )
})

test('configHash changes when eslint config or plugin versions change', () => {
  const repo = tmpDir('ww-cfg-')
  fs.writeFileSync(path.join(repo, 'eslint.config.mjs'), 'export default []\n')
  fs.writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ devDependencies: { eslint: '10.6.0' } })
  )
  const first = configHash(repo)
  fs.writeFileSync(
    path.join(repo, 'eslint.config.mjs'),
    'export default [{}]\n'
  )
  const second = configHash(repo)
  assert.notEqual(first, second)
  fs.writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ devDependencies: { eslint: '10.7.0' } })
  )
  assert.notEqual(configHash(repo), second)
})

test('eslintArgs defaults to linting the repo with content cache strategy', () => {
  assert.deepEqual(eslintArgs(), [
    '.',
    '--cache',
    '--cache-location',
    '.cache/.eslintcache',
    '--cache-strategy',
    'content',
  ])
  assert.deepEqual(eslintArgs(['src/foo.ts']), [
    '--cache',
    '--cache-location',
    '.cache/.eslintcache',
    '--cache-strategy',
    'content',
    'src/foo.ts',
  ])
})
