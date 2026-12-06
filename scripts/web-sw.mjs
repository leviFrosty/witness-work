import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { injectManifest } from 'workbox-build'

export const SW_FILE = 'sw.js'

export const MAX_PRECACHED_BYTES = 16 * 1024 * 1024

const ROOT = fileURLToPath(new URL('../', import.meta.url))

export function entryFiles(directory) {
  const html = fs.readFileSync(path.join(directory, 'index.html'), 'utf8')
  const urls = [
    ...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g),
    ...html.matchAll(/<link[^>]*\shref="(\/_expo\/[^"]+)"/g),
  ].map((match) => match[1])
  return urls.map((url) => url.replace(/^\//, ''))
}

const CHUNK_DIR = '_expo/static/js/web'

const LOCALE_CHUNK = /^[a-z]{2,3}(?:-[A-Z]{2})?-[0-9a-f]{32}\.js$/

const RECORDER_CHUNK = /^module\.full\.no-external-[0-9a-f]{32}\.js$/

const CORE_INTER_FONT =
  /^assets\/node_modules\/@expo-google-fonts\/inter\/Inter_(400Regular|500Medium|600SemiBold|700Bold)\.[0-9a-f]{32}\.ttf$/

const BOOT_CHUNK_EDGES = [
  ['index-', 'startApp-'],
  ['startApp-', 'UnlockedApp-'],
  ['UnlockedApp-', 'AddTimeScreen-'],
  ['UnlockedApp-', 'NoteEditorScreen-'],
]

function walkFiles(directory, prefix = '') {
  if (!fs.existsSync(directory)) return []
  const out = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory())
      out.push(...walkFiles(path.join(directory, entry.name), rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

export function criticalBootAssets(directory) {
  return walkFiles(path.join(directory, 'assets'), 'assets').filter(
    (file) => !file.endsWith('.br') && CORE_INTER_FONT.test(file)
  )
}

export function criticalFontUrls(directory) {
  return criticalBootAssets(directory).map((file) => `/${file}`)
}

const CHUNK_URL_RE = /"(\/_expo\/static\/js\/web\/[A-Za-z0-9._-]+\.js)"/g

export function chunkGroupFor(directory, targetPrefix, importerPrefix) {
  const chunkDir = path.join(directory, CHUNK_DIR)
  if (!fs.existsSync(chunkDir)) return []
  const jsFiles = fs
    .readdirSync(chunkDir)
    .filter((file) => file.endsWith('.js'))
  const existing = new Set(jsFiles.map((file) => `${CHUNK_DIR}/${file}`))
  const targetFile = jsFiles.find((file) => file.startsWith(targetPrefix))
  if (!targetFile) return []
  const targetUrl = `/${CHUNK_DIR}/${targetFile}`
  const found = new Set([`${CHUNK_DIR}/${targetFile}`])
  const arrayRe = new RegExp(
    `\\[(?:"\\/_expo\\/static\\/js\\/web\\/${targetFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"(?:,"\\/_expo\\/static\\/js\\/web\\/[A-Za-z0-9._-]+\\.js")*)\\]`,
    'g'
  )
  const candidates = importerPrefix
    ? jsFiles.filter((file) => file.startsWith(importerPrefix))
    : jsFiles
  for (const file of candidates) {
    const text = fs.readFileSync(path.join(chunkDir, file), 'utf8')
    if (!text.includes(targetUrl)) continue
    for (const [match] of text.matchAll(arrayRe)) {
      for (const [, url] of match.matchAll(CHUNK_URL_RE)) {
        const rel = url.replace(/^\//, '')
        const base = path.basename(rel)
        if (
          existing.has(rel) &&
          !RECORDER_CHUNK.test(base) &&
          !LOCALE_CHUNK.test(base)
        ) {
          found.add(rel)
        }
      }
    }
  }
  return [...found].sort()
}

export function bootPreloads(directory) {
  const entries = new Set(entryFiles(directory).map((file) => `/${file}`))
  const app = chunkGroupFor(directory, 'startApp-', 'index-')
    .map((file) => `/${file}`)
    .filter((url) => !entries.has(url))
  const appSet = new Set(app)
  const unlocked = chunkGroupFor(directory, 'UnlockedApp-', 'startApp-')
    .map((file) => `/${file}`)
    .filter((url) => !entries.has(url) && !appSet.has(url))
  return {
    fonts: criticalFontUrls(directory),
    app,
    unlocked,
  }
}

export function precachePatterns(directory) {
  const entries = entryFiles(directory)
  const bootChunks = BOOT_CHUNK_EDGES.flatMap(([importer, target]) =>
    chunkGroupFor(directory, target, importer)
  )
  const extras = ['favicon.ico', 'launch-splash.js'].filter((file) =>
    fs.existsSync(path.join(directory, file))
  )
  const patterns = new Set([
    'index.html',
    ...extras,
    ...entries,
    ...bootChunks,
    ...criticalBootAssets(directory),
  ])
  return [...patterns].sort()
}

export function onDemandRevision(directory) {
  const hash = createHash('sha256')
  for (const file of fs.readdirSync(directory).sort())
    if (file.endsWith('.wasm'))
      hash.update(file).update(fs.readFileSync(path.join(directory, file)))
  return hash.digest('hex').slice(0, 16)
}

export async function buildServiceWorker(directory) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-sw-'))
  try {
    const bundled = path.join(scratch, 'sw.js')
    await build({
      entryPoints: [path.join(ROOT, 'web/sw/sw.ts')],
      outfile: bundled,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2020',
      minify: true,
      legalComments: 'none',
      define: {
        'process.env.NODE_ENV': '"production"',
        __WW_ON_DEMAND_REVISION__: JSON.stringify(onDemandRevision(directory)),
      },
      logLevel: 'warning',
    })
    const result = await injectManifest({
      swSrc: bundled,
      swDest: path.join(directory, SW_FILE),
      globDirectory: directory,
      globPatterns: precachePatterns(directory),

      globIgnores: ['**/*.map', '**/*.br'],

      dontCacheBustURLsMatching: /[.-][0-9a-f]{32}\.[A-Za-z0-9]+$/,
      maximumFileSizeToCacheInBytes: MAX_PRECACHED_BYTES,

      modifyURLPrefix: { '': '/' },
    })
    if (result.warnings.length > 0)
      throw new Error(`The service worker: ${result.warnings.join('; ')}`)
    if (result.count === 0)
      throw new Error('The service worker precaches nothing')
    return result
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}
