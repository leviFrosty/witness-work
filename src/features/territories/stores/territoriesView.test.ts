import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => new Map<string, string>())

vi.mock('@/stores/mmkv', () => ({
  MmkvStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  },
}))

import { useTerritoriesView } from '@/features/territories/stores/territoriesView'

describe('useTerritoriesView', () => {
  beforeEach(() => {
    useTerritoriesView.getState().reset()
  })

  it('drops a saved sort or filter it does not know', async () => {
    storage.set(
      'territories-view',
      JSON.stringify({
        state: {
          sort: 'distance',
          direction: 'sideways',
          filters: ['shared', 'overdue'],
        },
        version: 0,
      })
    )
    await useTerritoriesView.persist.rehydrate()
    expect(useTerritoriesView.getState()).toMatchObject({
      sort: 'recent',
      direction: 'desc',
      filters: ['overdue'],
    })
  })
})
