const nodeCrypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

const baseTransformer = require('@expo/metro-config/build/transform-worker/transform-worker')

const LOCALES_PREFIX = `src${path.sep}locales${path.sep}`
const DEFAULT_LOCALE_FILE = `${LOCALES_PREFIX}en-US.json`

function isCompressibleLocale(filename, platform) {
  if (platform === 'web') return false
  if (!filename.endsWith('.json')) return false
  const normalized = filename.replace(/^[./\\]+/, '')
  return (
    normalized.startsWith(LOCALES_PREFIX) && normalized !== DEFAULT_LOCALE_FILE
  )
}

function packLocaleJson(data) {
  const minified = JSON.stringify(JSON.parse(data.toString('utf8')))
  const deflated = zlib
    .deflateRawSync(Buffer.from(minified, 'utf8'), { level: 9 })
    .toString('base64url')
  return Buffer.from(JSON.stringify({ __wwDeflate: deflated }), 'utf8')
}

async function transform(config, projectRoot, filename, data, options) {
  const payload = isCompressibleLocale(filename, options?.platform)
    ? packLocaleJson(data)
    : data
  return baseTransformer.transform(
    config,
    projectRoot,
    filename,
    payload,
    options
  )
}

function getCacheKey(config, opts) {
  const baseKey = baseTransformer.getCacheKey(config, opts)
  return nodeCrypto
    .createHash('sha1')
    .update(baseKey)
    .update(fs.readFileSync(__filename))
    .digest('hex')
}

module.exports = {
  ...baseTransformer,
  transform,
  getCacheKey,
  isCompressibleLocale,
  packLocaleJson,
}
