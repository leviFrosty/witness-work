import { create } from 'zustand'

export type SavedRowKind = 'time' | 'plan' | 'trip' | 'visit' | 'contact'
type SavedRow = { kind: SavedRowKind; id: string; expires: number }

export const useSavedRow = create<{ pending: SavedRow | null }>(() => ({
  pending: null,
}))

export function markSaved(kind: SavedRowKind, id: string) {
  useSavedRow.setState({ pending: { kind, id, expires: Date.now() + 2500 } })
}

export function takeSavedRow(row: SavedRow) {
  if (useSavedRow.getState().pending !== row) return false
  useSavedRow.setState({ pending: null })
  return Date.now() < row.expires
}
