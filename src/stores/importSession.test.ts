import { beforeEach, describe, expect, it } from 'vitest'
import {
  hasSessionImport,
  recordImport,
  removeImportEntry,
  summarizeImportMethods,
  useImportSession,
} from '@/stores/importSession'

describe('importSession store', () => {
  beforeEach(() => {
    useImportSession.setState(useImportSession.getInitialState(), true)
  })

  it('records and summarizes imports per method and source', () => {
    recordImport({
      id: 'prop-1',
      method: 'notes',
      source: 'onboarding',
      kind: 'imported',
      itemCount: 3,
      completedAt: 1000,
    })
    recordImport({
      id: 'prop-2',
      method: 'notes',
      source: 'onboarding',
      kind: 'imported',
      itemCount: 2,
      completedAt: 2000,
    })
    recordImport({
      method: 'mytime',
      source: 'settings',
      kind: 'imported',
      itemCount: 12,
      completedAt: 3000,
    })

    const entries = useImportSession.getState().entries
    expect(summarizeImportMethods(entries, 'onboarding')).toEqual({
      notes: {
        kind: 'imported',
        itemCount: 5,
        completedAt: 2000,
        imports: 2,
      },
    })
    expect(summarizeImportMethods(entries, 'settings')).toEqual({
      mytime: {
        kind: 'imported',
        itemCount: 12,
        completedAt: 3000,
        imports: 1,
      },
    })
    expect(hasSessionImport(entries, 'onboarding')).toBe(true)
    expect(hasSessionImport(entries, 'settings')).toBe(true)
  })

  it('normalizes zero or missing item counts to null', () => {
    recordImport({
      method: 'mytime',
      source: 'onboarding',
      kind: 'imported',
      itemCount: 0,
      completedAt: 1000,
    })
    recordImport({
      method: 'icloud',
      source: 'settings',
      kind: 'restored',
      completedAt: 2000,
    })

    const entries = useImportSession.getState().entries
    expect(summarizeImportMethods(entries, 'onboarding').mytime).toEqual({
      kind: 'imported',
      itemCount: null,
      completedAt: 1000,
      imports: 1,
    })
    expect(summarizeImportMethods(entries, 'settings').icloud).toEqual({
      kind: 'restored',
      itemCount: null,
      completedAt: 2000,
      imports: 1,
    })
  })

  it('deduplicates entries with the same id and removes entries on undo', () => {
    recordImport({
      id: 'prop-1',
      method: 'notes',
      source: 'onboarding',
      kind: 'imported',
      itemCount: 3,
      completedAt: 1000,
    })
    recordImport({
      id: 'prop-1',
      method: 'notes',
      source: 'onboarding',
      kind: 'imported',
      itemCount: 3,
      completedAt: 1500,
    })
    recordImport({
      id: 'prop-2',
      method: 'notes',
      source: 'onboarding',
      kind: 'imported',
      itemCount: 4,
      completedAt: 2000,
    })

    expect(
      summarizeImportMethods(useImportSession.getState().entries, 'onboarding')
        .notes
    ).toEqual({
      kind: 'imported',
      itemCount: 7,
      completedAt: 2000,
      imports: 2,
    })

    removeImportEntry('prop-2')
    expect(
      summarizeImportMethods(useImportSession.getState().entries, 'onboarding')
        .notes
    ).toEqual({
      kind: 'imported',
      itemCount: 3,
      completedAt: 1500,
      imports: 1,
    })

    removeImportEntry('prop-1')
    expect(
      summarizeImportMethods(useImportSession.getState().entries, 'onboarding')
    ).toEqual({})
    expect(
      hasSessionImport(useImportSession.getState().entries, 'onboarding')
    ).toBe(false)
  })
})
