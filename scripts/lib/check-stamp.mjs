import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(
  /\/$/,
  ''
)
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60_000
const DEPS_RELEVANT =
  /^(?:src\/|tsconfig\.json$|package\.json$|pnpm-lock\.yaml$)/
const TEST_SKIPPABLE = /^(?:docs\/|\.github\/|services\/|e2e\/|[^/]+\.md$)/

function git(root, args) {
  return spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
}

export function stampPath(root = ROOT) {
  return path.join(root, '.cache/check-stamps.json')
}

export function worktreeFingerprint(root = ROOT) {
  const tree = git(root, ['rev-parse', 'HEAD^{tree}'])
  if (tree.status !== 0) return null
  const headTree = tree.stdout.trim()
  const status = git(root, ['status', '--porcelain=v1', '-z'])
  if (status.status !== 0) return null
  if (!status.stdout) return `tree:${headTree}`

  const hash = crypto.createHash('sha256')
  hash.update(`head:${headTree}\0`)
  const diff = git(root, ['diff', 'HEAD', '--binary'])
  if (diff.status !== 0) return null
  hash.update(diff.stdout)
  const untracked = git(root, ['ls-files', '-o', '--exclude-standard', '-z'])
  if (untracked.status !== 0) return null
  for (const rel of untracked.stdout.split('\0').filter(Boolean).sort()) {
    hash.update(`untracked:${rel}\0`)
    try {
      hash.update(fs.readFileSync(path.join(root, rel)))
    } catch {}
    hash.update('\0')
  }
  return `dirty:${hash.digest('hex')}`
}

function readStamps(root) {
  try {
    const parsed = JSON.parse(fs.readFileSync(stampPath(root), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function hasValidStamp(
  name,
  {
    root = ROOT,
    fingerprint = worktreeFingerprint(root),
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    now = Date.now(),
  } = {}
) {
  if (!fingerprint) return false
  const entry = readStamps(root)[name]
  if (!entry || entry.fingerprint !== fingerprint) return false
  return typeof entry.passedAt === 'number' && now - entry.passedAt <= maxAgeMs
}

export function recordStamp(
  name,
  {
    root = ROOT,
    fingerprint = worktreeFingerprint(root),
    now = Date.now(),
  } = {}
) {
  if (!fingerprint) return false
  const file = stampPath(root)
  const next = { ...readStamps(root), [name]: { fingerprint, passedAt: now } }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`)
  fs.renameSync(tmp, file)
  return true
}

export function changedFilesAgainstBase(root = ROOT) {
  for (const ref of ['origin/main', 'main']) {
    const base = git(root, ['merge-base', ref, 'HEAD'])
    if (base.status !== 0) continue
    const sha = base.stdout.trim()
    if (!sha) continue
    const diff = git(root, ['diff', '--name-only', `${sha}..HEAD`])
    if (diff.status !== 0) continue
    return diff.stdout.split('\n').filter(Boolean)
  }
  return null
}

export function requiredChecks(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return { deps: true, lint: true, testFinal: true }
  }
  const deps = changedFiles.some((file) => DEPS_RELEVANT.test(file))
  const testFinal = !changedFiles.every((file) => TEST_SKIPPABLE.test(file))
  return { deps, lint: true, testFinal }
}

export function stampNameForJob(cls, argv) {
  if (!Array.isArray(argv) || argv.length === 0) return null
  if (
    cls === 'test' &&
    argv.length === 2 &&
    argv[0] === 'vitest' &&
    argv[1] === 'run'
  ) {
    return 'testFinal'
  }
  if (cls === 'lint') {
    if (argv[0] === 'eslint' && argv[1] === '.') return 'lint'
    if (
      argv[0] === 'node' &&
      argv[1] === 'scripts/lint.mjs' &&
      argv.length === 2
    ) {
      return 'lint'
    }
  }
  return null
}
