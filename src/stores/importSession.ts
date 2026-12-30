import { create } from 'zustand'

export type ImportMethod =
  | 'phone_contacts'
  | 'notes'
  | 'paper'
  | 'mytime'
  | 'icloud'
  | 'backup_json'
  | 'other_phone'
  | 'passkey'
  | 'recovery_key'

export type ImportSource = 'onboarding' | 'settings'

export type ImportOutcomeKind = 'imported' | 'restored' | 'synced' | 'signed_in'

export interface ImportSessionEntry {
  id?: string
  method: ImportMethod
  source: ImportSource
  kind: ImportOutcomeKind
  itemCount: number | null
  completedAt: number
}

export interface ImportMethodSummary {
  kind: ImportOutcomeKind
  itemCount: number | null
  completedAt: number
  imports: number
}

interface ImportSessionState {
  entries: ImportSessionEntry[]
}

export const useImportSession = create<ImportSessionState>()(() => ({
  entries: [],
}))

export function recordImport(
  input: Omit<ImportSessionEntry, 'completedAt' | 'itemCount'> & {
    itemCount?: number | null
    completedAt?: number
  }
): void {
  const entry: ImportSessionEntry = {
    ...(input.id ? { id: input.id } : {}),
    method: input.method,
    source: input.source,
    kind: input.kind,
    itemCount:
      typeof input.itemCount === 'number' && input.itemCount > 0
        ? input.itemCount
        : null,
    completedAt: input.completedAt ?? Date.now(),
  }
  useImportSession.setState(({ entries }) => {
    if (entry.id) {
      const idx = entries.findIndex((existing) => existing.id === entry.id)
      if (idx >= 0) {
        const next = [...entries]
        next[idx] = entry
        return { entries: next }
      }
    }
    return { entries: [...entries, entry] }
  })
}

export function removeImportEntry(id: string): void {
  useImportSession.setState(({ entries }) => {
    if (!entries.some((entry) => entry.id === id)) return { entries }
    return { entries: entries.filter((entry) => entry.id !== id) }
  })
}

export function summarizeImportMethods(
  entries: readonly ImportSessionEntry[],
  source: ImportSource
): Partial<Record<ImportMethod, ImportMethodSummary>> {
  const summaries: Partial<Record<ImportMethod, ImportMethodSummary>> = {}
  for (const entry of entries) {
    if (entry.source !== source) continue
    const prev = summaries[entry.method]
    if (!prev) {
      summaries[entry.method] = {
        kind: entry.kind,
        itemCount: entry.itemCount,
        completedAt: entry.completedAt,
        imports: 1,
      }
      continue
    }
    const newer = entry.completedAt >= prev.completedAt
    const itemCount =
      prev.itemCount !== null || entry.itemCount !== null
        ? (prev.itemCount ?? 0) + (entry.itemCount ?? 0)
        : null
    summaries[entry.method] = {
      kind: newer ? entry.kind : prev.kind,
      itemCount,
      completedAt: Math.max(prev.completedAt, entry.completedAt),
      imports: prev.imports + 1,
    }
  }
  return summaries
}

export function hasSessionImport(
  entries: readonly ImportSessionEntry[],
  source: ImportSource
): boolean {
  return entries.some((entry) => entry.source === source)
}
