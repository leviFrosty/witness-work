import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({
  open: true,
  mmkv: new Map<string, string | boolean>(),
  asyncStorage: new Map<string, string>(),
  asyncSets: [] as string[],
  asyncGets: [] as string[],
}))

vi.mock('react-native-mmkv', () => ({
  MMKV: class {
    get size() {
      return disk.open ? disk.mmkv.size : 0
    }
    getBoolean(key: string) {
      const value = disk.open ? disk.mmkv.get(key) : undefined
      return typeof value === 'boolean' ? value : undefined
    }
    getString(key: string) {
      const value = disk.open ? disk.mmkv.get(key) : undefined
      return typeof value === 'string' ? value : undefined
    }
    contains(key: string) {
      return disk.open && disk.mmkv.has(key)
    }
    set(key: string, value: string | boolean) {
      if (!disk.open) throw new Error(`Failed to set ${key}!`)
      disk.mmkv.set(key, value)
    }
    delete(key: string) {
      if (disk.open) disk.mmkv.delete(key)
    }
    clearAll() {
      if (disk.open) disk.mmkv.clear()
    }
    trim() {}
  },
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getAllKeys: () => Promise.resolve([...disk.asyncStorage.keys()]),
    getItem: (key: string) => {
      disk.asyncGets.push(key)
      return Promise.resolve(disk.asyncStorage.get(key) ?? null)
    },
    setItem: (key: string, value: string) => {
      disk.asyncSets.push(key)
      disk.asyncStorage.set(key, value)
      return Promise.resolve()
    },
    removeItem: (key: string) => {
      disk.asyncStorage.delete(key)
      return Promise.resolve()
    },
  },
}))

vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { addBreadcrumb: vi.fn(), captureException: vi.fn() },
}))

async function launch() {
  vi.resetModules()
  disk.asyncSets = []
  disk.asyncGets = []
  const mmkv = await import('@/stores/mmkv')
  const calendarSync = await import('@/stores/calendarSync')
  return { ...mmkv, ...calendarSync }
}

beforeEach(() => {
  disk.open = true
  disk.mmkv = new Map()
  disk.asyncStorage = new Map()
  disk.asyncSets = []
  disk.asyncGets = []
})

describe('useCalendarSync persistence', () => {
  it('writes to MMKV after fresh-install migration completes without reload', async () => {
    const firstLaunch = await launch()
    expect(firstLaunch.hasMigratedFromAsyncStorage()).toBeFalsy()

    await expect(firstLaunch.migrateFromAsyncStorage()).resolves.toBe(false)
    expect(firstLaunch.hasMigratedFromAsyncStorage()).toBe(true)

    firstLaunch.useCalendarSync.setState({
      enabled: true,
      promptAnswered: true,
    })

    expect(disk.mmkv.has('calendar-sync')).toBe(true)
    expect(disk.asyncSets).toEqual([])
    expect(disk.asyncStorage.has('calendar-sync')).toBe(false)

    const secondLaunch = await launch()
    expect(secondLaunch.useCalendarSync.getState()).toMatchObject({
      enabled: true,
      promptAnswered: true,
    })
  })

  it('does not read or write AsyncStorage on a locked pre-unlock launch', async () => {
    const saved = JSON.stringify({
      state: { enabled: true, optedOut: false },
      version: 0,
    })
    disk.mmkv.set('hasMigratedFromAsyncStorage', true)
    disk.mmkv.set('calendar-sync', saved)
    disk.asyncStorage.set(
      'calendar-sync',
      JSON.stringify({ state: { enabled: false, optedOut: true }, version: 0 })
    )
    disk.open = false

    const lockedLaunch = await launch()
    expect(lockedLaunch.isStorageLocked()).toBe(true)
    expect(disk.asyncGets).toEqual([])
    expect(lockedLaunch.useCalendarSync.getState()).toMatchObject({
      enabled: false,
      optedOut: false,
    })

    lockedLaunch.useCalendarSync.setState({ optedOut: true })
    expect(disk.asyncSets).toEqual([])

    disk.open = true
    lockedLaunch.useCalendarSync.setState({ optedOut: true })
    expect(disk.asyncSets).toEqual([])
    expect(disk.mmkv.get('calendar-sync')).toBe(saved)

    const unlockedLaunch = await launch()
    expect(unlockedLaunch.isStorageLocked()).toBe(false)
    expect(unlockedLaunch.useCalendarSync.getState()).toMatchObject({
      enabled: true,
      optedOut: false,
    })
  })
})
