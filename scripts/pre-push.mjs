import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  changedFilesAgainstBase,
  hasValidStamp,
  recordStamp,
  requiredChecks,
  worktreeFingerprint,
} from './lib/check-stamp.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')

function runTask(name, command, args) {
  const started = performance.now()
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      output += chunk.toString()
    })
    child.on('error', (error) => {
      resolve({
        name,
        status: 1,
        seconds: (performance.now() - started) / 1000,
        output: error.message,
        skipped: null,
      })
    })
    child.on('exit', (code, signal) => {
      resolve({
        name,
        status: code ?? (signal ? 1 : 0),
        seconds: (performance.now() - started) / 1000,
        output,
        skipped: null,
      })
    })
  })
}

const tasks = [
  ['deps', 'pnpm', ['run', 'deps']],
  ['lint', 'pnpm', ['run', 'lint']],
  ['testFinal', 'pnpm', ['run', 'testFinal']],
]

const skipCache = process.env.WW_SKIP_CHECK_CACHE === '1'
const fingerprint = skipCache ? null : worktreeFingerprint(ROOT)
const changed = skipCache ? null : changedFilesAgainstBase(ROOT)
const need = requiredChecks(changed)

const started = performance.now()
const results = await Promise.all(
  tasks.map(([name, cmd, args]) => {
    if (!need[name]) {
      return Promise.resolve({
        name,
        status: 0,
        seconds: 0,
        output: '',
        skipped: 'unaffected',
      })
    }
    if (fingerprint && hasValidStamp(name, { root: ROOT, fingerprint })) {
      return Promise.resolve({
        name,
        status: 0,
        seconds: 0,
        output: '',
        skipped: 'cached',
      })
    }
    return runTask(name, cmd, args)
  })
)

if (fingerprint && worktreeFingerprint(ROOT) === fingerprint) {
  for (const r of results) {
    if (r.status === 0 && !r.skipped) {
      try {
        recordStamp(r.name, { root: ROOT, fingerprint })
      } catch {}
    }
  }
}

const failed = results.filter((r) => r.status !== 0)
const summary = results
  .map((r) =>
    r.skipped
      ? `⏭ ${r.name} (${r.skipped})`
      : `${r.status === 0 ? '✔' : '✖'} ${r.name} (${r.seconds.toFixed(1)}s)`
  )
  .join('  ')
console.log(
  `pre-push (${((performance.now() - started) / 1000).toFixed(1)}s): ${summary}`
)

for (const failure of failed) {
  console.error(`\n--- ${failure.name} failed (exit ${failure.status}) ---`)
  if (failure.output.trim()) console.error(failure.output.trim())
}
if (failed.length) process.exitCode = failed[0].status
