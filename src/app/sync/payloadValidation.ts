import { z } from 'zod'
import { isDayKey } from '@/lib/dayKeys'
import { routineNoteId } from '@/lib/routine/notes'
import { publishers } from '@/constants/publisher'
import { PET_SPECIES_IDS } from '@/types/pet'
import { READING_PLAN_KINDS, ROUTINE_HABITS } from '@/types/routine'
import { entryTimestampKey } from '@/lib/syncPreferencePolicy'
import { splitSyncId } from '@/features/territories/lib/personalSync'
import {
  bibleStudyFlagSchema,
  dateStringSchema as date,
  recordIdSchema as id,
  timestampSchema as timestamp,
} from '@/lib/recordValidation'

const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const record = z
  .object({
    id,
    updatedAt: timestamp.optional(),
    legacyIds: z.array(id).optional(),
  })
  .passthrough()
const avatar = z.object({
  type: z.enum(['image', 'emoji', 'none']),
  value: z.string(),
  revision: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
})
const contact = record.extend({
  name: z.string(),
  createdAt: date.optional(),
  phone: z.string().optional(),
  phoneRegionCode: z.string().optional(),
  email: z.string().optional(),
  gender: z.enum(['male', 'female', 'unknown']).optional(),
  consentGivenAt: date.optional(),
  redacted: z.boolean().optional(),
  readdedAt: timestamp.optional(),
  detailsRetainUntil: timestamp.optional(),
  isFavorite: z.boolean().optional(),
  userDraggedCoordinate: z.boolean().optional(),
  avatarBackground: z.string().nullable().optional(),
  heroBackground: z.string().nullable().optional(),
  avatar: avatar.optional(),
  customFields: z.record(z.string(), z.string()).optional(),
  address: z
    .object({
      line1: z.string().optional(),
      line2: z.string().optional(),
      city: z.string().optional(),
      state: z.string().optional(),
      zip: z.string().optional(),
      country: z.string().optional(),
    })
    .optional(),
  coordinate: z
    .object({ latitude: z.number().finite(), longitude: z.number().finite() })
    .optional(),
  dismissedUntil: date.optional(),
  dismissedNotificationId: z.string().optional(),
  avatarMeta: z
    .object({
      width: z.number().finite(),
      height: z.number().finite(),
      fileSize: z.number().finite().optional(),
      capturedAt: date.optional(),
      croppedAt: date.optional(),
    })
    .optional(),
})
const notification = z.object({ id: z.string(), date })
const visit = record.extend({
  contact: z.object({ id }),
  date,
  isBibleStudy: bibleStudyFlagSchema,
  note: z.string().optional(),
  notAtHome: z.boolean().optional(),
  receivedAt: timestamp.optional(),
  customFields: z.record(z.string(), z.string()).optional(),
  followUp: z
    .object({
      date,
      notifyMe: z.boolean(),
      topic: z.string().optional(),
      dismissed: z.boolean().optional(),
      notifications: z.array(notification).optional(),
      reminderOffsetMinutes: z.number().finite().nonnegative().optional(),
      buddies: z.array(z.string()).optional(),
      autoReschedule: z.boolean().optional(),
      autoRescheduledFrom: date.optional(),
      autoRescheduledAt: timestamp.optional(),
      autoRescheduleCount: z.number().int().nonnegative().optional(),
      autoRescheduleSkippedAt: timestamp.optional(),
    })
    .passthrough()
    .optional(),
})
const timeEntry = record.extend({
  date,
  hours: z.number().finite(),
  minutes: z.number().finite(),
  categoryId: id.optional(),
  tag: z.string().optional(),
  credit: z.boolean().optional(),
  rollover: z.boolean().optional(),
  rolloverGroupId: id.optional(),
  note: z.string().optional(),
  ldc: z.boolean().optional(),
})
const location = z.object({
  name: z.string().optional(),
  address: z.string().optional(),
  latitude: z.number().finite().optional(),
  longitude: z.number().finite().optional(),
})
const plan = record.extend({
  date,
  minutes: z.number().finite(),
  categoryId: id.optional(),
  startTimeInMinutes: z.number().finite().optional(),
  anytime: z.boolean().optional(),
  notifyMe: z.boolean().optional(),
  title: z.string().optional(),
  note: z.string().optional(),
  buddies: z.array(z.string()).optional(),
  buddyRsvpRev: z.number().finite().optional(),
  buddyShare: z
    .object({
      from: z.string(),
      shareId: z.string(),
      rev: z.number().finite().optional(),
      ownMinutes: z.literal(true).optional(),
    })
    .optional(),
  location: location.optional(),
  source: z.enum(['manual', 'recommendation']).optional(),
  notifications: z.array(notification).optional(),
  reminderOffsetMinutes: z.number().finite().nonnegative().optional(),
})
const recurring = record.extend({
  seriesBuddies: z.array(z.string()).optional(),
  buddyDates: z.record(dateKey, z.array(z.string())).optional(),
  buddySeriesId: id.optional(),
  startDate: date,
  minutes: z.number().finite(),
  categoryId: id.optional(),
  note: z.string().optional(),
  title: z.string().optional(),
  location: location.optional(),
  startTimeInMinutes: z.number().finite().optional(),
  anytime: z.boolean().optional(),
  notifyMe: z.boolean().optional(),
  reminderOffsetMinutes: z.number().finite().nonnegative().optional(),
  recurrence: z.object({
    frequency: z.number().int().min(0).max(3),
    interval: z.number().int().positive(),
    endDate: date.nullable(),
    monthlyByWeekdayConfig: z
      .object({
        weekday: z.number().int().min(0).max(6),
        weekOfMonth: z.number().int(),
      })
      .optional(),
  }),
  deletedDates: z.array(date).optional(),
  overrides: z
    .array(
      z
        .object({
          date,
          minutes: z.number().finite(),
          note: z.string().optional(),
          startTimeInMinutes: z.number().finite().optional(),
          anytime: z.boolean().optional(),
        })
        .passthrough()
    )
    .optional(),
})
const tombstone = z.object({
  id,
  deletedAt: timestamp,
  legacyIds: z.array(id).optional(),
  importUndone: z.literal(true).optional(),
})
const territoryRecordId = z
  .string()
  .max(200)
  .refine((value) => splitSyncId(value) !== null)
const territoryRecord = z
  .object({
    id: territoryRecordId,
    kind: z.string().min(1).max(40),
    data: z.record(z.string(), z.unknown()),
    updatedAt: timestamp,
  })
  .passthrough()
const territoryTombstone = z
  .object({ id: territoryRecordId, deletedAt: timestamp })
  .passthrough()
const customFieldDef = record.extend({
  label: z.string(),
  order: z.number().finite(),
  createdAt: timestamp,
  archived: z.boolean().optional(),
  type: z.enum(['text', 'number', 'date', 'url']).optional(),
})
const category = record.extend({
  name: z.string(),
  isCredit: z.boolean(),
  builtin: z.boolean().optional(),
})
const vehicle = record.extend({
  name: z.string(),
  archived: z.boolean().optional(),
  createdAt: timestamp,
})
const fuel = record.extend({
  name: z.string(),
  unit: z.string().optional(),
  createdAt: timestamp,
})
const fuelPrice = record.extend({
  fuelId: id,
  effectiveFrom: dateKey,
  pricePerGallon: z.number().finite().nonnegative(),
})
const vehicleSetup = record.extend({
  vehicleId: id,
  effectiveFrom: dateKey,
  fuelId: id.optional(),
  milesPerGallon: z.number().finite().positive().optional(),
})
const trip = record.extend({
  vehicleId: id,
  date: dateKey,
  distanceMiles: z.number().finite().nonnegative(),
  roundTrip: z.boolean().optional(),
  odometerStartMiles: z.number().finite().nonnegative().optional(),
  odometerEndMiles: z.number().finite().nonnegative().optional(),
  note: z.string().optional(),
  createdAt: timestamp,
})

const pet = record.extend({
  species: z.enum(PET_SPECIES_IDS),
  coat: z.string(),
  name: z.string().optional(),
  adoptedOn: dateKey,
  wakes: z.array(dateKey),
  keepsakes: z.array(z.object({ kind: z.string(), on: dateKey })),

  seed: z.string().min(1).max(64).optional(),

  earnedRoomItems: z.array(z.string()).optional(),

  purchases: z.array(z.unknown()).optional(),
  updatedAt: timestamp,
})
const routineEntry = record.extend({
  habit: z.enum(ROUTINE_HABITS),
  on: dateKey,
  run: id.optional(),
  portions: z.array(z.number().int().nonnegative()).optional(),
  updatedAt: timestamp,
})
const routineNote = record
  .extend({
    habit: z.enum(ROUTINE_HABITS),
    on: dateKey,
    note: z.string().optional(),
    updatedAt: timestamp,
  })
  .refine(
    ({ id, habit, on }) => isDayKey(on) && id === routineNoteId(habit, on)
  )
const readingPlan = record.extend({
  kind: z.enum(READING_PLAN_KINDS),
  startBook: z.number().int().nonnegative().optional(),
  endBook: z.number().int().nonnegative().optional(),
  chaptersPerDay: z.number().int().positive().optional(),
  versesPerDay: z.number().int().positive().optional(),
  startedOn: dateKey,
  finishBy: dateKey.optional(),
  finishedOn: dateKey.optional(),
  updatedAt: timestamp,
})
const petRoom = record.extend({
  window: z.object({ time: z.string(), season: z.string() }),
  wallColor: z.string(),
  wallPattern: z.string(),
  wallColors: z.record(z.string(), z.string()).optional(),
  floor: z.string(),
  bed: z.string(),
  shelf: z.string(),
  lamp: z.string(),
  study: z.string().optional(),
  sign: z.string(),

  hat: z.string().optional(),
  updatedAt: timestamp,
})
const values = z.object({
  values: z.record(z.string(), z.unknown()),
  updatedAt: z.record(z.string(), timestamp).optional().default({}),
})

export const payloadSchema = z.object({
  calibratedClock: z.boolean().optional(),
  version: z.number().int().positive(),
  writtenAt: timestamp,
  deviceId: z.string().min(1),
  deviceName: z.string().optional(),

  resetEpoch: z
    .object({
      id,
      at: timestamp,
      deviceId: z.string().min(1),
      deviceName: z.string().optional(),
    })
    .optional(),

  revenueCat: z.unknown().optional(),
  contactStore: z.object({
    contacts: z.array(contact),
    deletedContacts: z.array(contact),
    customFieldDefs: z.array(customFieldDef).optional(),
    deletedCustomFieldDefs: z.array(tombstone).optional(),
  }),
  conversationStore: z.object({
    conversations: z.array(visit),
    deletedConversations: z.array(tombstone).optional(),
    conversationFieldDefs: z.array(customFieldDef).optional(),
    deletedConversationFieldDefs: z.array(tombstone).optional(),
    explicitFollowUps: z.boolean().optional(),
  }),
  serviceReportStore: z.object({
    serviceReports: z.record(
      z.string(),
      z.record(z.string(), z.array(timeEntry))
    ),
    dayPlans: z.array(plan),
    recurringPlans: z.array(recurring),
    deletedServiceReports: z.array(tombstone).optional(),

    deletedDayPlans: z.array(tombstone).optional(),
    deletedRecurringPlans: z.array(tombstone).optional(),
    additivePlans: z.boolean().optional(),
  }),
  categoryStore: z
    .object({
      categories: z.array(category),
      deletedCategories: z.array(tombstone).optional(),
    })
    .optional(),
  mileageStore: z
    .object({
      vehicles: z.array(vehicle),
      fuels: z.array(fuel),
      fuelPrices: z.array(fuelPrice),
      vehicleSetups: z.array(vehicleSetup),
      trips: z.array(trip),
      deletedMileageRecords: z.array(tombstone).optional(),
    })
    .optional(),
  petStore: z
    .object({
      pets: z.array(pet),
      petRooms: z.array(petRoom),
      deletedPetRecords: z.array(tombstone).optional(),
    })
    .optional(),
  routineStore: z
    .object({
      routineEntries: z.array(routineEntry),
      readingPlans: z.array(readingPlan),
      routineNotes: z.array(routineNote).optional(),
      deletedRoutineRecords: z.array(tombstone).optional(),
    })
    .optional(),
  territoryStore: z
    .object({
      territoryRecords: z.array(territoryRecord),
      deletedTerritoryRecords: z.array(territoryTombstone).optional(),
    })
    .optional(),
  preferencesStore: values,
  profileStore: values.optional(),
})

const recordLists: Record<string, Record<string, z.ZodTypeAny>> = {
  contactStore: {
    contacts: contact,
    deletedContacts: contact,
    customFieldDefs: customFieldDef,
    deletedCustomFieldDefs: tombstone,
  },
  conversationStore: {
    conversations: visit,
    deletedConversations: tombstone,
    conversationFieldDefs: customFieldDef,
    deletedConversationFieldDefs: tombstone,
  },
  serviceReportStore: {
    dayPlans: plan,
    recurringPlans: recurring,
    deletedServiceReports: tombstone,
    deletedDayPlans: tombstone,
    deletedRecurringPlans: tombstone,
  },
  categoryStore: { categories: category, deletedCategories: tombstone },
  mileageStore: {
    vehicles: vehicle,
    fuels: fuel,
    fuelPrices: fuelPrice,
    vehicleSetups: vehicleSetup,
    trips: trip,
    deletedMileageRecords: tombstone,
  },
  petStore: { pets: pet, petRooms: petRoom, deletedPetRecords: tombstone },
  routineStore: {
    routineEntries: routineEntry,
    readingPlans: readingPlan,
    routineNotes: routineNote,
    deletedRoutineRecords: tombstone,
  },
  territoryStore: {
    territoryRecords: territoryRecord,
    deletedTerritoryRecords: territoryTombstone,
  },
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function removeNull(root: unknown, path: PropertyKey[]): boolean {
  let parent = root
  for (const key of path.slice(0, -1)) {
    if (!parent || typeof parent !== 'object' || typeof key === 'symbol')
      return false
    parent = (parent as Record<string | number, unknown>)[key]
  }
  const key = path.at(-1)
  if (
    !isMap(parent) ||
    key === undefined ||
    typeof key === 'symbol' ||
    parent[key] !== null
  )
    return false
  delete parent[key]
  return true
}

function entryProblems(
  entry: unknown,
  schema: z.ZodTypeAny,
  path: string
): string[] {
  for (;;) {
    const result = schema.safeParse(entry)
    if (result.success) return []
    const { issues } = result.error
    if (!issues.filter((issue) => removeNull(entry, issue.path)).length)
      return issues.map((issue) => {
        const fields = issue.path.filter((key) => typeof key === 'string')
        return `${[path, ...fields].join('.')}:${issue.code}`
      })
  }
}

function readableEntries(
  list: unknown[],
  schema: z.ZodTypeAny,
  path: string,
  dropped: string[]
): unknown[] {
  return list.filter((entry) => {
    const problems = entryProblems(entry, schema, path)
    for (const problem of problems)
      if (!dropped.includes(problem)) dropped.push(problem)
    return problems.length === 0
  })
}

export function dropUnreadableRecords(payload: unknown): string[] {
  const dropped: string[] = []
  if (!isMap(payload)) return dropped
  for (const [storeKey, lists] of Object.entries(recordLists)) {
    const store = payload[storeKey]
    if (!isMap(store)) continue
    for (const [listKey, schema] of Object.entries(lists)) {
      const list = store[listKey]
      if (Array.isArray(list))
        store[listKey] = readableEntries(
          list,
          schema,
          `${storeKey}.${listKey}`,
          dropped
        )
    }
  }
  for (const storeKey of ['preferencesStore', 'profileStore']) {
    const store = payload[storeKey]
    const stamps = isMap(store) ? store.updatedAt : undefined
    if (!isMap(stamps)) continue
    for (const [key, stamp] of Object.entries(stamps))
      if (!timestamp.safeParse(stamp).success) {
        delete stamps[key]
        dropped.push(`${storeKey}.updatedAt.${key}`)
      }
  }
  const reports = isMap(payload.serviceReportStore)
    ? payload.serviceReportStore.serviceReports
    : undefined
  if (isMap(reports))
    for (const months of Object.values(reports)) {
      if (!isMap(months)) continue
      for (const [month, list] of Object.entries(months))
        if (Array.isArray(list))
          months[month] = readableEntries(
            list,
            timeEntry,
            'serviceReportStore.serviceReports',
            dropped
          )
    }
  return dropped
}

export function countRecords(payload: unknown): number {
  if (!isMap(payload)) return 0
  let count = 0
  for (const [storeKey, lists] of Object.entries(recordLists)) {
    const store = payload[storeKey]
    if (!isMap(store)) continue
    for (const listKey of Object.keys(lists)) {
      const list = store[listKey]
      if (Array.isArray(list)) count += list.length
    }
  }
  const reports = isMap(payload.serviceReportStore)
    ? payload.serviceReportStore.serviceReports
    : undefined
  if (isMap(reports))
    for (const months of Object.values(reports)) {
      if (!isMap(months)) continue
      for (const list of Object.values(months))
        if (Array.isArray(list)) count += list.length
    }
  return count
}

function dropValue(
  store: { values: Record<string, unknown>; updatedAt: Record<string, number> },
  key: string
): void {
  delete store.values[key]
  for (const stamp of Object.keys(store.updatedAt))
    if (stamp === key || stamp.startsWith(entryTimestampKey(key, '')))
      delete store.updatedAt[stamp]
}

const publisher = z.enum(publishers)
const offset = z.object({
  amount: z.number().finite().nonnegative().optional(),
  unit: z
    .enum(['minutes', 'hours', 'days', 'weeks', 'months', 'years'])
    .optional(),
})

const textFilter = z.object({
  kind: z.enum(['city', 'state', 'zip', 'name', 'phone', 'email']),
  op: z.enum(['equals', 'contains', 'startsWith', 'isSet', 'notSet']),
  value: z.string(),
})
const filter = z.union([
  textFilter,
  z.object({
    kind: z.literal('customField'),
    defId: id,
    op: z.enum([
      'equals',
      'contains',
      'startsWith',
      'isSet',
      'notSet',
      'gt',
      'lt',
    ]),
    value: z.string(),
  }),
  z.object({ kind: z.literal('pinStaleness'), value: z.string() }),
  z.object({
    kind: z.enum([
      'isFavorite',
      'hasStudy',
      'isActiveStudy',
      'hasFollowUp',
      'noFollowUp',
      'followUpOverdue',
    ]),
  }),
])

const savedContactView = z.object({
  name: z.string(),
  order: z.number().finite(),
  createdAt: timestamp,
  filters: z.array(filter),
  sort: z.string().min(1),
  direction: z.enum(['asc', 'desc']),
})

const preferenceShapes = z
  .object({
    contactsFilters: z.array(filter).optional(),
    savedContactViews: z.record(id, savedContactView).optional(),
    assistantHistory: z
      .array(
        z.object({
          shape: z.enum(['concentrated', 'distributed', 'recurring']),
          action: z.enum(['accepted', 'dismissed']),
          at: timestamp,
        })
      )
      .optional(),
    dismissedFollowUpCards: z
      .object({
        missed: z.array(z.string()).optional(),
        approaching: z.array(z.string()).optional(),
      })
      .optional(),
    colorScheme: z.enum(['light', 'dark']).optional(),
    locale: z.string().optional(),
    formatRegion: z.string().optional(),
    startOfWeek: z.number().int().min(0).max(6).optional(),
    timeFormat: z.string().optional(),
    dateOrder: z.string().optional(),
    mapKeyColors: z.record(z.string(), z.string()).optional(),
    mapCardDetail: z.string().optional(),
    autoLookupPinAddress: z.boolean().optional(),
    hasDismissedRecommendationHash: z.string().optional(),
    monthlyGoalOverrides: z
      .record(z.string(), z.number().finite().nonnegative())
      .optional(),
    reportCommentOverrides: z.record(z.string(), z.string()).optional(),
    publisherHours: z
      .record(z.string(), z.number().finite().nonnegative())
      .optional(),
    roleHistory: z
      .object({ initial: publisher, changes: z.record(z.string(), publisher) })
      .nullable()
      .optional(),
    role: publisher.optional(),
    tenureStartDate: date.nullable().optional(),
    returnVisitTimeOffset: offset.nullable().optional(),
    returnVisitNotificationOffset: offset.nullable().optional(),
    autoRescheduleMissedFollowUps: z.boolean().optional(),
    autoRescheduleOffset: offset.nullable().optional(),
    autoRescheduleGrace: z
      .enum(['4hours', 'nextMorning', '24hours'])
      .optional(),
    autoRescheduleMaxCount: z.number().int().positive().nullable().optional(),
    autoRescheduleEnabledAt: timestamp.nullable().optional(),
    planNotificationOffset: offset.nullable().optional(),
    unloggedDayReminderTime: z.number().int().min(0).max(1439).optional(),
    unloggedDayRemindersEnabledAt: timestamp.nullable().optional(),
    monthReportReminderTime: z.number().int().min(0).max(1439).optional(),
    weekPlanReminderDay: z.number().int().min(0).max(6).optional(),
    weekPlanReminderTime: z.number().int().min(0).max(1439).optional(),
    weekPlanReminderEnabledAt: timestamp.nullable().optional(),
    territoryInsightsLoadingHidden: z.boolean().optional(),
    serviceYearCatchUpStatus: z
      .enum(['pending', 'skipped', 'completed', 'dismissed'])
      .nullable()
      .optional(),
    supporterNudgeDismissedAt: timestamp.nullable().optional(),
    supporterNudgeAvailableSince: timestamp.nullable().optional(),
    supporterPauseStartedAt: timestamp.nullable().optional(),
    supporterPauseResumesAt: timestamp.nullable().optional(),
    milestoneOverrides: z
      .array(z.number().finite().nonnegative())
      .nullable()
      .optional(),
    defaultPhoneRegionCode: z.string().nullable().optional(),
    customAppIcon: z.string().nullable().optional(),
    lastRolloverYearMonth: z.string().nullable().optional(),
    offDays: z.array(z.number().int().min(0).max(6)).optional(),
    meetingDays: z.array(z.number().int().min(0).max(6)).optional(),
    midweekPrepLeadDays: z.number().int().min(0).max(6).optional(),
    weekendPrepLeadDays: z.number().int().min(0).max(6).optional(),
    homeChecklistManualCompletions: z.array(z.string()).optional(),
    homeChecklistAllDoneCelebrated: z.boolean().optional(),
    celebratedTiers: z.record(z.string(), z.array(z.string())).optional(),
    celebratedMilestones: z
      .record(z.string(), z.array(z.number().finite().nonnegative()))
      .optional(),
    contactInformationOrder: z.array(z.string()).optional(),
    annualGoalHours: z.number().finite().nonnegative().nullable().optional(),
    customAccentColor: z.string().nullable().optional(),
    customAvatarBackground: z.string().nullable().optional(),
    seenTipIds: z.array(z.string()).optional(),
    submittedReportMonths: z.array(z.string()).optional(),
    earnedBadges: z
      .record(
        z.string(),
        z.object({
          at: timestamp,
          month: z.string().optional(),
          history: z.boolean().optional(),
        })
      )
      .optional(),
    badgeLedger: z.array(z.string()).optional(),
    showBadges: z.boolean().optional(),
    showStreaks: z.boolean().optional(),
    rewardAnimations: z.boolean().optional(),

    rewardSounds: z.string().optional(),
    mileageTrackingEnabled: z.boolean().optional(),
    distanceUnit: z.enum(['mi', 'km']).optional(),
    fuelEconomyUnit: z
      .enum(['mpgUS', 'mpgUK', 'lPer100km', 'kmPerL'])
      .optional(),
    mileageEntryMode: z.enum(['distance', 'odometer']).optional(),
    petPromptDismissed: z.boolean().optional(),
    routineEnabled: z.boolean().optional(),
    routineHabits: z.array(z.enum(ROUTINE_HABITS)).optional(),
    readingPlanRunId: id.nullable().optional(),
    personalStudyGoal: z
      .union([
        z.object({
          kind: z.literal('perWeek'),
          times: z.number().int().min(1).max(7),
        }),
        z.object({
          kind: z.literal('days'),
          days: z.array(z.number().int().min(0).max(6)),
        }),
      ])
      .optional(),
    worshipDay: z.number().int().min(0).max(6).nullable().optional(),
    routineReminders: z.boolean().optional(),
    routineReminderTime: z.number().int().min(0).max(1439).optional(),
    routineHabitReminders: z
      .partialRecord(
        z.enum(ROUTINE_HABITS),
        z.number().int().min(0).max(1439).nullable()
      )
      .optional(),
  })
  .passthrough()

export function dropUnreadableSavedViews(store: {
  values: Record<string, unknown>
  updatedAt: Record<string, number>
}): void {
  const views = store.values.savedContactViews
  if (!views || typeof views !== 'object' || Array.isArray(views)) return
  const readable: Record<string, unknown> = {}
  for (const [viewId, view] of Object.entries(views)) {
    if (
      id.safeParse(viewId).success &&
      savedContactView.safeParse(view).success
    )
      readable[viewId] = view
    else delete store.updatedAt[entryTimestampKey('savedContactViews', viewId)]
  }
  store.values.savedContactViews = readable
}

function fitsDefault(key: string, value: unknown, expected: unknown): boolean {
  if (expected === null || expected === undefined) return true
  if (expected instanceof Date)
    return typeof value === 'string' && Number.isFinite(Date.parse(value))
  if (key === 'userSpecifiedHasAnnualGoal')
    return typeof value === 'boolean' || value === 'default'
  if (Array.isArray(expected)) return Array.isArray(value)
  if (typeof expected === 'number')
    return typeof value === 'number' && Number.isFinite(value)
  return (
    typeof value === typeof expected &&
    (typeof expected !== 'object' || (value !== null && !Array.isArray(value)))
  )
}

export function dropUnreadableSettings(
  store: { values: Record<string, unknown>; updatedAt: Record<string, number> },
  defaults: Record<string, unknown>
): string[] {
  const shapes: Record<string, z.ZodTypeAny> = preferenceShapes.shape
  return Object.entries(store.values)
    .filter(
      ([key, value]) =>
        (Object.hasOwn(shapes, key) && !shapes[key].safeParse(value).success) ||
        (Object.hasOwn(defaults, key) &&
          !fitsDefault(key, value, defaults[key]))
    )
    .map(([key]) => {
      dropValue(store, key)
      return key
    })
}

const profileShapes: Record<string, z.ZodTypeAny> = {
  name: z.string().optional(),
  avatar: avatar.optional(),
  customAvatarBackground: z.string().nullable().optional(),
  hasCompletedProfileSetup: z.boolean().optional(),
}

export function dropUnreadableProfileValues(store: {
  values: Record<string, unknown>
  updatedAt: Record<string, number>
}): string[] {
  return Object.entries(store.values)
    .filter(
      ([key, value]) =>
        Object.hasOwn(profileShapes, key) &&
        !profileShapes[key].safeParse(value).success
    )
    .map(([key]) => {
      dropValue(store, key)
      return key
    })
}
