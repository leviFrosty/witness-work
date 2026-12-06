import { pathToFileURL } from 'node:url'

const RUNTIME_PATTERN = /Hot Updater runtime: ([0-9a-f]{40})/

export function parseLatestRuntime(jsonText) {
  if (!jsonText || typeof jsonText !== 'string') return ''
  try {
    const match = JSON.stringify(JSON.parse(jsonText)).match(RUNTIME_PATTERN)
    return match ? match[1] : ''
  } catch {
    return ''
  }
}

export function parseLatestVersion(jsonText) {
  if (!jsonText || typeof jsonText !== 'string') return ''
  try {
    const parsed = JSON.parse(jsonText)
    const raw =
      parsed?.data?.attributes?.version ??
      parsed?.attributes?.version ??
      parsed?.version
    return typeof raw === 'string' ? raw.trim() : ''
  } catch {
    return ''
  }
}

export function resolveBetaMode({
  requestedMode,
  runtime,
  latestRuntime,
  version,
  latestVersion,
}) {
  if (!['auto', 'ota', 'native'].includes(requestedMode)) {
    throw new Error('--mode must be auto, ota or native')
  }
  if (requestedMode === 'native') {
    return { mode: 'native', reason: 'forced' }
  }
  if (requestedMode === 'ota') {
    if (!latestRuntime || runtime !== latestRuntime) {
      throw new Error(
        'native code differs from the latest TestFlight build; an update would not reach it. Use --mode native.'
      )
    }
    return { mode: 'ota', reason: 'forced' }
  }
  if (!latestRuntime || runtime !== latestRuntime) {
    return { mode: 'native', reason: 'runtime-changed' }
  }
  if (!latestVersion || version !== latestVersion) {
    return { mode: 'native', reason: 'version-changed' }
  }
  return { mode: 'ota', reason: 'unchanged' }
}

function readStdin() {
  return new Promise((resolve) => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => {
      data += chunk
    })
    process.stdin.on('end', () => resolve(data))
  })
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'parse-runtime') {
    process.stdout.write(parseLatestRuntime(await readStdin()))
    return
  }
  if (command === 'parse-version') {
    process.stdout.write(parseLatestVersion(await readStdin()))
    return
  }
  if (command === 'resolve') {
    const [requestedMode, runtime, latestRuntime, version, latestVersion] = args
    const result = resolveBetaMode({
      requestedMode,
      runtime,
      latestRuntime,
      version,
      latestVersion,
    })
    process.stdout.write(`${result.mode} ${result.reason}\n`)
    return
  }
  throw new Error(
    'Usage: beta-mode.mjs <parse-runtime|parse-version|resolve ...>'
  )
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    process.stderr.write(`error: ${error.message}\n`)
    process.exit(1)
  })
}
