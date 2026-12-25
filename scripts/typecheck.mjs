import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
const TSC = path.join(ROOT, 'node_modules/typescript-go/bin/tsc')
const PROJECTS = [
  './tsconfig.json',
  './web/host/tsconfig.json',
  './web/maps-frame/tsconfig.json',
  './web/sw/tsconfig.json',
  './web/verify-frame/tsconfig.json',
]

function runProject(project) {
  return new Promise((resolve) => {
    const child = spawn(TSC, ['-p', project], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => {
      out += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      err += chunk.toString()
    })
    child.on('error', (error) => {
      resolve({ project, status: 1, out, err: error.message })
    })
    child.on('exit', (code, signal) => {
      resolve({ project, status: code ?? (signal ? 1 : 0), out, err })
    })
  })
}

const results = await Promise.all(PROJECTS.map(runProject))
for (const result of results) {
  if (result.out) process.stdout.write(result.out)
  if (result.err) process.stderr.write(result.err)
}
const failed = results.find((result) => result.status !== 0)
if (failed) process.exitCode = failed.status
