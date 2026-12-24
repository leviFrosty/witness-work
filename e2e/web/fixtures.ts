import fs from 'node:fs'
import path from 'node:path'
import { expect, test as base, type Page } from '@playwright/test'
import { mockRevenueCat, type Catalog, type CustomerKind } from './revenueCat'
import { answerSessionRefresh, seedSession } from './session'

const PREFERENCES = ['mmkv.default', 'preferences'] as const

const SEEN = { onboardingComplete: true, scheduleIntroSeen: true }

type Violation = {
  directive: string
  blocked: string
  source: string
  sample: string
}

const cspFolder = process.env.WW_WEB_CSP

export const profile: {
  apiOrigin: string
  posthogOrigin: string
  mapsOrigin: string
  helpManifest: string
  helpSearchOrigin: string
} = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../config/web-environments.json'),
    'utf8'
  )
)[process.env.E2E_WORKER ?? 'local']

export const localApiOrigin = (() => {
  const origin = process.env.E2E_API_ORIGIN
  if (!origin) return undefined
  const { hostname } = new URL(origin)
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname))
    throw new Error(
      `E2E_API_ORIGIN must be a local ww-api (localhost, 127.0.0.1 or ::1), not ${hostname}`
    )
  return origin
})()

export const strings = (language: string): Record<string, string> =>
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../src/locales', `${language}.json`),
      'utf8'
    )
  )

type Fixtures = {
  tolerateErrors: RegExp | null

  language: string

  preferences: Record<string, unknown>

  revenueCatCatalog: Catalog

  revenueCatCustomer: CustomerKind

  seed: {
    contacts?: Record<string, unknown>[]
    conversations?: Record<string, unknown>[]
  }

  storeState: Record<string, Record<string, unknown>>

  signedIn: boolean

  accountKey: Uint8Array | null

  withoutAccountOnce: boolean

  app: Page

  shot: (name: string) => Promise<void>
}

type SerializedStoreValue =
  | string
  | number
  | boolean
  | { __arrayBuffer: number[] }

type StoreEntry = [id: string, key: string, value: SerializedStoreValue]

type WorkerFixtures = {
  baseStoreEntries: StoreEntry[]
}

const readAllStoreRows = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<StoreEntry[]>((resolve, reject) => {
        const request = indexedDB.open('witnesswork-stores')
        request.onupgradeneeded = () => request.transaction?.abort()
        request.onerror = () => resolve([])
        request.onsuccess = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('entries')) {
            db.close()
            return resolve([])
          }
          const tx = db.transaction('entries', 'readonly')
          const store = tx.objectStore('entries')
          const keysReq = store.getAllKeys()
          const valsReq = store.getAll()
          tx.oncomplete = () => {
            db.close()
            const keys = keysReq.result as [string, string][]
            const vals = valsReq.result as unknown[]
            const entries: StoreEntry[] = keys.map(([id, key], index) => {
              const value = vals[index]
              const serialized: SerializedStoreValue =
                value instanceof ArrayBuffer
                  ? { __arrayBuffer: Array.from(new Uint8Array(value)) }
                  : (value as string | number | boolean)
              return [id, key, serialized]
            })
            resolve(entries)
          }
          tx.onerror = () => reject(tx.error)
        }
      })
  )

const writeStoreRows = (page: Page, entries: StoreEntry[]) =>
  page.evaluate(
    (rows) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('witnesswork-stores', 1)
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('entries')) {
            request.result.createObjectStore('entries')
          }
        }
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('entries', 'readwrite')
          const store = tx.objectStore('entries')
          for (const [id, key, value] of rows) {
            const restored =
              typeof value === 'object' &&
              value !== null &&
              '__arrayBuffer' in value
                ? new Uint8Array(value.__arrayBuffer).buffer
                : value
            store.put(restored, [id, key])
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      }),
    entries
  )

export const readStoreRow = (page: Page, id: string, key: string) =>
  page.evaluate(
    ([id, key]) =>
      new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open('witnesswork-stores')
        request.onupgradeneeded = () => request.transaction?.abort()
        request.onerror = () => resolve(undefined)
        request.onsuccess = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('entries')) {
            db.close()
            return resolve(undefined)
          }
          const get = db
            .transaction('entries')
            .objectStore('entries')
            .get([id, key])
          get.onsuccess = () => {
            db.close()
            resolve(get.result)
          }
          get.onerror = () => reject(get.error)
        }
      }),
    [id, key] as const
  )

export const writeStoreRow = (
  page: Page,
  id: string,
  key: string,
  value: string
) =>
  page.evaluate(
    ([id, key, value]) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('witnesswork-stores')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('entries', 'readwrite')
          tx.objectStore('entries').put(value, [id, key])
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onerror = () => reject(tx.error)
        }
      }),
    [id, key, value] as const
  )

export async function openBlankOnOrigin(page: Page) {
  await page.route('**/__blank', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
  )
  await page.goto('/__blank')
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  baseStoreEntries: [
    async ({ browser }, provide, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL
      const context = await browser.newContext({
        baseURL,
        serviceWorkers: 'block',
      })
      try {
        const app = new URL(baseURL!).host
        const api = localApiOrigin && new URL(localApiOrigin).host
        const isApp = (url: URL) =>
          url.host === app ||
          (!!api && url.host === api) ||
          url.protocol === 'blob:' ||
          url.protocol === 'data:'
        await context.route(
          (url) => !isApp(url),
          (route) =>
            route.fulfill({
              status: route.request().method() === 'OPTIONS' ? 204 : 503,
              headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Headers':
                  route.request().headers()['access-control-request-headers'] ??
                  '*',
                'Access-Control-Allow-Methods': '*',
              },
            })
        )
        await context.routeWebSocket(
          (url) => !isApp(url),
          (socket) => socket.close()
        )
        await context.addInitScript(() => {
          try {
            sessionStorage.setItem('ww-web-sign-in-later', '1')
          } catch {}
        })
        const seeding = await context.newPage()
        await seeding.goto('/')
        await expect
          .poll(() => readStoreRow(seeding, ...PREFERENCES), {
            timeout: 60_000,
          })
          .toBeDefined()
        const entries = await readAllStoreRows(seeding)
        await seeding.close()
        await provide(entries)
      } finally {
        await context.close()
      }
    },
    { scope: 'worker' },
  ],
  page: async (
    {
      page,
      baseURL,
      revenueCatCatalog,
      revenueCatCustomer,
      withoutAccountOnce,
      tolerateErrors,
      signedIn,
      accountKey,
    },
    provide,
    testInfo
  ) => {
    const app = new URL(baseURL!).host

    const api = localApiOrigin && new URL(localApiOrigin).host

    const isApp = (url: URL) =>
      url.host === app ||
      (!!api && url.host === api) ||
      url.protocol === 'blob:' ||
      url.protocol === 'data:'
    await page.context().route(
      (url) => !isApp(url),
      (route) =>
        route.fulfill({
          status: route.request().method() === 'OPTIONS' ? 204 : 503,
          headers: {
            'Access-Control-Allow-Origin': '*',

            'Access-Control-Allow-Headers':
              route.request().headers()['access-control-request-headers'] ??
              '*',
            'Access-Control-Allow-Methods': '*',
          },
        })
    )

    await page.context().addInitScript((once) => {
      try {
        if (once) {
          if (sessionStorage.getItem('ww-e2e-opened')) return
          sessionStorage.setItem('ww-e2e-opened', '1')
        }
        sessionStorage.setItem('ww-web-sign-in-later', '1')
      } catch {}
    }, withoutAccountOnce)

    await mockRevenueCat(page.context(), revenueCatCatalog, revenueCatCustomer)
    await page.context().routeWebSocket(
      (url) => !isApp(url),
      (socket) => socket.close()
    )
    const errors: string[] = []
    page.on('pageerror', (error) => {
      const text = `${error.message}\n${error.stack ?? ''}`
      if (tolerateErrors?.test(text)) return
      errors.push(error.stack ?? error.message)
    })
    const violations: Violation[] = []

    await page
      .context()
      .exposeBinding('__wwCspViolation', (_source, violation: Violation) => {
        violations.push(violation)
      })
    await page.context().addInitScript(() =>
      document.addEventListener('securitypolicyviolation', (event) =>
        (
          window as unknown as {
            __wwCspViolation: (violation: Violation) => void
          }
        ).__wwCspViolation({
          directive: event.effectiveDirective,
          blocked: event.blockedURI,
          source: event.sourceFile
            ? `${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`
            : '',

          sample: event.sample.split('|')[0] ?? '',
        })
      )
    )

    if (signedIn) {
      await answerSessionRefresh(page.context(), profile.apiOrigin)
      await openBlankOnOrigin(page)
      await seedSession(page, accountKey ?? undefined)
    }
    await provide(page)
    if (cspFolder) {
      const folder = path.join(cspFolder, testInfo.project.name)
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(
        path.join(
          folder,
          `${testInfo.titlePath.slice(1).join(' ').replace(/\W+/g, '-')}.json`
        ),
        JSON.stringify(violations, null, 2)
      )
    }
    expect(errors, 'uncaught errors on the page').toEqual([])
    expect(violations, 'CSP violations').toEqual([])
  },
  language: ['en-US', { option: true }],
  tolerateErrors: [null, { option: true }],
  preferences: [{}, { option: true }],
  revenueCatCatalog: [{}, { option: true }],
  revenueCatCustomer: ['free', { option: true }],
  seed: [{}, { option: true }],
  storeState: [{}, { option: true }],
  signedIn: [false, { option: true }],
  accountKey: [null, { option: true }],
  withoutAccountOnce: [false, { option: true }],
  app: async (
    { page, baseStoreEntries, language, preferences, seed, storeState },
    provide
  ) => {
    await openBlankOnOrigin(page)
    const entries = new Map<string, StoreEntry>(
      baseStoreEntries.map((entry) => [`${entry[0]}\0${entry[1]}`, entry])
    )
    const prefKey = `${PREFERENCES[0]}\0${PREFERENCES[1]}`
    const saved = JSON.parse(entries.get(prefKey)![2] as string)
    Object.assign(saved.state, SEEN, preferences, {
      locale: language === 'en-US' ? undefined : language.toLowerCase(),
    })
    entries.set(prefKey, [
      PREFERENCES[0],
      PREFERENCES[1],
      JSON.stringify(saved),
    ])

    const seeded = Object.entries(seed).filter(([, items]) => items?.length)
    for (const [store, items] of seeded) {
      const mapKey = `mmkv.default\0${store}`
      const row = entries.get(mapKey)?.[2] as string | undefined
      const stored = row ? JSON.parse(row) : { state: {}, version: 0 }
      stored.state[store] = [...(stored.state[store] ?? []), ...items!]
      entries.set(mapKey, ['mmkv.default', store, JSON.stringify(stored)])
    }
    for (const [store, state] of Object.entries(storeState)) {
      const mapKey = `mmkv.default\0${store}`
      const row = entries.get(mapKey)?.[2] as string | undefined
      const stored = row ? JSON.parse(row) : { state: {}, version: 0 }
      Object.assign(stored.state, state)
      entries.set(mapKey, ['mmkv.default', store, JSON.stringify(stored)])
    }
    await writeStoreRows(page, [...entries.values()])
    await page.goto('/')
    await expect(
      page.getByRole('button', { name: strings(language).quickAction })
    ).toBeVisible()
    await provide(page)
  },
  shot: async ({ page }, provide, testInfo) => {
    const directory = process.env.WW_WEB_SHOTS
    await provide(async (name) => {
      if (!directory) return
      fs.mkdirSync(directory, { recursive: true })

      await page.waitForTimeout(1000)
      await page.screenshot({
        path: path.join(directory, `${name}-${testInfo.project.name}.png`),
      })
    })
  },
})

export { expect }
