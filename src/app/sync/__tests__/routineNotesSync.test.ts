import { describe, expect, it } from 'vitest'
import { foldRemotePayloads } from '@/app/sync/foldRemotePayloads'
import { mergePayload } from '@/app/sync/merge'
import {
  dropUnreadableRecords,
  payloadSchema,
} from '@/app/sync/payloadValidation'
import type { RoutineNote } from '@/types/routine'

const emptyLocal = (routineNotes: RoutineNote[] = []) => ({
  contacts: [],
  deletedContacts: [],
  customFieldDefs: [],
  deletedCustomFieldDefs: [],
  conversations: [],
  deletedConversations: [],
  serviceReports: {},
  dayPlans: [],
  recurringPlans: [],
  deletedServiceReports: [],
  categories: [],
  deletedCategories: [],
  vehicles: [],
  fuels: [],
  fuelPrices: [],
  vehicleSetups: [],
  trips: [],
  deletedMileageRecords: [],
  pets: [],
  petRooms: [],
  deletedPetRecords: [],
  routineEntries: [],
  readingPlans: [],
  routineNotes,
  deletedRoutineRecords: [],
  preferencesValues: {},
  preferenceUpdatedAt: {},
  profileValues: {},
  profileUpdatedAt: {},
})

describe('routineNotes sync', () => {
  const remoteNote: RoutineNote = {
    id: 'note:worship:2026-12-21',
    habit: 'worship',
    on: '2026-12-23',
    note: 'Invite the Millers',
    updatedAt: 2000,
  }
  const payload = {
    version: 1,
    writtenAt: 2000,
    deviceId: 'device-b',
    contactStore: { contacts: [], deletedContacts: [] },
    conversationStore: { conversations: [] },
    serviceReportStore: {
      serviceReports: {},
      dayPlans: [],
      recurringPlans: [],
    },
    routineStore: {
      routineEntries: [],
      readingPlans: [],
      routineNotes: [remoteNote],
      deletedRoutineRecords: [],
    },
    preferencesStore: { values: {}, updatedAt: {} },
  }
  it('keeps existing notes when an older peer has no notes field', () => {
    const legacy = {
      ...payload,
      routineStore: { routineEntries: [], readingPlans: [] },
    }
    expect(payloadSchema.safeParse(legacy).success).toBe(true)
    expect(mergePayload(emptyLocal([remoteNote]), legacy).routineNotes).toEqual(
      [remoteNote]
    )
    expect(
      foldRemotePayloads([legacy, payload])?.routineStore?.routineNotes
    ).toEqual([remoteNote])
  })

  it('rejects mismatched event ids and invalid dates without losing other notes', () => {
    const routineNotes = [
      remoteNote,
      { ...remoteNote, on: '2026-12-30' },
      { ...remoteNote, on: '2026-02-31' },
    ]
    const invalid = {
      ...payload,
      routineStore: { ...payload.routineStore, routineNotes },
    }
    expect(dropUnreadableRecords(invalid)).not.toHaveLength(0)
    expect(invalid.routineStore.routineNotes).toEqual([remoteNote])
  })

  it('validates, merges, and tombstones routineNotes across sync peers', () => {
    expect(payloadSchema.safeParse(payload).success).toBe(true)

    const merged = mergePayload(emptyLocal(), payload)
    expect(merged.changed).toBe(true)
    expect(merged.routineNotes).toEqual([remoteNote])

    const deleted = mergePayload(emptyLocal([remoteNote]), {
      ...payload,
      writtenAt: 3000,
      routineStore: {
        routineEntries: [],
        readingPlans: [],
        routineNotes: [],
        deletedRoutineRecords: [{ id: remoteNote.id, deletedAt: 2500 }],
      },
    })
    expect(deleted.routineNotes).toEqual([])
  })
})
