import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import {
  buildEslintArgs,
  saveSharedCache,
  seedCacheFromShared,
  sharedCachePath,
} from '../lint.mjs'

const dirs = []
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-lint-cache-'))
  dirs.push(dir)
  return dir
}

test('sharedCachePath disables sharing in CI or when opted out', () => {
  assert.equal(sharedCachePath({ CI: 'true' }), null)
  assert.equal(sharedCachePath({ WW_ESLINT_SHARED_CACHE: '0' }), null)
  assert.equal(
    sharedCachePath({ WW_VERIFY_HOME: '/tmp/wwv' }),
    '/tmp/wwv/cache/eslintcache.v1.json'
  )
})

test('saveSharedCache and seedCacheFromShared rewrite the worktree root cleanly', () => {
  const dir = tempDir()
  const shared = path.join(dir, 'shared/eslintcache.v1.json')
  const rootA = '/worktrees/wt-a'
  const rootB = '/worktrees/wt-b'
  const localA = path.join(dir, 'a/.eslintcache')
  const localB = path.join(dir, 'b/.eslintcache')
  fs.mkdirSync(path.dirname(localA), { recursive: true })
  fs.writeFileSync(
    localA,
    JSON.stringify([
      { [`${rootA}/src/app.ts`]: '1' },
      { filePath: `${rootA}/src/app.ts` },
    ])
  )

  assert.equal(saveSharedCache(localA, shared, rootA), true)
  const stored = fs.readFileSync(shared, 'utf8')
  assert.equal(stored.includes(rootA), false)
  assert.equal(stored.includes('__WW_ESLINT_ROOT__'), true)

  assert.equal(seedCacheFromShared(localB, shared, rootB), true)
  const seeded = JSON.parse(fs.readFileSync(localB, 'utf8'))
  assert.equal(seeded[0][`${rootB}/src/app.ts`], '1')
  assert.equal(seeded[1].filePath, `${rootB}/src/app.ts`)

  fs.writeFileSync(localB, 'keep-existing')
  assert.equal(seedCacheFromShared(localB, shared, rootB), false)
  assert.equal(fs.readFileSync(localB, 'utf8'), 'keep-existing')
})

test('buildEslintArgs uses concurrency only when cold', () => {
  const cold = buildEslintArgs([], {
    hasCache: false,
    localCache: '.cache/.eslintcache',
  })
  assert.ok(cold.includes('--concurrency'))
  assert.ok(cold.includes('auto'))
  assert.ok(cold.includes('--cache-strategy'))
  assert.ok(cold.includes('content'))

  const warm = buildEslintArgs([], {
    hasCache: true,
    localCache: '.cache/.eslintcache',
  })
  assert.equal(warm.includes('--concurrency'), false)
  assert.ok(warm.includes('--cache'))
})
