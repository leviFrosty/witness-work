import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.use({
  signedIn: true,
  preferences: {
    audioEnabled: true,
    role: 'regularPioneer',
    roleHistory: null,
  },
})

type Play = { src: string; outcome: string; via: 'media' | 'webaudio' }
type Probe = { __plays: Play[]; __audioUrls: string[] }

const watchPlayback = (page: Page) =>
  page.evaluate(() => {
    const plays: Play[] = []
    const arrayBufferUrls = new WeakMap<ArrayBuffer, string>()
    const audioBufferUrls = new WeakMap<AudioBuffer, string>()
    const probe = window as unknown as Probe
    probe.__plays = plays

    const origFetch = window.fetch.bind(window)
    window.fetch = async function (input, init) {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const res = await origFetch(input, init)
      if (/\.(mp3|wav)(\?|$)/.test(url)) {
        const origArrayBuffer = res.arrayBuffer.bind(res)
        res.arrayBuffer = async () => {
          const buf = await origArrayBuffer()
          arrayBufferUrls.set(buf, url)
          return buf
        }
      }
      return res
    }

    const origDecode = AudioContext.prototype.decodeAudioData
    AudioContext.prototype.decodeAudioData = function (audioData, ...rest) {
      const url = arrayBufferUrls.get(audioData)
      const promise = origDecode.apply(this, [audioData, ...rest] as Parameters<
        AudioContext['decodeAudioData']
      >)
      return promise.then((decoded) => {
        if (url) audioBufferUrls.set(decoded, url)
        return decoded
      })
    }

    const origStart = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      const src =
        (this.buffer && audioBufferUrls.get(this.buffer)) ?? 'webaudio'
      plays.push({
        src,
        outcome: 'playing',
        via: 'webaudio',
      })
      return origStart.apply(this, args as [])
    }

    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      const entry: Play = {
        src: this.currentSrc || this.src,
        outcome: 'pending',
        via: 'media',
      }
      plays.push(entry)
      this.addEventListener('error', () => {
        entry.outcome = `error ${this.error?.code} ${this.error?.message}`
      })
      const result = play.call(this)
      result.then(
        () => {
          entry.outcome = 'playing'
        },
        (error: Error) => {
          entry.outcome = `rejected ${error.name}: ${error.message}`
        }
      )
      return result
    }
  })

async function addTwoHours(page: Page) {
  await page.getByRole('button', { name: 'Quick Action' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Add Time' })
    .click()
  await page.getByTestId('time-entry-duration-pill').click()
  await page.getByRole('listbox', { name: 'Hours' }).selectOption('2')
  await page.getByRole('button', { name: 'Done' }).click()
  await page.getByTestId('time-entry-save').click()
}

async function expectChime(page: Page, plays: boolean) {
  await watchPlayback(page)
  await addTwoHours(page)
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Probe).__plays))
    .toEqual([
      expect.objectContaining({
        src: expect.stringMatching(/success-chime(?:\.[0-9a-f]{32})?\.mp3$/),
        outcome: plays
          ? 'playing'
          : expect.stringMatching(/^(playing|pending)$/),
      }),
    ])
  const [{ src }] = await page.evaluate(
    () => (window as unknown as Probe).__plays
  )
  const response = await page.evaluate(async (url) => {
    const res = await fetch(url, { headers: { Range: 'bytes=0-1' } })
    return {
      status: res.status,
      range: res.headers.get('Content-Range')?.replace(/\/\d+$/, ''),
      bytes: (await res.arrayBuffer()).byteLength,
    }
  }, src)
  if (src.includes('.mp3') && !src.includes('unstable_path=')) {
    expect(
      response,
      'Safari asks for the first two bytes of a sound before it plays it'
    ).toEqual({ status: 206, range: 'bytes 0-1', bytes: 2 })
  } else {
    expect([200, 206]).toContain(response.status)
  }
}

test('saving time plays the chime, from a file served in byte ranges', async ({
  app,
  browserName,
}) => {
  await expectChime(app, browserName !== 'webkit')
})

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' })

  test('the chime plays from the precache, in byte ranges', async ({ app }) => {
    await expect
      .poll(
        () =>
          app.evaluate(async () => {
            const names = (await caches.keys()).filter((name) =>
              name.startsWith('workbox-precache')
            )
            const urls = (
              await Promise.all(
                names.map(async (name) => (await caches.open(name)).keys())
              )
            ).flat()
            return (
              navigator.serviceWorker.controller !== null &&
              urls.some((request) => request.url.includes('success-chime'))
            )
          }),
        { timeout: 60_000 }
      )
      .toBe(true)
    await expectChime(app, false)
  })
})
