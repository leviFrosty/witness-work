import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { createWebStorageBoot } from '@/lib/webStorage/boot'
import { createSecureKv } from '@/lib/webStorage/secureKv'
import { createStoreDatabase } from '@/lib/webStorage/storeDatabase'
import { createWebPhotoStore } from '@/lib/files/webPhotoStore'

let n = 0

function browserProfile() {
  const indexedDB = new IDBFactory()
  const lockName = `boot-test-${n++}`
  return {
    indexedDB,

    tab(
      session = new Map<string, string>(),
      storage: StorageManager | undefined = undefined
    ) {
      const stores = createStoreDatabase({ indexedDB })
      const secureKv = createSecureKv({ indexedDB })
      const photos = createWebPhotoStore({ indexedDB })
      const listeners = new Map<string, (() => void)[]>()
      const emit = (event: string) =>
        listeners.get(event)?.forEach((listener) => listener())
      const reload = vi.fn()
      const boot = createWebStorageBoot({
        stores,
        photos,
        secureKv,
        locks: navigator.locks,
        storage,
        session: {
          getItem: (k) => session.get(k) ?? null,
          setItem: (k, v) => void session.set(k, v),
          removeItem: (k) => void session.delete(k),
        },
        reload,
        on: (_, event, listener) =>
          listeners.set(event, [...(listeners.get(event) ?? []), listener]),
        isHidden: () => true,
        lockName,
      })
      return { stores, photos, secureKv, boot, reload, emit, session }
    },
  }
}

describe('web storage boot', () => {
  it('makes one tab active and loads a second read-only', async () => {
    const profile = browserProfile()
    const first = profile.tab()
    expect(await first.boot.prepare()).toEqual({
      activeTab: true,
      tookOver: false,
    })
    first.stores.set('mmkv.default', 'contacts', 'saved')
    await first.stores.flush()

    const second = profile.tab()
    expect(await second.boot.prepare()).toEqual({
      activeTab: false,
      tookOver: false,
    })
    expect(second.stores.get('mmkv.default', 'contacts')).toBe('saved')
    second.stores.set('mmkv.default', 'contacts', 'from the second tab')
    await second.stores.flush()

    const third = createStoreDatabase({ indexedDB: profile.indexedDB })
    await third.hydrate()
    expect(third.get('mmkv.default', 'contacts')).toBe('saved')
  })

  it('takes over with Use Here, after the first tab’s last edit is saved', async () => {
    const profile = browserProfile()
    const first = profile.tab()
    await first.boot.prepare()
    const second = profile.tab()
    await second.boot.prepare()

    second.boot.takeOverHere()
    expect(second.reload).toHaveBeenCalledTimes(1)
    const reloaded = profile.tab(second.session)

    first.stores.set('mmkv.default', 'contacts', 'last edit in the first tab')
    expect(await reloaded.boot.prepare()).toEqual({
      activeTab: true,
      tookOver: true,
    })
    expect(reloaded.stores.get('mmkv.default', 'contacts')).toBe(
      'last edit in the first tab'
    )
    await vi.waitFor(() => expect(first.reload).toHaveBeenCalledTimes(1))
    expect(first.stores.mode()).toBe('stopped')

    expect(reloaded.session.size).toBe(0)
  })

  it('retries failed writes when the page is hidden or closed', async () => {
    const tab = browserProfile().tab()
    await tab.boot.prepare()
    const flush = vi.spyOn(tab.stores, 'flush')
    tab.emit('visibilitychange')
    tab.emit('pagehide')
    expect(flush).toHaveBeenCalledTimes(2)
  })

  it('reloads when a newer version needs the database', async () => {
    const profile = browserProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    await new Promise<void>((resolve) => {
      const request = profile.indexedDB.open('witnesswork-stores', 2)
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
    })
    expect(tab.reload).toHaveBeenCalledTimes(1)
  })

  it('waits to reload a page in the back/forward cache until it’s shown', async () => {
    const profile = browserProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    tab.emit('pagehide')
    await new Promise<void>((resolve) => {
      const request = profile.indexedDB.open('witnesswork-stores', 2)
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
    })
    expect(tab.reload).not.toHaveBeenCalled()
    tab.emit('pageshow')
    expect(tab.reload).toHaveBeenCalledTimes(1)
  })

  it('wipes the stores and the secure key/value store', async () => {
    const profile = browserProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    tab.stores.set('mmkv.default', 'contacts', 'x')
    await tab.secureKv.set('session', { id: 1 })
    tab.photos.put('photo-1', new Blob(['x']))
    await tab.photos.settled()
    await tab.boot.clearAllWebData()

    const photos = createWebPhotoStore({ indexedDB: profile.indexedDB })
    await photos.ready()
    expect(photos.list()).toEqual([])
    const fresh = createStoreDatabase({ indexedDB: profile.indexedDB })
    await fresh.hydrate()
    expect(fresh.keys('mmkv.default')).toEqual([])
    expect(await tab.secureKv.get('session')).toBeUndefined()
  })

  it('says whether the stores hold anything', async () => {
    const profile = browserProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    expect(tab.boot.hasLocalData()).toBe(false)
    tab.stores.set('mmkv.default', 'contacts', 'x')
    expect(tab.boot.hasLocalData()).toBe(true)
  })

  it('wipes the stores before the secure key/value store, where the pending mark is', async () => {
    const profile = browserProfile()
    const tab = profile.tab()
    await tab.boot.prepare()
    tab.stores.set('mmkv.default', 'contacts', 'x')
    await tab.stores.flush()
    await tab.boot.markWipePending()
    let pendingWhileStoresWiped: unknown
    const wipe = tab.stores.wipe
    tab.stores.wipe = async () => {
      await wipe()
      pendingWhileStoresWiped = await tab.secureKv.get('wipe-pending')
    }

    await tab.boot.clearAllWebData()

    expect(pendingWhileStoresWiped).toBe(true)
    expect(await tab.secureKv.get('wipe-pending')).toBeUndefined()
  })

  it('finishes a wipe a closed tab left pending, then reloads', async () => {
    const profile = browserProfile()

    const closed = profile.tab()
    await closed.stores.hydrate()
    closed.stores.set('mmkv.default', 'contacts', 'x')
    await closed.stores.flush()
    await closed.secureKv.set('sealed:account-key', { v: 1 })
    await closed.boot.markWipePending()
    closed.stores.close()
    closed.secureKv.close()

    const next = profile.tab()
    const launched = next.boot.prepare().then(() => 'launched')
    await vi.waitFor(() => expect(next.reload).toHaveBeenCalledTimes(1))
    expect(
      await Promise.race([
        launched,
        new Promise((resolve) => setTimeout(() => resolve('waiting'), 20)),
      ])
    ).toBe('waiting')

    const fresh = createStoreDatabase({ indexedDB: profile.indexedDB })
    await fresh.hydrate()
    expect(fresh.keys('mmkv.default')).toEqual([])
    expect(await next.secureKv.get('sealed:account-key')).toBeUndefined()
    expect(await next.secureKv.get('wipe-pending')).toBeUndefined()
  })

  it('notes that data made before anyone signs in is nobody’s, only on a clean start', async () => {
    const profile = browserProfile()
    const first = profile.tab()
    await first.boot.prepare()
    expect(await first.secureKv.get('data-owner')).toBe('')

    const other = browserProfile()
    const before = other.tab()
    await before.stores.hydrate()
    before.stores.set('mmkv.default', 'contacts', 'x')
    await before.stores.flush()
    before.stores.close()
    const next = other.tab()
    await next.boot.prepare()
    expect(await next.secureKv.get('data-owner')).toBeUndefined()

    const third = browserProfile()
    const owned = third.tab()
    await owned.secureKv.set('data-owner', 'acct-a')
    await owned.boot.prepare()
    expect(await owned.secureKv.get('data-owner')).toBe('acct-a')
  })

  it('asks for persistent storage only when the signed-in app asks, once, and only in the active tab', async () => {
    const storage = () =>
      ({
        persisted: vi.fn(async () => false),
        persist: vi.fn(async () => false),
        estimate: vi.fn(async () => ({ usage: 1, quota: 2 })),
      }) as unknown as StorageManager
    const profile = browserProfile()
    const activeStorage = storage()
    const active = profile.tab(undefined, activeStorage)
    await active.boot.prepare()
    expect(activeStorage.persist).not.toHaveBeenCalled()
    expect(await active.boot.storageStatus()).toBeUndefined()

    active.boot.requestPersistence()
    active.boot.requestPersistence()
    expect(await active.boot.storageStatus()).toEqual({
      persisted: false,
      usage: 1,
      quota: 2,
    })
    expect(activeStorage.persist).toHaveBeenCalledTimes(1)

    const readOnlyStorage = storage()
    const readOnly = profile.tab(undefined, readOnlyStorage)
    await readOnly.boot.prepare()
    readOnly.boot.requestPersistence()
    expect(readOnlyStorage.persisted).not.toHaveBeenCalled()
    expect(readOnlyStorage.persist).not.toHaveBeenCalled()
  })

  it('tracks active writer ownership across boot, standby, takeover, and wipe', async () => {
    const profile = browserProfile()
    const first = profile.tab()
    expect(first.boot.isActiveWriter()).toBe(false)

    await first.boot.prepare()
    expect(first.boot.isActiveWriter()).toBe(true)
    const firstEpoch = first.boot.writerEpoch()
    expect(firstEpoch).toBeGreaterThan(0)

    const standby = profile.tab()
    await standby.boot.prepare()
    expect(standby.boot.isActiveWriter()).toBe(false)

    standby.boot.takeOverHere()
    const second = profile.tab(standby.session)
    await second.boot.prepare()
    await vi.waitFor(() => expect(first.boot.isActiveWriter()).toBe(false))
    expect(first.boot.writerEpoch()).toBeGreaterThan(firstEpoch)
    expect(second.boot.isActiveWriter()).toBe(true)

    await second.boot.clearAllWebData()
    expect(second.boot.isActiveWriter()).toBe(false)
  })
})
