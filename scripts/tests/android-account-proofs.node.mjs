import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MODULE = 'modules/android-account-proofs'
const MAIN_SOURCES = join(MODULE, 'android/src/main/java')
const CANONICAL_VECTORS_PATH = 'shared/pq/interopVectors.json'

const read = (path) => readFileSync(path, 'utf8')

const walkFiles = (directory, suffix) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return walkFiles(path, suffix)
    return entry.name.endsWith(suffix) ? [path] : []
  })

const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const kotlin = walkFiles(MAIN_SOURCES, '.kt').map((path) => ({
  path,
  code: stripComments(read(path)),
}))
const allKotlin = kotlin.map(({ code }) => code).join('\n')

test('module config is strictly Android-only', () => {
  const config = JSON.parse(read(join(MODULE, 'expo-module.config.json')))
  assert.deepEqual(config.platforms, ['android'])
  assert.equal(config.apple, undefined)
  assert.equal(config.ios, undefined)
  assert.deepEqual(config.android?.modules, [
    'expo.modules.androidaccountproofs.AndroidAccountProofsModule',
  ])
})

test('build.gradle pins exact Bouncy Castle version and uses canonical shared interop fixtures', () => {
  const gradle = stripComments(read(join(MODULE, 'android/build.gradle')))
  assert.match(
    gradle,
    /implementation\s+['"]org\.bouncycastle:bcprov-jdk18on:1\.87['"]/
  )
  assert.doesNotMatch(gradle, /\+['"]/)
  assert.match(gradle, /consumerProguardFiles\s+['"]consumer-rules\.pro['"]/)
  assert.match(gradle, /srcDir\s+['"]\.\.\/\.\.\/\.\.\/shared\/pq['"]/)
  assert.match(gradle, /include\s+['"]interopVectors\.json['"]/)
  assert.equal(
    existsSync(join(MODULE, 'android/src/test/resources/interopVectors.json')),
    false
  )
})

test('module constants match canonical shared/pq/interopVectors.json fixture contract', () => {
  const vectorsDoc = JSON.parse(read(CANONICAL_VECTORS_PATH))
  const tsIndex = read(join(MODULE, 'index.ts'))
  const ktEngine = stripComments(
    read(
      join(MAIN_SOURCES, 'expo/modules/androidaccountproofs/MlDsa65Engine.kt')
    )
  )

  assert.equal(vectorsDoc.algorithm, 'ML-DSA-65')
  assert.equal(vectorsDoc.mlDsaContext, 'witness-work/pq-proof/v2')
  assert.ok(Array.isArray(vectorsDoc.vectors) && vectorsDoc.vectors.length > 0)

  assert.match(tsIndex, /ANDROID_ACCOUNT_PROOFS_ALGORITHM\s*=\s*'ML-DSA-65'/)
  assert.match(
    tsIndex,
    /ANDROID_ACCOUNT_PROOFS_CONTEXT\s*=\s*'witness-work\/pq-proof\/v2'/
  )
  assert.match(ktEngine, /ALGORITHM\s*=\s*"ML-DSA-65"/)
  assert.match(ktEngine, /FIXED_CONTEXT\s*=\s*"witness-work\/pq-proof\/v2"/)

  for (const vector of vectorsDoc.vectors) {
    assert.equal(vector.mlDsaContext, 'witness-work/pq-proof/v2')
    assert.equal(Buffer.from(vector.seedHex, 'hex').byteLength, 32)
    assert.equal(
      Buffer.from(vector.expectedPublicKey, 'base64url').byteLength,
      1952
    )
    assert.equal(
      Buffer.from(vector.proof.signature, 'base64url').byteLength,
      3309
    )
  }
})

test('Kotlin implementation isolates Bouncy Castle lightweight API and forbids unsafe patterns', () => {
  assert.match(allKotlin, /MLDSAParameters\.ml_dsa_65/)
  assert.match(allKotlin, /MLDSASigner\s*\(\s*\)/)
  assert.match(allKotlin, /ParametersWithContext\s*\(/)
  assert.match(allKotlin, /"witness-work\/pq-proof\/v2"/)

  const forbidden = [
    [/Security\.addProvider|Security\.insertProviderAt/, 'global JCA provider'],
    [/BouncyCastleProvider/, 'JCA BouncyCastleProvider'],
    [/Dilithium/i, 'pre-standard Dilithium'],
    [
      /HashMLDSASigner|ml_dsa_44|ml_dsa_87|with_sha512/,
      'non-ML-DSA-65 variant',
    ],
    [/android\.util\.Log|\bprintln\s*\(|\bprint\s*\(/, 'logging'],
    [
      /SharedPreferences|KeyStore|FileOutputStream|openFileOutput|\bFile\s*\(|SQLite/,
      'persistence',
    ],
    [/java\.net\.|HttpURLConnection|okhttp/i, 'network client'],
  ]
  for (const { path, code } of kotlin) {
    for (const [pattern, label] of forbidden) {
      assert.doesNotMatch(code, pattern, `${path} uses ${label}`)
    }
    if (!path.endsWith('BouncyCastleMlDsa65Backend.kt')) {
      assert.doesNotMatch(
        code,
        /^\s*import\s+org\.bouncycastle\./m,
        `${path} directly imports org.bouncycastle.* outside isolated backend`
      )
    }
  }
})

test('TypeScript bridge stays optional and isolated from app runtime', () => {
  const tsIndex = read(join(MODULE, 'index.ts'))
  assert.match(tsIndex, /requireOptionalNativeModule/)
  assert.doesNotMatch(tsIndex, /\brequireNativeModule\b/)
  assert.match(tsIndex, /Platform\.OS\s*!==\s*'android'/)
  assert.doesNotMatch(tsIndex, /from\s+['"](@\/|\.\.\/\.\.\/src\/)/)
})
