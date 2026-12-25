import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  changedFilesAgainstBase,
  hasValidStamp,
  recordStamp,
  requiredChecks,
  worktreeFingerprint,
} from './lib/check-stamp.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
const CHECKS = ['deps', 'lint', 'testFinal']

function runPnpm(script, cwd) {
  const result = spawnSync('pnpm', ['run', script], {
    cwd,
    stdio: 'inherit',
    env: process.env,
  })
  if (result.error) throw result.error
  if (result.signal) process.kill(process.pid, result.signal)
  return result.status ?? 1
}

function main() {
  const skipCache = process.env.WW_SKIP_CHECK_CACHE === '1'
  const fingerprint = skipCache ? null : worktreeFingerprint(ROOT)
  const changed = skipCache ? null : changedFilesAgainstBase(ROOT)
  const need = requiredChecks(changed)

  for (const name of CHECKS) {
    if (!need[name]) {
      console.error(`[pre-push] skipping ${name} (no affected files changed)`)
      continue
    }
    if (fingerprint && hasValidStamp(name, { root: ROOT, fingerprint })) {
      console.error(
        `[pre-push] skipping ${name} (already passed for this tree)`
      )
      continue
    }
    const status = runPnpm(name, ROOT)
    if (status !== 0) {
      process.exitCode = status
      return
    }
    if (fingerprint && worktreeFingerprint(ROOT) === fingerprint) {
      recordStamp(name, { root: ROOT, fingerprint })
    }
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main()
}
