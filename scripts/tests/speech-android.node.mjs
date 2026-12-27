import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const MODULE = 'modules/speech-transcription'
const SOURCES = join(MODULE, 'android/src/main/java')

const read = (path) => readFileSync(path, 'utf8')

const kotlinFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return kotlinFiles(path)
    return entry.name.endsWith('.kt') ? [path] : []
  })

const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const kotlin = kotlinFiles(SOURCES).map((path) => ({
  path,
  code: stripComments(read(path)),
}))
const allKotlin = kotlin.map(({ code }) => code).join('\n')

test('only the on-device recognizer is ever created', () => {
  assert.match(allKotlin, /SpeechRecognizer\.createOnDeviceSpeechRecognizer\(/)
  assert.match(allKotlin, /SpeechRecognizer\.isOnDeviceRecognitionAvailable\(/)
  const forbidden = [
    [/createSpeechRecognizer\s*\(/, 'createSpeechRecognizer'],
    [/\bisRecognitionAvailable\s*\(/, 'isRecognitionAvailable'],

    [/onlineLanguages|getOnlineLanguages/i, 'online languages'],

    [/startActivity/, 'startActivity'],
    [
      /ACTION_WEB_SEARCH|EXTRA_WEB_SEARCH_ONLY|ACTION_VOICE_SEARCH/,
      'web search',
    ],

    [/java\.net\.|HttpURLConnection|okhttp/i, 'network client'],
  ]
  for (const { path, code } of kotlin) {
    for (const [pattern, label] of forbidden) {
      assert.doesNotMatch(code, pattern, `${path} uses ${label}`)
    }
  }
})

test('audio is never written to disk or handed back', () => {
  const forbidden = [
    /FileOutputStream|openFileOutput|\bFile\s*\(|RandomAccessFile/,

    /GET_AUDIO|EXTRA_AUDIO_SOURCE|AudioRecord\b|MediaRecorder/,
  ]
  for (const { path, code } of kotlin) {
    for (const pattern of forbidden) assert.doesNotMatch(code, pattern, path)
  }
})

test('the manifest asks for the microphone and nothing on the network', () => {
  const manifest = read(join(MODULE, 'android/src/main/AndroidManifest.xml'))
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/)
  assert.doesNotMatch(manifest, /android\.permission\.INTERNET/)
  const appConfig = read('app.config.ts')
  const blocked = appConfig.match(/blockedPermissions:\s*\[([\s\S]*?)\]/)
  assert.ok(blocked, 'app.config.ts has blockedPermissions')
  assert.doesNotMatch(stripComments(blocked[1]), /RECORD_AUDIO/)
})

test('RecognitionSupport reads API 33+ on-device language getters directly on Android 13+', () => {
  const availability = stripComments(
    read(
      join(SOURCES, 'expo/modules/speechtranscription/SpeechAvailability.kt')
    )
  )
  const languagesFn = availability.match(
    /fun languages\(support: RecognitionSupport\): OnDeviceLanguages[\s\S]*?(?=\n\s*(?:private|internal|fun|\}))/
  )
  assert.ok(languagesFn, 'SpeechAvailability.languages exists')
  assert.match(languagesFn[0], /support\.installedOnDeviceLanguages/)
  assert.match(languagesFn[0], /support\.pendingOnDeviceLanguages/)
  assert.match(languagesFn[0], /support\.supportedOnDeviceLanguages/)
  assert.doesNotMatch(languagesFn[0], /UPSIDE_DOWN_CAKE/)
  assert.doesNotMatch(
    availability,
    /getInstalledLanguages|getPendingLanguages|getSupportedLanguages|getMethod\(/
  )
})
