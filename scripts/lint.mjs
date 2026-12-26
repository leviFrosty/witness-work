import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
const LOCAL_CACHE = path.join(ROOT, '.cache/.eslintcache')
const ROOT_TOKEN = '__WW_ESLINT_ROOT__'

export function sharedCachePath(env = process.env) {
  if (env.CI || env.WW_ESLINT_SHARED_CACHE === '0') return null
  const home = env.WW_VERIFY_HOME || path.join(os.homedir(), '.ww-verify')
  return path.join(home, 'cache', 'eslintcache.v1.json')
}

export function seedCacheFromShared(localCache, sharedCache, root = ROOT) {
  if (!sharedCache || fs.existsSync(localCache) || !fs.existsSync(sharedCache))
    return false
  try {
    const raw = fs.readFileSync(sharedCache, 'utf8')
    if (!raw.includes(ROOT_TOKEN)) return false
    const rewritten = raw.replaceAll(ROOT_TOKEN, root)
    fs.mkdirSync(path.dirname(localCache), { recursive: true })
    const tmp = `${localCache}.${process.pid}.tmp`
    fs.writeFileSync(tmp, rewritten)
    fs.renameSync(tmp, localCache)
    return true
  } catch {
    return false
  }
}

export function saveSharedCache(localCache, sharedCache, root = ROOT) {
  if (!sharedCache || !fs.existsSync(localCache)) return false
  try {
    const raw = fs.readFileSync(localCache, 'utf8')
    if (!raw.includes(root)) return false
    const normalized = raw.replaceAll(root, ROOT_TOKEN)
    fs.mkdirSync(path.dirname(sharedCache), { recursive: true })
    const tmp = `${sharedCache}.${process.pid}.tmp`
    fs.writeFileSync(tmp, normalized)
    fs.renameSync(tmp, sharedCache)
    return true
  } catch {
    return false
  }
}

export function buildEslintArgs(userArgs, { hasCache, localCache }) {
  const targets = userArgs.length ? userArgs : ['.']
  const hasFlag = (name) =>
    userArgs.some((arg) => arg === name || arg.startsWith(`${name}=`))
  return [
    ...targets,
    ...(hasFlag('--concurrency') || hasCache ? [] : ['--concurrency', 'auto']),
    ...(hasFlag('--no-cache') || hasFlag('--cache') ? [] : ['--cache']),
    ...(hasFlag('--no-cache') || hasFlag('--cache-strategy')
      ? []
      : ['--cache-strategy', 'content']),
    ...(hasFlag('--no-cache') || hasFlag('--cache-location')
      ? []
      : ['--cache-location', localCache]),
  ]
}

export function runLint(userArgs = process.argv.slice(2), env = process.env) {
  const shared = sharedCachePath(env)
  const fullRepo = userArgs.length === 0
  if (fullRepo) seedCacheFromShared(LOCAL_CACHE, shared, ROOT)
  const hasCache = fs.existsSync(LOCAL_CACHE)
  const eslintBin = path.join(ROOT, 'node_modules/.bin/eslint')
  const args = buildEslintArgs(userArgs, {
    hasCache,
    localCache: '.cache/.eslintcache',
  })
  const result = spawnSync(eslintBin, args, {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  })
  if (result.status === 0 && fullRepo)
    saveSharedCache(LOCAL_CACHE, shared, ROOT)
  return result.status ?? 1
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = runLint()
}
