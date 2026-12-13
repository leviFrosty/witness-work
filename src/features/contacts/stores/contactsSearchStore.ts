import { create } from 'zustand'

type ContactsSearchState = {
  search: string
  sharedOnly: boolean
  setSearch: (value: string) => void
  setSharedOnly: (value: boolean) => void
  toggleSharedOnly: () => void
  reset: () => void
}

const useContactsSearchStore = create<ContactsSearchState>((set) => ({
  search: '',
  sharedOnly: false,
  setSearch: (value) => set({ search: value }),
  setSharedOnly: (value) => set({ sharedOnly: value }),
  toggleSharedOnly: () => set((state) => ({ sharedOnly: !state.sharedOnly })),
  reset: () => set({ search: '', sharedOnly: false }),
}))

export default useContactsSearchStore
