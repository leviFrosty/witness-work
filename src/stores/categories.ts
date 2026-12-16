import { syncTimestamp } from '@/lib/syncClock'
import { stampPastTombstone, withoutTombstones } from '@/lib/syncTombstones'
import { create } from 'zustand'
import { combine, createJSONStorage } from 'zustand/middleware'
import { keepPersistedState, persist } from '@/stores/persist'
import { Category, CategoryTombstone } from '@/types/category'
import { PersistStorage } from '@/stores/mmkv'

const initialState = {
  categories: [] as Category[],

  deletedCategories: [] as CategoryTombstone[],
}

export const useCategories = create(
  persist(
    combine(initialState, (set) => ({
      set,
      addCategory: (category: Category) =>
        set(({ categories, deletedCategories }) => {
          const existing = categories.find((c) => c.id === category.id)
          if (existing) return {}

          return {
            categories: [
              ...categories,
              {
                ...category,
                updatedAt: stampPastTombstone(deletedCategories, category.id),
              },
            ],
            deletedCategories: withoutTombstones(
              deletedCategories,
              new Set([category.id])
            ),
          }
        }),
      updateCategory: (category: Partial<Category> & { id: string }) =>
        set(({ categories }) => ({
          categories: categories.map((c) => {
            if (c.id !== category.id) return c

            if (c.builtin) {
              const {
                name: _dropName,
                builtin: _dropBuiltin,
                id: _dropId,
                ...rest
              } = category
              return { ...c, ...rest, updatedAt: syncTimestamp(c.updatedAt) }
            }
            return { ...c, ...category, updatedAt: syncTimestamp(c.updatedAt) }
          }),
        })),
      deleteCategory: (id: string) =>
        useCategories.getState().deleteCategories([id]),
      deleteCategories: (ids: string[]) =>
        set(({ categories, deletedCategories }) => {
          if (!ids.length) return {}
          const targets = new Set(ids)
          const removed: Category[] = []
          const kept: Category[] = []
          for (const category of categories) {
            if (targets.has(category.id) && !category.builtin)
              removed.push(category)
            else kept.push(category)
          }
          if (!removed.length) return {}
          const removedIds = new Set(removed.map((c) => c.id))
          return {
            categories: kept,
            deletedCategories: [
              ...deletedCategories.filter((t) => !removedIds.has(t.id)),
              ...removed.map((found) => ({
                id: found.id,
                deletedAt: syncTimestamp(found.updatedAt),
                ...(found.legacyIds ? { legacyIds: found.legacyIds } : {}),
              })),
            ],
          }
        }),
      _WARNING_forceDeleteCategories: () =>
        set({ categories: [], deletedCategories: [] }),
    })),
    {
      name: 'categories',
      storage: createJSONStorage(() => PersistStorage),
      version: 0,
      migrate: keepPersistedState,
    }
  )
)

export default useCategories
