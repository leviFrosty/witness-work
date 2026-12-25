import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '')
const EXTENSIONS = [
  '.ts',
  '.tsx',
  '.native.ts',
  '.native.tsx',
  '.ios.ts',
  '.ios.tsx',
  '.web.ts',
  '.web.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]

const STATIC_IMPORT =
  /(?:^|\n)\s*import\s+(?:(type)\s+)?(?:['"]([^'"]+)['"]|([^;'"=()\n]*(?:\{[^}]*\}[^;'"=()\n]*)?)\s+from\s+['"]([^'"]+)['"])/g
const STATIC_REEXPORT =
  /(?:^|\n)\s*export\s+(?:(type)\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g

function isAllTypeClause(clause) {
  const trimmed = clause.trim()
  if (!trimmed) return false
  if (/^type\b/.test(trimmed)) return true
  const braceMatch = trimmed.match(/^\{([\s\S]*)\}$/)
  if (!braceMatch) return false
  const parts = braceMatch[1]
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  return parts.length > 0 && parts.every((p) => /^type\s+/.test(p))
}

export function extractValueImports(source) {
  const specs = []
  let match
  STATIC_IMPORT.lastIndex = 0
  while ((match = STATIC_IMPORT.exec(source)) !== null) {
    if (match[1]) continue
    const sideEffect = match[2]
    if (sideEffect) {
      specs.push(sideEffect)
      continue
    }
    const clause = match[3] ?? ''
    const spec = match[4]
    if (!spec || isAllTypeClause(clause)) continue
    specs.push(spec)
  }
  STATIC_REEXPORT.lastIndex = 0
  while ((match = STATIC_REEXPORT.exec(source)) !== null) {
    if (match[1]) continue
    const clause = match[2] ?? ''
    const spec = match[3]
    if (!spec || isAllTypeClause(clause)) continue
    specs.push(spec)
  }
  return specs
}

function createResolver(root, aliasPrefix = '@/', aliasTarget = 'src/') {
  const cache = new Map()
  const dirCache = new Map()

  const exists = (file) => {
    const dir = path.dirname(file)
    let entries = dirCache.get(dir)
    if (entries === undefined) {
      try {
        entries = new Set(fs.readdirSync(dir))
      } catch {
        entries = null
      }
      dirCache.set(dir, entries)
    }
    return entries ? entries.has(path.basename(file)) : false
  }

  return (fromFile, specifier) => {
    let base
    if (specifier.startsWith(aliasPrefix)) {
      base = path.join(root, aliasTarget, specifier.slice(aliasPrefix.length))
    } else if (specifier.startsWith('.')) {
      base = path.resolve(path.dirname(fromFile), specifier)
    } else {
      return null
    }
    if (cache.has(base)) return cache.get(base)
    let resolved = null
    if (exists(base) && EXTENSIONS.some((ext) => base.endsWith(ext))) {
      resolved = base
    }
    if (!resolved) {
      for (const ext of EXTENSIONS) {
        const candidate = base + ext
        if (exists(candidate)) {
          resolved = candidate
          break
        }
      }
    }
    if (!resolved) {
      for (const ext of EXTENSIONS) {
        const candidate = path.join(base, `index${ext}`)
        if (exists(candidate)) {
          resolved = candidate
          break
        }
      }
    }
    cache.set(base, resolved)
    return resolved
  }
}

export function findCircularDependencies(
  entryFile,
  { root = ROOT, aliasPrefix = '@/', aliasTarget = 'src/' } = {}
) {
  const entry = path.resolve(root, entryFile)
  const resolve = createResolver(root, aliasPrefix, aliasTarget)
  const graph = new Map()
  const queue = [entry]
  const seen = new Set()

  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')
    const deps = []
    for (const spec of extractValueImports(source)) {
      const target = resolve(file, spec)
      if (!target || target === file) continue
      deps.push(target)
      if (!seen.has(target)) queue.push(target)
    }
    graph.set(file, [...new Set(deps)])
  }

  const visited = new Set()
  const inStack = new Map()
  const stack = []
  const cycles = []
  const cycleKeys = new Set()

  const dfs = (node) => {
    visited.add(node)
    inStack.set(node, stack.length)
    stack.push(node)
    for (const next of graph.get(node) ?? []) {
      if (inStack.has(next)) {
        const cycle = stack
          .slice(inStack.get(next))
          .map((f) => path.relative(root, f).split(path.sep).join('/'))
        const minIdx = cycle.reduce(
          (best, cur, idx) => (cur < cycle[best] ? idx : best),
          0
        )
        const canonical = [...cycle.slice(minIdx), ...cycle.slice(0, minIdx)]
        const key = canonical.join(' -> ')
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key)
          cycles.push(canonical)
        }
      } else if (!visited.has(next)) {
        dfs(next)
      }
    }
    stack.pop()
    inStack.delete(node)
  }

  dfs(entry)
  return { files: graph.size, cycles }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const entry = process.argv[2] || 'src/app/App.tsx'
  const started = performance.now()
  const { files, cycles } = findCircularDependencies(entry)
  const elapsed = ((performance.now() - started) / 1000).toFixed(2)
  if (cycles.length === 0) {
    console.log(
      `Processed ${files} files (${elapsed}s)\n✔ No circular dependency found!`
    )
  } else {
    console.error(
      `Processed ${files} files (${elapsed}s)\n✖ Found ${cycles.length} circular dependenc${cycles.length === 1 ? 'y' : 'ies'}:\n`
    )
    cycles.forEach((cycle, i) => {
      console.error(`${i + 1}) ${cycle.join(' > ')}`)
    })
    process.exitCode = 1
  }
}
