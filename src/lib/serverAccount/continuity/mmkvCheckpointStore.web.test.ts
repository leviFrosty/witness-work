import 'fake-indexeddb/auto'
import { forceCloseDatabase, IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWebPhotoStore } from '@/lib/files/webPhotoStore'
import {
  createEncryptedCheckpointRepository,
  createInitialCheckpoint,
} from '@/lib/serverAccount/continuity/checkpoint'
import {
  createWebMmkvCheckpointStore,
  DEFAULT_MMKV_CHECKPOINT_STORE_ID,
  mmkvCheckpointLockScope,
  WebCheckpointStoreError,
  type WebCheckpointStoreErrorCode,
} from '@/lib/serverAccount/continuity/mmkvCheckpointStore.web'
import { CONTINUITY_MIGRATION_VERSION } from '@/lib/serverAccount/continuity/types'
import { createWebStorageBoot } from '@/lib/webStorage/boot'
import { createSecureKv } from '@/lib/webStorage/secureKv'
import {
  createStoreDatabase,
  STORE_DATABASE_NAME,
  type StoreDatabase,
} from '@/lib/webStorage/storeDatabase'

let lockCounter = 0
let openStores: StoreDatabase[] = []

function createProfile() {
  const indexedDB = new IDBFactory()
  const lockName = `web-checkpoint-test-${lockCounter++}`
  return {
    indexedDB,
    tab(options?: {
      session?: Map<string, string>
      indexedDB?: IDBFactory | undefined
      openTimeoutMs?: number
      locks?: LockManager | undefined
      lockName?: string
    }) {
      const session = options?.session ?? new Map<string, string>()
      const factory =
        options && 'indexedDB' in options ? options.indexedDB : indexedDB
      const stores = createStoreDatabase({
        indexedDB: factory,
        openTimeoutMs: options?.openTimeoutMs,
      })
      openStores.push(stores)
      const secureKv = createSecureKv({ indexedDB: factory })
      const photos = createWebPhotoStore({ indexedDB: factory })
      const listeners = new Map<string, (() => void)[]>()
      const reload = vi.fn()
      const boot = createWebStorageBoot({
        stores,
        photos,
        secureKv,
        locks: options && 'locks' in options ? options.locks : navigator.locks,
        storage: undefined,
        session: {
          getItem: (k) => session.get(k) ?? null,
          setItem: (k, v) => void session.set(k, v),
          removeItem: (k) => void session.delete(k),
        },
        reload,
        on: (_, event, listener) =>
          listeners.set(event, [...(listeners.get(event) ?? []), listener]),
        isHidden: () => true,
        lockName: options?.lockName ?? lockName,
      })
      const createStore = (id?: string) =>
        createWebMmkvCheckpointStore({
          id,
          stores,
          isActiveWriter: boot.isActiveWriter,
          writerEpoch: boot.writerEpoch,
        })
      return { stores, photos, secureKv, boot, reload, session, createStore }
    },
    reloadedTab() {
      return this.tab({
        lockName: `web-checkpoint-reload-${lockCounter++}`,
      })
    },
  }
}

async function openRawDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(STORE_DATABASE_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('entries')) {
        req.result.createObjectStore('entries')
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function rawPut(
  factory: IDBFactory,
  id: string,
  key: string,
  value: unknown
) {
  const db = await openRawDb(factory)
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('entries', 'readwrite')
      tx.objectStore('entries').put(value, [id, key])
      tx.oncomplete = () => resolve()
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

async function rawDelete(factory: IDBFactory, id: string, key: string) {
  const db = await openRawDb(factory)
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('entries', 'readwrite')
      tx.objectStore('entries').delete([id, key])
      tx.oncomplete = () => resolve()
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

async function rawInspect(
  factory: IDBFactory,
  id: string,
  key: string
): Promise<{ exists: boolean; value: unknown }> {
  const db = await openRawDb(factory)
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('entries', 'readonly')
      const store = tx.objectStore('entries')
      const keyReq = store.getKey([id, key])
      const valReq = store.get([id, key])
      tx.oncomplete = () =>
        resolve({ exists: keyReq.result !== undefined, value: valReq.result })
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

async function expectStoreError(
  promise: Promise<unknown>,
  code: WebCheckpointStoreErrorCode
) {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(WebCheckpointStoreError)
    expect((error as WebCheckpointStoreError).code).toBe(code)
    return error as WebCheckpointStoreError
  }
  throw new Error(`Expected rejection with code "${code}"`)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
  for (const db of openStores) db.close()
  openStores = []
})

describe('mmkvCheckpointStore.web', () => {
  it('exposes frozen store with native-compatible lockScope and rejects invalid arguments', async () => {
    const profile = createProfile()
    const tab = profile.tab()
    await tab.boot.prepare()

    expect(mmkvCheckpointLockScope()).toBe(
      `mmkv:${DEFAULT_MMKV_CHECKPOINT_STORE_ID}`
    )
    expect(mmkvCheckpointLockScope('custom-continuity-ns')).toBe(
      'mmkv:custom-continuity-ns'
    )

    const defaultStore = tab.createStore()
    expect(defaultStore.lockScope).toBe(
      `mmkv:${DEFAULT_MMKV_CHECKPOINT_STORE_ID}`
    )
    expect(Object.isFrozen(defaultStore)).toBe(true)

    const customStore = tab.createStore('custom-continuity-ns')
    expect(customStore.lockScope).toBe('mmkv:custom-continuity-ns')

    expect(() => tab.createStore('')).toThrow(WebCheckpointStoreError)
    await expectStoreError(defaultStore.read(''), 'invalidArgument')
    await expectStoreError(defaultStore.write('', 'v'), 'invalidArgument')
    await expectStoreError(defaultStore.remove(''), 'invalidArgument')
    await expectStoreError(
      defaultStore.write('k', 123 as unknown as string),
      'wrongType'
    )
  })

  it('persists writes, same-key replacements, empty strings, and removals in witnesswork-stores across reload without a separate database', async () => {
    const profile = createProfile()
    const first = profile.tab()
    await first.boot.prepare()
    const firstStore = first.createStore()

    expect(await firstStore.read('ckpt:a')).toBeNull()

    await firstStore.write('ckpt:a', 'v1')
    expect(await firstStore.read('ckpt:a')).toBe('v1')
    expect(
      await rawInspect(
        profile.indexedDB,
        DEFAULT_MMKV_CHECKPOINT_STORE_ID,
        'ckpt:a'
      )
    ).toEqual({ exists: true, value: 'v1' })

    await firstStore.write('ckpt:a', 'v2')
    await firstStore.write('ckpt:empty', '')
    await Promise.all([
      firstStore.write('ckpt:race', 'first'),
      firstStore.write('ckpt:race', 'second'),
      firstStore.write('ckpt:race', 'third'),
    ])
    expect(await firstStore.read('ckpt:a')).toBe('v2')
    expect(await firstStore.read('ckpt:empty')).toBe('')
    expect(await firstStore.read('ckpt:race')).toBe('third')

    const dbs = await profile.indexedDB.databases()
    expect(dbs.map((d) => d.name).sort()).toEqual([
      'witnesswork-keys',
      'witnesswork-stores',
    ])

    first.stores.close()
    const reloaded = profile.reloadedTab()
    await reloaded.boot.prepare()
    const reloadedStore = reloaded.createStore()

    expect(await reloadedStore.read('ckpt:a')).toBe('v2')
    expect(await reloadedStore.read('ckpt:empty')).toBe('')
    expect(await reloadedStore.read('ckpt:race')).toBe('third')

    await reloadedStore.remove('ckpt:a')
    expect(await reloadedStore.read('ckpt:a')).toBeNull()
    expect(
      await rawInspect(
        profile.indexedDB,
        DEFAULT_MMKV_CHECKPOINT_STORE_ID,
        'ckpt:a'
      )
    ).toEqual({ exists: false, value: undefined })

    await reloadedStore.remove('ckpt:never-existed')

    reloaded.stores.close()
    const third = profile.reloadedTab()
    await third.boot.prepare()
    const thirdStore = third.createStore()
    expect(await thirdStore.read('ckpt:a')).toBeNull()
    expect(await thirdStore.read('ckpt:race')).toBe('third')
  })

  it('supports encrypted checkpoint repository roundtrip, replacement, and clear across reload', async () => {
    const profile = createProfile()
    const tab1 = profile.tab()
    await tab1.boot.prepare()
    const accountKey = new Uint8Array(32).fill(7)
    let nonceCounter = 1
    const randomBytes = (length: number) =>
      new Uint8Array(length).fill(nonceCounter++)

    const repo1 = createEncryptedCheckpointRepository({
      store: tab1.createStore(),
      randomBytes,
    })
    const binding = {
      accountId: 'acct-web-1',
      attemptId: 'attempt_0123456789abcdef',
      challenge: 'challenge_0123456789abcdef012345',
      probeObjectToken: 'probe_token_0123456789abcdef',
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
    } as const
    const initial = createInitialCheckpoint({
      ...binding,
      deviceMode: 'returning_device',
      now: 1_700_000_000_000,
    })
    await repo1.save(accountKey, initial)

    const updated = {
      ...initial,
      stage: 'after' as const,
      updatedAt: 1_700_000_001_000,
    }
    await repo1.save(accountKey, updated)
    tab1.stores.close()

    const tab2 = profile.reloadedTab()
    await tab2.boot.prepare()
    const repo2 = createEncryptedCheckpointRepository({
      store: tab2.createStore(),
      randomBytes,
    })
    const loaded = await repo2.load(accountKey, binding)
    expect(loaded).toEqual(updated)

    await repo2.clear(binding)
    tab2.stores.close()

    const tab3 = profile.reloadedTab()
    await tab3.boot.prepare()
    const repo3 = createEncryptedCheckpointRepository({
      store: tab3.createStore(),
      randomBytes,
    })
    expect(await repo3.load(accountKey, binding)).toBeNull()
  })

  it('rejects quota errors on sync put and async tx abort, preserves prior value on same-key replacement, and recovers after space returns', async () => {
    const profile = createProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    const store = tab.createStore()

    await store.write('ckpt:q', 'v1')

    const syncQuota = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError')
      })

    await expectStoreError(store.write('ckpt:q', 'v2'), 'quotaExceeded')
    await expectStoreError(store.write('ckpt:new', 'v-new'), 'quotaExceeded')
    syncQuota.mockRestore()

    expect(tab.stores.pendingWrites()).toBe(false)
    expect(await store.read('ckpt:q')).toBe('v1')
    expect(await store.read('ckpt:new')).toBeNull()

    const origTransaction = IDBDatabase.prototype.transaction
    const asyncQuota = vi
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        const tx = origTransaction.apply(this, args)
        if (args[1] === 'readwrite') {
          tx.commit = () => {
            Object.defineProperty(tx, 'error', {
              value: new DOMException('full', 'NS_ERROR_DOM_QUOTA_REACHED'),
            })
            tx.abort()
          }
        }
        return tx
      })

    await expectStoreError(store.write('ckpt:q', 'v3'), 'quotaExceeded')
    asyncQuota.mockRestore()

    expect(tab.stores.pendingWrites()).toBe(false)
    expect(await store.read('ckpt:q')).toBe('v1')

    await store.write('ckpt:q', 'v4')
    expect(await store.read('ckpt:q')).toBe('v4')

    tab.stores.close()
    const reloaded = profile.reloadedTab()
    await reloaded.boot.prepare()
    expect(await reloaded.createStore().read('ckpt:q')).toBe('v4')
    expect(await reloaded.createStore().read('ckpt:new')).toBeNull()
  })

  it('rejects idle, hydrating, memoryOnly, unavailable, stopped, versionchange, and closed states', async () => {
    const profile = createProfile()

    const idleTab = profile.tab()
    const idleStore = idleTab.createStore()
    await expectStoreError(idleStore.read('k'), 'storageNotReady')
    await expectStoreError(idleStore.write('k', 'v'), 'storageNotReady')
    await expectStoreError(idleStore.remove('k'), 'storageNotReady')

    const slowFactory = new IDBFactory()
    let finishOpen!: () => void
    const origOpen = slowFactory.open.bind(slowFactory)
    vi.spyOn(slowFactory, 'open').mockImplementation((...args) => {
      const req = {} as IDBOpenDBRequest
      finishOpen = () => {
        const real = origOpen(...args)
        real.onupgradeneeded = req.onupgradeneeded
        real.onsuccess = (ev) => {
          Object.defineProperty(req, 'result', { value: real.result })
          req.onsuccess?.(ev)
        }
        real.onerror = (ev) => {
          Object.defineProperty(req, 'error', { value: real.error })
          req.onerror?.(ev)
        }
      }
      return req
    })
    const hydratingTab = profile.tab({ indexedDB: slowFactory })
    const hydratingStore = hydratingTab.createStore()
    const hydratePromise = hydratingTab.stores.hydrate()
    expect(hydratingTab.stores.mode()).toBe('hydrating')
    await expectStoreError(hydratingStore.read('k'), 'storageNotReady')
    await expectStoreError(hydratingStore.write('k', 'v'), 'storageNotReady')
    await expectStoreError(hydratingStore.remove('k'), 'storageNotReady')
    finishOpen()
    await hydratePromise

    const missingIdbTab = profile.tab({ indexedDB: undefined })
    await missingIdbTab.boot.prepare()
    expect(missingIdbTab.stores.mode()).toBe('memoryOnly')
    const memStore = missingIdbTab.createStore()
    await expectStoreError(memStore.read('k'), 'storageUnavailable')
    await expectStoreError(memStore.write('k', 'v'), 'storageUnavailable')
    await expectStoreError(memStore.remove('k'), 'storageUnavailable')

    const deniedProfile = createProfile()
    vi.spyOn(deniedProfile.indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    const deniedTab = deniedProfile.tab()
    await deniedTab.boot.prepare()
    const deniedStore = deniedTab.createStore()
    await expectStoreError(deniedStore.write('k', 'v'), 'storageUnavailable')

    const versionProfile = createProfile()
    const versionTab = versionProfile.tab()
    await versionTab.boot.prepare()
    const versionStore = versionTab.createStore()
    await versionStore.write('k', 'before-upgrade')
    await new Promise<void>((resolve, reject) => {
      const req = versionProfile.indexedDB.open(STORE_DATABASE_NAME, 2)
      req.onsuccess = () => {
        req.result.close()
        resolve()
      }
      req.onerror = () => reject(req.error)
    })
    await expectStoreError(versionStore.read('k'), 'inactiveWriter')
    await expectStoreError(versionStore.write('k', 'after'), 'inactiveWriter')
    await expectStoreError(versionStore.remove('k'), 'inactiveWriter')

    const stoppedProfile = createProfile()
    const stoppedTab = stoppedProfile.tab()
    await stoppedTab.boot.prepare()
    const stoppedStore = stoppedTab.createStore()
    await stoppedTab.stores.stopWriting()
    await expectStoreError(stoppedStore.read('k'), 'storageNotReady')
    await expectStoreError(stoppedStore.write('k', 'v'), 'storageNotReady')
    await expectStoreError(stoppedStore.remove('k'), 'storageNotReady')

    const closedProfile = createProfile()
    const closedTab = closedProfile.tab()
    await closedTab.boot.prepare()
    const closedStore = closedTab.createStore()
    closedTab.stores.close()
    await expectStoreError(closedStore.read('k'), 'storageUnavailable')
    await expectStoreError(closedStore.write('k', 'v'), 'storageUnavailable')
    await expectStoreError(closedStore.remove('k'), 'storageUnavailable')

    const errProfile = createProfile()
    const errTab = errProfile.tab()
    await errTab.boot.prepare()
    const errStore = errTab.createStore()
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(
      () => {
        throw new DOMException('boom', 'UnknownError')
      }
    )
    await expectStoreError(errStore.write('k', 'v'), 'writeFailed')
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(
      () => {
        throw new DOMException('boom', 'UnknownError')
      }
    )
    await expectStoreError(errStore.read('k'), 'readFailed')
    vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementationOnce(
      () => {
        throw new DOMException('closed', 'InvalidStateError')
      }
    )
    await expectStoreError(errStore.write('k', 'v'), 'storageUnavailable')
  })

  it('rejects standby tabs and enforces takeover handoff cleanly', async () => {
    const profile = createProfile()
    const first = profile.tab()
    expect(await first.boot.prepare()).toEqual({
      activeTab: true,
      tookOver: false,
    })
    const firstStore = first.createStore()
    await firstStore.write('ckpt:owner', 'tab-1-v1')

    const standby = profile.tab()
    expect(await standby.boot.prepare()).toEqual({
      activeTab: false,
      tookOver: false,
    })
    const standbyStore = standby.createStore()

    await expectStoreError(standbyStore.read('ckpt:owner'), 'inactiveWriter')
    await expectStoreError(
      standbyStore.write('ckpt:owner', 'standby-write'),
      'inactiveWriter'
    )
    await expectStoreError(standbyStore.remove('ckpt:owner'), 'inactiveWriter')

    expect(await firstStore.read('ckpt:owner')).toBe('tab-1-v1')
    await firstStore.write('ckpt:owner', 'tab-1-v2')

    standby.boot.takeOverHere()
    const second = profile.tab({ session: standby.session })
    expect(await second.boot.prepare()).toEqual({
      activeTab: true,
      tookOver: true,
    })
    await vi.waitFor(() => expect(first.stores.mode()).toBe('stopped'))

    await expectStoreError(firstStore.read('ckpt:owner'), 'inactiveWriter')
    await expectStoreError(
      firstStore.write('ckpt:owner', 'tab-1-late'),
      'inactiveWriter'
    )
    await expectStoreError(firstStore.remove('ckpt:owner'), 'inactiveWriter')

    const secondStore = second.createStore()
    expect(await secondStore.read('ckpt:owner')).toBe('tab-1-v2')
    await secondStore.write('ckpt:owner', 'tab-2-v1')
    expect(await secondStore.read('ckpt:owner')).toBe('tab-2-v1')
  })

  it('rejects in-flight write, read, and remove if takeover happens during awaited I/O', async () => {
    const runMidIoTakeover = async (op: 'write' | 'read' | 'remove') => {
      const profile = createProfile()
      const first = profile.tab()
      await first.boot.prepare()
      const firstStore = first.createStore()
      if (op !== 'write') {
        await firstStore.write('ckpt:mid', 'initial')
      }

      let takeoverPromise: Promise<unknown> | undefined
      const origGetKey = IDBObjectStore.prototype.getKey
      let triggered = false
      const spy = vi
        .spyOn(IDBObjectStore.prototype, 'getKey')
        .mockImplementation(function (this: IDBObjectStore, query) {
          const req = origGetKey.call(this, query)
          if (!triggered) {
            triggered = true
            const standby = profile.tab()
            standby.boot.takeOverHere()
            const next = profile.tab({ session: standby.session })
            takeoverPromise = next.boot.prepare()
          }
          return req
        })

      const call =
        op === 'write'
          ? firstStore.write('ckpt:mid', 'racing-value')
          : op === 'read'
            ? firstStore.read('ckpt:mid')
            : firstStore.remove('ckpt:mid')

      await expectStoreError(call, 'inactiveWriter')
      spy.mockRestore()
      await takeoverPromise
    }

    await runMidIoTakeover('write')
    await runMidIoTakeover('read')
    await runMidIoTakeover('remove')
  })

  it('rejects in-flight write if takeover happens during post-commit verification read', async () => {
    const profile = createProfile()
    const first = profile.tab()
    await first.boot.prepare()
    const firstStore = first.createStore()

    let takeoverPromise: Promise<unknown> | undefined
    const origTransaction = IDBDatabase.prototype.transaction
    let sawReadwrite = false
    let triggered = false
    const spy = vi
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (
        this: IDBDatabase,
        ...args: Parameters<IDBDatabase['transaction']>
      ) {
        if (args[1] === 'readwrite') sawReadwrite = true
        if (sawReadwrite && args[1] === 'readonly' && !triggered) {
          triggered = true
          const standby = profile.tab()
          standby.boot.takeOverHere()
          const next = profile.tab({ session: standby.session })
          takeoverPromise = next.boot.prepare()
        }
        return origTransaction.apply(this, args)
      })

    await expectStoreError(
      firstStore.write('ckpt:verify-takeover', 'v1'),
      'inactiveWriter'
    )
    spy.mockRestore()
    await takeoverPromise
  })

  it('wipes checkpoints cleanly via clearAllWebData and rejects in-flight writes racing with wipe', async () => {
    const profile = createProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    const store = tab.createStore()
    await store.write('ckpt:w1', 'before-wipe')

    let wipePromise: Promise<void> | undefined
    const origPut = IDBObjectStore.prototype.put
    const spy = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(function (this: IDBObjectStore, value, key) {
        wipePromise = tab.boot.clearAllWebData()
        return origPut.call(this, value, key)
      })

    await expectStoreError(
      store.write('ckpt:w2', 'racing-wipe'),
      'inactiveWriter'
    )
    spy.mockRestore()
    await wipePromise

    await expectStoreError(store.read('ckpt:w1'), 'inactiveWriter')
    await expectStoreError(
      store.write('ckpt:w3', 'post-wipe'),
      'inactiveWriter'
    )
    await expectStoreError(store.remove('ckpt:w1'), 'inactiveWriter')

    expect(
      await rawInspect(
        profile.indexedDB,
        DEFAULT_MMKV_CHECKPOINT_STORE_ID,
        'ckpt:w1'
      )
    ).toEqual({ exists: false, value: undefined })
    expect(
      await rawInspect(
        profile.indexedDB,
        DEFAULT_MMKV_CHECKPOINT_STORE_ID,
        'ckpt:w2'
      )
    ).toEqual({ exists: false, value: undefined })

    const reloaded = profile.reloadedTab()
    await reloaded.boot.prepare()
    const reloadedStore = reloaded.createStore()
    expect(await reloadedStore.read('ckpt:w1')).toBeNull()
    expect(await reloadedStore.read('ckpt:w2')).toBeNull()
    await reloadedStore.write('ckpt:w1', 'fresh-after-wipe')
    expect(await reloadedStore.read('ckpt:w1')).toBe('fresh-after-wipe')
  })

  it('rejects wrong types both before and after hydration including stored undefined', async () => {
    const profile = createProfile()
    await rawPut(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:num',
      42
    )
    await rawPut(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:bool',
      true
    )
    await rawPut(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:buf',
      new Uint8Array([1, 2, 3]).buffer
    )

    const tab = profile.tab()
    await tab.boot.prepare()
    const store = tab.createStore()

    await expectStoreError(store.read('ckpt:num'), 'wrongType')
    await expectStoreError(store.write('ckpt:num', 'fix'), 'wrongType')
    await expectStoreError(store.remove('ckpt:num'), 'wrongType')
    await expectStoreError(store.read('ckpt:bool'), 'wrongType')
    await expectStoreError(store.read('ckpt:buf'), 'wrongType')

    await rawPut(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:ext-obj',
      { unexpected: true }
    )
    await expectStoreError(store.read('ckpt:ext-obj'), 'wrongType')
    await expectStoreError(store.write('ckpt:ext-obj', 'x'), 'wrongType')
    await expectStoreError(store.remove('ckpt:ext-obj'), 'wrongType')

    await rawPut(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:ext-undef',
      undefined
    )
    await expectStoreError(store.read('ckpt:ext-undef'), 'wrongType')
    await expectStoreError(store.write('ckpt:ext-undef', 'x'), 'wrongType')
    await expectStoreError(store.remove('ckpt:ext-undef'), 'wrongType')
  })

  it('rejects stale cache in all directions including missing cache, missing IDB, external replacement, and failed async webStores writes', async () => {
    const profile = createProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    const store = tab.createStore()

    await rawPut(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:missing-in-cache',
      'external-value'
    )
    await expectStoreError(store.read('ckpt:missing-in-cache'), 'staleCache')
    await expectStoreError(
      store.write('ckpt:missing-in-cache', 'overwrite'),
      'staleCache'
    )
    await expectStoreError(store.remove('ckpt:missing-in-cache'), 'staleCache')
    expect(
      await rawInspect(
        profile.indexedDB,
        DEFAULT_MMKV_CHECKPOINT_STORE_ID,
        'ckpt:missing-in-cache'
      )
    ).toEqual({ exists: true, value: 'external-value' })

    await store.write('ckpt:evicted', 'v1')
    await rawDelete(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:evicted'
    )
    await expectStoreError(store.read('ckpt:evicted'), 'staleCache')
    await expectStoreError(store.write('ckpt:evicted', 'v2'), 'staleCache')
    await expectStoreError(store.remove('ckpt:evicted'), 'staleCache')

    await store.write('ckpt:drifted', 'v1')
    await rawPut(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:drifted',
      'v2-external'
    )
    await expectStoreError(store.read('ckpt:drifted'), 'staleCache')
    await expectStoreError(store.write('ckpt:drifted', 'v3'), 'staleCache')
    await expectStoreError(store.remove('ckpt:drifted'), 'staleCache')
    expect(
      await rawInspect(
        profile.indexedDB,
        DEFAULT_MMKV_CHECKPOINT_STORE_ID,
        'ckpt:drifted'
      )
    ).toEqual({ exists: true, value: 'v2-external' })

    const quota = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError')
      })
    tab.stores.set(
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:async-failed',
      'uncommitted'
    )
    await tab.stores.flush()
    quota.mockRestore()

    await expectStoreError(store.read('ckpt:async-failed'), 'staleCache')
    await expectStoreError(store.write('ckpt:other', 'v1'), 'staleCache')
    await expectStoreError(store.remove('ckpt:other'), 'staleCache')
  })

  it('rejects when post-commit verification fails for write or remove and never updates cache', async () => {
    const profile = createProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    const store = tab.createStore()

    const origGet = IDBObjectStore.prototype.get
    let getCount = 0
    const badWriteVerify = vi
      .spyOn(IDBObjectStore.prototype, 'get')
      .mockImplementation(function (this: IDBObjectStore, query) {
        getCount += 1
        const req = origGet.call(this, query)
        if (getCount === 2) {
          let stored: unknown
          Object.defineProperty(req, 'result', {
            configurable: true,
            get: () => (stored === 'expected' ? 'corrupted' : stored),
            set: (val: unknown) => {
              stored = val
            },
          })
        }
        return req
      })

    await expectStoreError(
      store.write('ckpt:verify-write', 'expected'),
      'verificationFailed'
    )
    badWriteVerify.mockRestore()

    await expectStoreError(store.read('ckpt:verify-write'), 'staleCache')

    await store.write('ckpt:verify-remove', 'present')
    const origGetKey = IDBObjectStore.prototype.getKey
    let keyCount = 0
    const badRemoveVerify = vi
      .spyOn(IDBObjectStore.prototype, 'getKey')
      .mockImplementation(function (this: IDBObjectStore, query) {
        keyCount += 1
        const req = origGetKey.call(this, query)
        if (keyCount === 2) {
          Object.defineProperty(req, 'result', {
            configurable: true,
            get: () => [DEFAULT_MMKV_CHECKPOINT_STORE_ID, 'ckpt:verify-remove'],
            set: () => {},
          })
        }
        return req
      })

    await expectStoreError(
      store.remove('ckpt:verify-remove'),
      'verificationFailed'
    )
    badRemoveVerify.mockRestore()

    await expectStoreError(store.read('ckpt:verify-remove'), 'staleCache')
  })

  it('protects persisted checkpoints on reconnect before the adapter is loaded', async () => {
    const profile = createProfile()
    const id = DEFAULT_MMKV_CHECKPOINT_STORE_ID
    await rawPut(profile.indexedDB, id, 'ckpt:sealed', 'old')
    const connections: IDBDatabase[] = []
    const origOpen = profile.indexedDB.open.bind(profile.indexedDB)
    vi.spyOn(profile.indexedDB, 'open').mockImplementation((...args) => {
      const req = origOpen(...args)
      if (args[0] === STORE_DATABASE_NAME) {
        req.addEventListener('success', () => connections.push(req.result))
      }
      return req
    })

    const tab = profile.tab()
    await tab.boot.prepare()
    expect(tab.stores.get(id, 'ckpt:sealed')).toBe('old')
    await rawPut(profile.indexedDB, id, 'ckpt:sealed', 'superseded')
    forceCloseDatabase(connections[0] as never)
    tab.stores.set('mmkv.default', 'contacts', 'new')
    await tab.stores.flush()

    expect(await rawInspect(profile.indexedDB, id, 'ckpt:sealed')).toEqual({
      exists: true,
      value: 'superseded',
    })
    await expectStoreError(tab.createStore().read('ckpt:sealed'), 'staleCache')
  })

  it.each(['missing', 'denied'])(
    'allows ordinary storage but refuses checkpoint ownership when Web Locks are %s',
    async (mode) => {
      const profile = createProfile()
      const locks =
        mode === 'missing'
          ? undefined
          : ({
              request: async () => {
                throw new DOMException('Denied', 'SecurityError')
              },
            } as unknown as LockManager)
      const tab = profile.tab({ locks })
      expect((await tab.boot.prepare()).activeTab).toBe(true)
      tab.stores.set('mmkv.default', 'contacts', 'saved')
      await tab.stores.flush()
      expect(
        await rawInspect(profile.indexedDB, 'mmkv.default', 'contacts')
      ).toEqual({ exists: true, value: 'saved' })
      const store = tab.createStore()
      await expectStoreError(store.write('ckpt:x', 'v1'), 'inactiveWriter')
      await expectStoreError(store.read('ckpt:x'), 'inactiveWriter')
      await expectStoreError(store.remove('ckpt:x'), 'inactiveWriter')
    }
  )

  it('avoids stale rewrite races on reconnect while preserving ordinary MMKV behavior', async () => {
    const profile = createProfile()
    const connections: IDBDatabase[] = []
    const origOpen = profile.indexedDB.open.bind(profile.indexedDB)
    vi.spyOn(profile.indexedDB, 'open').mockImplementation((...args) => {
      const req = origOpen(...args)
      req.addEventListener('success', () => connections.push(req.result))
      return req
    })

    const tab = profile.tab()
    await tab.boot.prepare()
    const store = tab.createStore()

    tab.stores.set('mmkv.default', 'contacts', 'alice')
    await tab.stores.flush()
    await store.write('ckpt:keep', 'v1')

    await rawDelete(
      profile.indexedDB,
      DEFAULT_MMKV_CHECKPOINT_STORE_ID,
      'ckpt:keep'
    )

    forceCloseDatabase(connections[0] as never)
    tab.stores.set('mmkv.default', 'contacts', 'alice-and-bob')
    await tab.stores.flush()

    expect(
      await rawInspect(
        profile.indexedDB,
        DEFAULT_MMKV_CHECKPOINT_STORE_ID,
        'ckpt:keep'
      )
    ).toEqual({ exists: false, value: undefined })
    await expectStoreError(store.read('ckpt:keep'), 'staleCache')
    await expectStoreError(store.read('ckpt:absent'), 'staleCache')
    await expectStoreError(store.write('ckpt:absent', 'fresh'), 'staleCache')
    await expectStoreError(store.remove('ckpt:absent'), 'staleCache')
    await expectStoreError(
      tab.createStore().write('ckpt:new-attempt', 'fresh'),
      'staleCache'
    )

    const reloaded = profile.reloadedTab()
    await reloaded.boot.prepare()
    expect(reloaded.stores.get('mmkv.default', 'contacts')).toBe(
      'alice-and-bob'
    )
    const freshStore = reloaded.createStore()
    expect(await freshStore.read('ckpt:keep')).toBeNull()
    expect(await freshStore.read('ckpt:absent')).toBeNull()
    await freshStore.write('ckpt:new-attempt', 'after-reload')
    expect(await freshStore.read('ckpt:new-attempt')).toBe('after-reload')
  })

  it('fails closed on default createMmkvCheckpointStore export before webStorageBoot prepares', async () => {
    vi.resetModules()
    const mod = await import(
      '@/lib/serverAccount/continuity/mmkvCheckpointStore.web'
    )
    const store = mod.createMmkvCheckpointStore()
    expect(store.lockScope).toBe(`mmkv:${DEFAULT_MMKV_CHECKPOINT_STORE_ID}`)
    expect(mod.mmkvCheckpointLockScope()).toBe(
      `mmkv:${DEFAULT_MMKV_CHECKPOINT_STORE_ID}`
    )
    for (const op of [
      () => store.read('ckpt:unbooted'),
      () => store.write('ckpt:unbooted', 'v1'),
      () => store.remove('ckpt:unbooted'),
    ]) {
      await expect(op()).rejects.toMatchObject({
        name: 'WebCheckpointStoreError',
        code: 'storageNotReady',
      })
    }
  })
})
