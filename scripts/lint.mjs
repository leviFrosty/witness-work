import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
const CONFIG_FILES = [
  'eslint.config.mjs',
  'eslint-rules/witnesswork.mjs',
  'scripts/lib/source-comments.mjs',
  'tsconfig.json',
]
const KEEP_BASELINES = 3
const PUBLISH_MIN_AGE_MS = 10 * 60_000

export function sharedCacheDir(env = process.env) {
  const home = env.WW_VERIFY_HOME || path.join(os.homedir(), '.ww-verify')
  return path.join(home, 'eslint-cache')
}

export function configHash(root = ROOT) {
  const hash = crypto.createHash('sha256')
  for (const rel of CONFIG_FILES) {
    hash.update(`${rel}\0`)
    try {
      hash.update(fs.readFileSync(path.join(root, rel)))
    } catch {}
  }
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, 'package.json'), 'utf8')
    )
    const deps = Object.entries(pkg.devDependencies ?? {})
      .filter(([name]) => /eslint|typescript|react-compiler/.test(name))
      .sort(([a], [b]) => a.localeCompare(b))
    hash.update(JSON.stringify(deps))
  } catch {}
  return hash.digest('hex').slice(0, 16)
}

export function remapCache(rawJson, fromRoot, toRoot) {
  const parsed = JSON.parse(rawJson)
  if (!Array.isArray(parsed) || !parsed.length || typeof parsed[0] !== 'object')
    return null
  const from = fromRoot.replace(/\/$/, '')
  const to = toRoot.replace(/\/$/, '')
  if (from === to) return rawJson
  const prefix = `${from}${path.sep}`
  const rewrite = (value) =>
    typeof value === 'string' && value.startsWith(prefix)
      ? `${to}${value.slice(from.length)}`
      : value
  const nextIndex = {}
  for (const [key, ref] of Object.entries(parsed[0]))
    nextIndex[rewrite(key)] = ref
  const next = parsed.map((entry, idx) =>
    idx === 0 ? nextIndex : rewrite(entry)
  )
  return JSON.stringify(next)
}

function writeAtomic(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, contents)
  fs.renameSync(tmp, file)
}

export function seedCache({
  root = ROOT,
  localCache = path.join(root, '.cache/.eslintcache'),
  cacheDir = sharedCacheDir(),
  hash = configHash(root),
} = {}) {
  if (fs.existsSync(localCache)) return false
  const baselineFile = path.join(cacheDir, `baseline-${hash}.json`)
  if (!fs.existsSync(baselineFile)) return false
  try {
    const payload = JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
    if (!payload?.root || typeof payload?.cache !== 'string') return false
    const remapped = remapCache(payload.cache, payload.root, root)
    if (!remapped) return false
    writeAtomic(localCache, remapped)
    return true
  } catch {
    return false
  }
}

export function publishCache({
  root = ROOT,
  localCache = path.join(root, '.cache/.eslintcache'),
  cacheDir = sharedCacheDir(),
  hash = configHash(root),
  now = Date.now(),
  minAgeMs = PUBLISH_MIN_AGE_MS,
} = {}) {
  if (!fs.existsSync(localCache)) return false
  const baselineFile = path.join(cacheDir, `baseline-${hash}.json`)
  try {
    const stat = fs.statSync(baselineFile)
    if (now - stat.mtimeMs < minAgeMs) return false
  } catch {}
  try {
    const cache = fs.readFileSync(localCache, 'utf8')
    writeAtomic(
      baselineFile,
      JSON.stringify({ root, hash, updatedAt: now, cache })
    )
    const entries = fs
      .readdirSync(cacheDir)
      .filter((name) => /^baseline-[0-9a-f]+\.json$/.test(name))
      .map((name) => {
        const full = path.join(cacheDir, name)
        return { full, mtimeMs: fs.statSync(full).mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const stale of entries.slice(KEEP_BASELINES))
      fs.rmSync(stale.full, { force: true })
    return true
  } catch {
    return false
  }
}

export function eslintArgs(
  extraArgs = [],
  { localCache = '.cache/.eslintcache' } = {}
) {
  const hasTargets = extraArgs.some((arg) => !arg.startsWith('-'))
  return [
    ...(hasTargets ? [] : ['.']),
    '--cache',
    '--cache-location',
    localCache,
    '--cache-strategy',
    'content',
    ...extraArgs,
  ]
}

function main() {
  const extraArgs = process.argv.slice(2)
  const localCache = path.join(ROOT, '.cache/.eslintcache')
  const share = !process.env.CI && process.env.WW_ESLINT_SHARED_CACHE !== '0'
  const hash = share ? configHash(ROOT) : null
  if (share && hash) seedCache({ root: ROOT, localCache, hash })
  const bin = path.join(
    ROOT,
    'node_modules/.bin',
    process.platform === 'win32' ? 'eslint.cmd' : 'eslint'
  )
  const result = spawnSync(
    bin,
    eslintArgs(extraArgs, { localCache: '.cache/.eslintcache' }),
    { cwd: ROOT, stdio: 'inherit', env: process.env }
  )
  if (result.error) throw result.error
  if (result.signal) process.kill(process.pid, result.signal)
  const status = result.status ?? 1
  if (status === 0 && share && hash && extraArgs.length === 0)
    publishCache({ root: ROOT, localCache, hash })
  process.exitCode = status
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main()
}
