import { perf } from '@/lib/perf'
import { mmkvStorage } from '@/stores/mmkv'
import { lastForegroundAt } from '@/lib/appLifecycle'
import { onPullToRefresh } from '@/lib/pullToRefresh'
import { foldRemotePayloads } from '@/app/sync/foldRemotePayloads'
import { subscribeToLocalDataChanges } from '@/app/sync/localChanges'
import {
  applyMergedState,
  localMergeState,
  mergePayloadsInto,
} from '@/app/sync/mergeIntoLocal'
import { syncNow, setSyncClockOffset, refreshSyncClock } from '@/lib/syncClock'
import { reconcileSyncDefinitions } from '@/app/sync/definitionReconciliation'
import { expireDeletedContactDetails } from '@/lib/contactRetention'
import { alignPayloadClock } from '@/app/sync/clockSkew'
import {
  syncableValues,
  NON_SYNCABLE_PROFILE_KEYS,
} from '@/lib/syncPreferencePolicy'
import { withRemoteDataMutation } from '@/lib/remoteDataMutation'
import {
  ResetEpoch,
  compareResetEpochs,
  createResetEpoch,
  newestResetEpoch,
} from '@/lib/syncResetEpoch'
import {
  filenameForContact,
  filenameForNoteImage,
  filenameForProfile,
} from '@/lib/syncTransport/imageNames'
import {
  SyncDeviceFile,
  SyncDeviceFiles,
  deviceIdFromSyncFilename,
  mergeSyncDeviceFiles,
  syncDeviceRemoval,
} from '@/lib/syncDevices'
import { analytics } from '@/lib/analytics'
import { AppState, AppStateStatus, Platform } from 'react-native'
import {
  addBackgroundListener,
  addForegroundListener,
  addWindowFocusListener,
} from '@/lib/appLifecycle'
import { addReconnectListener, isKnownOffline } from '@/lib/http/online'
import * as FileSystem from 'expo-file-system/legacy'
import { webPhotoModifiedAt } from '@/lib/syncTransport/server/photoFiles'
import { avatarDirectory, deleteAvatarFile } from '@/lib/avatarPhotoFiles'
import debounce from 'lodash/debounce'
import { hasCapability } from '@/lib/platformCapabilities'
import { cloudSyncOnly, hasSyncEngine } from '@/lib/syncTransport/platform'
import {
  completePullGeneration,
  markCompletePull,
} from '@/lib/cloudSyncPullSettled'
import {
  SyncTransportError,
  syncTransport as platformSyncTransport,
  syncTransportErrorCode,
  type SyncFile,
  type SyncRead,
  type SyncTransport,
  type SyncTransportErrorCode,
  type UploadStatus,
} from '@/lib/syncTransport'
import { photoEpoch } from '@/lib/syncTransport/photoEpoch'
import {
  TRANSPORT_READ_TIMEOUT_MS,
  withTransferTimeout,
  withTransportTimeout,
} from '@/lib/syncTransport/timeout'
import {
  activeSyncTransport as syncTransport,
  addActiveAvailabilityListener,
  addActiveRemoteChangeListener,
  registeredCloudSyncTransport,
  usesCloudSync,
} from '@/lib/syncTransport/provider'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useServiceReport from '@/stores/serviceReport'
import useCategories from '@/stores/categories'
import { mileageFromPayload } from '@/app/sync/mileagePayload'
import {
  applyMileageSnapshot,
  hasMileageData,
} from '@/app/sync/mileageStoreSync'
import { petFromPayload } from '@/app/sync/petPayload'
import { applyPetSnapshot, hasPetData } from '@/app/sync/petStoreSync'
import { routineFromPayload } from '@/app/sync/routinePayload'
import {
  hasTerritoryData,
  replaceTerritorySnapshot,
} from '@/app/sync/territoryStoreSync'
import {
  applyRoutineSnapshot,
  hasRoutineData,
} from '@/app/sync/routineStoreSync'
import { usePreferences } from '@/stores/preferences'
import { useProfile } from '@/stores/profile'
import { useSupporter } from '@/features/supporter/stores/supporter'
import {
  onOwnAccountClaimChange,
  setPeerAccountClaims,
} from '@/lib/accountClaimRegistry'
import type { AccountClaim } from '@/lib/accountClaim'
import {
  buildPayload,
  isNewerPayloadVersion,
  parsePayload,
  PayloadRejection,
  SyncPayload,
} from '@/app/sync/payload'
import { classifyUploadStatus, UploadVerdict } from '@/app/sync/uploadStatus'
import { contentHash } from '@/lib/contentHash'
import { isAccountFilename } from '@/lib/accountFile'
import { isLockedPlaceholder } from '@/lib/syncTransport/sealed/sealedFiles'
import { reclaimAccountFile } from '@/lib/account'
import {
  IdentityCheckSource,
  checkICloudIdentity,
  ensureSyncDeviceId,
} from '@/lib/iCloudIdentity'
import { logger } from '@/lib/logger'
import { errorTracking } from '@/lib/errorTracking'
import * as Device from 'expo-device'
import { syncDeviceName } from '@/lib/devicePlatform'
import { CustomFieldDefinition } from '@/types/customField'
import { Category } from '@/types/category'
import { isSeededBuiltinCategory } from '@/constants/categories'
import { migrateNormalizeDates } from '@/lib/normalizeDate'
import { stripTombstonedCustomFields } from '@/lib/customFields'
import {
  markCompleteICloudPull,
  setICloudPullWaitGate,
} from '@/lib/iCloudPullWait'
import {
  pushAllImages,
  pullMissingImages,
  gcOrphanImages,
  type GcResult,
  ActiveIdentity,
  ImageSyncBookkeeping,
  ImageSyncDeps,
  AvatarSource,
  type ImagePushTrigger,
  filenameForSource,
} from '@/app/sync/imageSync'
import {
  collectLocalAvatarSources,
  collectExpectedMarkerSources,
  applyDownloadedAvatars,
  obsoleteDownloadPaths,
} from '@/app/sync/imageSources'
import {
  gcNoteImages,
  pullNoteImages,
  pushNoteImages,
} from '@/app/sync/noteImageSync'
import {
  ensureNoteImageDirectory,
  isNoteImageKnownLocal,
  markNoteImagesLocal,
  noteImageFilePath,
} from '@/lib/richText/noteImages'
import { noteImagesArrived } from '@/lib/richText/noteImageRevision'
import { useUpdateRequired } from '@/lib/appUpdate/updateRequired'
import {
  currentPhotoReferences,
  type PhotoReferences,
} from '@/app/sync/publishedPhotos'
import {
  pendingPhotoDeletes,
  photoDeletesDone,
  publishedPhotosMark,
  rebasePublishedPhotos,
  setPhotoReferenceReader,
  takeReplacedPhotos,
} from '@/app/sync/photoBaseline'
import { onPhotoRoom } from '@/lib/syncTransport/server/photoUsage'
import { keyChangedElsewhere } from '@/lib/accountKey/keyChangedElsewhere'
import { referencedNoteImageIds } from '@/stores/noteImages'

const PUSH_DEBOUNCE_MS = 5000

const CHANGE_PUSH_DEBOUNCE_MS = 300
const CHANGE_PUSH_MAX_WAIT_MS = 2_000
const CHANGE_PUSH_INTERVAL_MS = 2_000

const FOREGROUND_CATCH_UP_MS = 30_000

const REMOTE_CHANGE_DEBOUNCE_MS = 500

const SYNC_FILE_PREFIX = 'witness-work'
const SYNC_FILE_EXT = '.json'

let installed = false
let pushScheduled = false
let pushInFlight: Promise<boolean> | null = null
let pushInFlightWrites = true
let editGeneration = 0

let publishedThisLaunch = false

const PUSH_RETRY_DELAYS_MS = [
  5_000,
  20_000,
  60_000,
  2 * 60_000,
  5 * 60_000,
  15 * 60_000,
]
const STORAGE_FULL_RETRY_MS = 15 * 60_000
const RATE_LIMITED_RETRY_MS = 60_000
let pushFailures = 0
let nextPushAllowedAt = 0
let pushRetryTimer: ReturnType<typeof setTimeout> | null = null

export function pushRetryDelayMs(
  failures: number,
  code: SyncTransportErrorCode | null
): number {
  const base =
    PUSH_RETRY_DELAYS_MS[
      Math.min(Math.max(failures, 1), PUSH_RETRY_DELAYS_MS.length) - 1
    ]
  if (code === 'storage-full') return Math.max(base, STORAGE_FULL_RETRY_MS)
  if (code === 'rate-limited') return Math.max(base, RATE_LIMITED_RETRY_MS)
  return base
}

function cancelPushRetry() {
  if (pushRetryTimer) clearTimeout(pushRetryTimer)
  pushRetryTimer = null
}

function resetPushBackoff() {
  cancelPushRetry()
  pushFailures = 0
  nextPushAllowedAt = 0
}

function recordPushFailure(code: SyncTransportErrorCode | null) {
  pushFailures++
  nextPushAllowedAt = Date.now() + pushRetryDelayMs(pushFailures, code)
  armPushRetry()
}

function armPushRetry() {
  if (
    !installed ||
    pushRetryTimer ||
    AppState.currentState !== 'active' ||
    !canSync() ||
    !usePreferences.getState().iCloudSyncPendingPush
  )
    return
  pushRetryTimer = setTimeout(
    () => {
      pushRetryTimer = null
      if (usePreferences.getState().iCloudSyncPendingPush)
        void push('push-retry', { ifChanged: true })
    },
    Math.max(0, nextPushAllowedAt - Date.now())
  )
}

function sizeBucket(chars: number): string {
  if (chars < 100_000) return '<100KB'
  if (chars < 1_000_000) return '<1MB'
  if (chars < 4_000_000) return '<4MB'
  if (chars < 10_000_000) return '<10MB'
  return '>=10MB'
}

type PullOutcome = {
  changed: boolean
  complete: boolean

  claimsRead?: boolean

  ownFile?: boolean | null
}

let lastPullComplete = false

let lastReadFoundFiles = false

let lastReadModifiedAt: ReadonlyMap<string, number> = new Map()

let lastOwnFileModifiedAt: number | null = null

let ownClaimSettled = false

let mergedForPrune: {
  files: ReadonlyMap<string, number>
  generation: number
} | null = null

let prunedThisLaunch = false

let lastPushRetryAfterMs: number | null = null

let pullInFlight: Promise<PullOutcome> | null = null
let pullQueuedReason: string | null = null

let pullInFlightStartedAt = 0
let completePullStartedAt = -Infinity

let pullsStarted = 0
let completePull = 0

let gcInFlight: Promise<void> | null = null

let gcStarted = false

let gcStopRequested = false

const GC_STOP_WAIT_MS = 10_000

const READ_RETRY_DELAYS_MS = [5_000, 20_000, 60_000]
let readRetryTimer: ReturnType<typeof setTimeout> | null = null
let readRetries = 0

const UPLOAD_CHECK_DELAYS_MS = [3_000, 10_000, 30_000, 60_000, 120_000, 300_000]
let uploadCheckTimer: ReturnType<typeof setTimeout> | null = null
let uploadChecks = 0
let uploadCheckInFlight: Promise<UploadVerdict | null> | null = null

let uploadGeneration = 0

let catchUpInFlight = false
let catchUpQueuedReason: string | null = null

type CatchUpPass = {
  transport: SyncTransport
  identity: string | null
  generation: number
  finishedAt: number | null
  complete: boolean
  announced: boolean
}
let lastCatchUpPass: CatchUpPass | null = null

function availabilityAlreadyCaughtUp(): boolean {
  const pass = lastCatchUpPass
  if (!pass) return false
  const transport = syncTransport()
  if (
    pass.transport !== transport ||
    pass.identity !== transport.identityToken() ||
    pass.generation !== completePullGeneration()
  )
    return false
  if (pass.finishedAt === null) {
    pass.announced = true
    return true
  }
  return pass.complete && Date.now() - pass.finishedAt < FOREGROUND_CATCH_UP_MS
}

let resetInProgress = false
let pullDeferredReason: string | null = null

function filenameForDevice(deviceId: string): string {
  return `${SYNC_FILE_PREFIX}-${deviceId}${SYNC_FILE_EXT}`
}

function isLegacyFilename(filename: string): boolean {
  return !filename.startsWith(`${SYNC_FILE_PREFIX}-`)
}

function isPayloadFilename(filename: string): boolean {
  return !isAccountFilename(filename)
}

const PHOTO_OWNER_FIELD =
  /^(contactStore\.(contacts|deletedContacts)|profileStore)\./

const reportedDroppedFields = new Set<string>()

function reportDroppedFields(filename: string, fields: string[]): void {
  const summary = fields.join(', ')
  logger.warn(`${tag()} pullAndMerge: dropped unreadable entries`, {
    filename,
    fields: summary,
  })
  if (reportedDroppedFields.has(summary)) return
  reportedDroppedFields.add(summary)
  errorTracking.captureMessage('iCloudSync: dropped unreadable entries', {
    level: 'warning',
    fields: summary,
  })
}

const reportedRejections = new Set<string>()

function reportInvalidPayload(
  reason: string,
  file: SyncFile,
  rejection: PayloadRejection | undefined
): void {
  const details = {
    reason: rejection?.reason ?? 'unknown',
    ...(rejection?.issues && { issues: rejection.issues.join(', ') }),
    ...(rejection?.step && { step: rejection.step }),
    ...(rejection?.error && { error: rejection.error }),
  }
  const bytes = new TextEncoder().encode(file.json).length
  logger.warn(`${tag()} pullAndMerge: skipping invalid file`, {
    pull: reason,
    filename: file.filename,
    bytes,
    ...details,
  })
  const key = JSON.stringify(details)
  if (reportedRejections.has(key)) return
  reportedRejections.add(key)
  errorTracking.captureMessage('iCloudSync: invalid remote payload', {
    level: 'warning',
    ...details,
    bytes,
  })
}

function countReports(
  byYear: { [year: string]: { [month: string]: unknown[] } } | undefined
): number {
  if (!byYear) return 0
  let total = 0
  for (const year of Object.values(byYear)) {
    for (const month of Object.values(year)) {
      total += month.length
    }
  }
  return total
}

function ensureDeviceId(): string {
  return ensureSyncDeviceId()
}

function tag(): string {
  const model = Device.modelName
  if (model) return `[iCloudSync/${model}]`
  const id = usePreferences.getState().iCloudDeviceId
  return `[iCloudSync/${id ? id.slice(0, 6) : '?'}]`
}

type PreferencesState = ReturnType<typeof usePreferences.getState>

function setPrefsIfChanged(partial: Partial<PreferencesState>): void {
  const state = usePreferences.getState()
  const keys = Object.keys(partial) as (keyof PreferencesState)[]
  if (keys.every((key) => Object.is(state[key], partial[key]))) return
  usePreferences.setState(partial)
}

export function canSync(): boolean {
  if (!hasSyncEngine()) return false
  const { iCloudSyncEnabled } = usePreferences.getState()
  if (!iCloudSyncEnabled) return false
  if (!syncEntitled()) return false
  if (cloudSyncWaitsForUpdate()) return false

  if (usesCloudSync() && keyChangedElsewhere()) return false
  if (!syncTransport().isAvailable()) return false
  return checkICloudIdentity('can_sync')
}

const cloudSyncWaitsForUpdate = () =>
  usesCloudSync() && useUpdateRequired.getState().required !== null

export function syncEntitled(): boolean {
  if (usesCloudSync())
    return usePreferences.getState().cloudSyncEntitled === true
  return true
}

const transportHoldsPhotos = () =>
  hasCapability('syncedNotePhotos') &&
  syncTransport().supportsBinaries !== false

const avatarPhotosTravel = () => hasCapability('syncedAvatarPhotos')

export function photosTravel(): boolean {
  if (!transportHoldsPhotos()) return false
  return usesCloudSync() || usePreferences.getState().iCloudSyncIncludeImages
}

export type ICloudAccount = { token: string | null; changedAt: number | null }

function storedICloudAccount(): ICloudAccount {
  const { iCloudIdentityToken, iCloudAccountChangedAt } =
    usePreferences.getState()
  return { token: iCloudIdentityToken, changedAt: iCloudAccountChangedAt }
}

function isStoredICloudAccount(account: ICloudAccount): boolean {
  const stored = storedICloudAccount()
  return (
    stored.token === account.token && stored.changedAt === account.changedAt
  )
}

export function confirmICloudAccount(
  account: ICloudAccount,
  source: IdentityCheckSource = 'initial_enable'
): boolean {
  return checkICloudIdentity(source) && isStoredICloudAccount(account)
}

export function hasMeaningfulLocalData(): boolean {
  const contacts = useContacts.getState()
  if (contacts.contacts.length > 0) return true
  if (contacts.deletedContacts.length > 0) return true
  if (contacts.customFieldDefs.length > 0) return true
  if (contacts.deletedCustomFieldDefs.length > 0) return true

  const conversations = useConversations.getState()
  if (conversations.conversations.length > 0) return true
  if (conversations.deletedConversations.length > 0) return true
  if (conversations.conversationFieldDefs.length > 0) return true
  if (conversations.deletedConversationFieldDefs.length > 0) return true

  const reports = useServiceReport.getState()
  if (reports.dayPlans.length > 0) return true
  if (reports.recurringPlans.length > 0) return true
  if (reports.deletedServiceReports.length > 0) return true

  if (reports.deletedDayPlans.length > 0) return true
  if (reports.deletedRecurringPlans.length > 0) return true
  for (const year of Object.values(reports.serviceReports)) {
    for (const month of Object.values(year)) {
      if (month.length > 0) return true
    }
  }
  const categories = useCategories.getState()

  if (categories.categories.some((c) => !isSeededBuiltinCategory(c)))
    return true
  if (categories.deletedCategories.length > 0) return true
  if (hasMileageData()) return true
  if (hasPetData()) return true
  if (hasRoutineData()) return true
  if (hasTerritoryData()) return true
  return false
}

export function replaceLocalWithRemote(remote: SyncPayload): void {
  const hasPetSlice = remote.petStore !== undefined
  const hasRoutineSlice = remote.routineStore !== undefined
  const hasCategorySlice = remote.categoryStore !== undefined
  const hasMileageSlice = remote.mileageStore !== undefined
  const hasTerritorySlice = remote.territoryStore !== undefined
  remote = foldRemotePayloads([remote])!
  withRemoteDataMutation(() => {
    const deletedCustomFieldDefs =
      remote.contactStore.deletedCustomFieldDefs ?? []
    const deletedCustomFieldIds = new Set(
      deletedCustomFieldDefs.map((tombstone) => tombstone.id)
    )
    useContacts.setState({
      contacts: (remote.contactStore.contacts ?? []).map((contact) =>
        stripTombstonedCustomFields(contact, deletedCustomFieldDefs)
      ),
      deletedContacts: (remote.contactStore.deletedContacts ?? []).map(
        (contact) =>
          stripTombstonedCustomFields(contact, deletedCustomFieldDefs)
      ),
      customFieldDefs: (
        (remote.contactStore.customFieldDefs ?? []) as CustomFieldDefinition[]
      ).filter((def) => !deletedCustomFieldIds.has(def.id)),
      deletedCustomFieldDefs,
    })

    useConversations.setState({
      conversations: remote.conversationStore.conversations ?? [],
      deletedConversations: remote.conversationStore.deletedConversations ?? [],
      conversationFieldDefs: (remote.conversationStore.conversationFieldDefs ??
        []) as CustomFieldDefinition[],
      deletedConversationFieldDefs:
        remote.conversationStore.deletedConversationFieldDefs ?? [],
    })

    const normalizedRemote = migrateNormalizeDates({
      serviceReports: remote.serviceReportStore.serviceReports ?? {},
      dayPlans: remote.serviceReportStore.dayPlans ?? [],
      recurringPlans: remote.serviceReportStore.recurringPlans ?? [],
    })
    useServiceReport.setState({
      serviceReports: normalizedRemote.serviceReports,
      dayPlans: normalizedRemote.dayPlans,
      recurringPlans: normalizedRemote.recurringPlans,
      deletedServiceReports:
        remote.serviceReportStore.deletedServiceReports ?? [],
      deletedDayPlans: remote.serviceReportStore.deletedDayPlans ?? [],
      deletedRecurringPlans:
        remote.serviceReportStore.deletedRecurringPlans ?? [],
    })
    if (hasCategorySlice)
      useCategories.setState({
        categories: (remote.categoryStore?.categories ?? []) as Category[],
        deletedCategories: remote.categoryStore?.deletedCategories ?? [],
      })
    if (hasMileageSlice) applyMileageSnapshot(mileageFromPayload(remote))
    if (hasPetSlice) applyPetSnapshot(petFromPayload(remote))
    if (hasRoutineSlice) applyRoutineSnapshot(routineFromPayload(remote))
    if (hasTerritorySlice && remote.territoryStore)
      replaceTerritorySnapshot(remote.territoryStore)

    const now = Date.now()
    writeRemoteSettings(remote)
    setPrefsIfChanged({
      lastiCloudSyncAt: now,
      lastiCloudPulledAt: now,
      lastiCloudRemoteWrittenAt: remote.writtenAt,
      lastiCloudRemoteDeviceId: remote.deviceId,
      lastiCloudRemoteDeviceName: remote.deviceName ?? null,
      iCloudResetEpoch: remote.resetEpoch ?? null,
    })
  })
  rebasePublishedPhotos()
}

function writeRemoteSettings(remote: SyncPayload): void {
  setPrefsIfChanged({
    ...(syncableValues(remote.preferencesStore.values) as any),
    preferenceUpdatedAt: remote.preferencesStore.updatedAt ?? {},
  })

  useProfile.setState({
    ...syncableValues(
      remote.profileStore?.values ?? {},
      NON_SYNCABLE_PROFILE_KEYS
    ),
    profileUpdatedAt: remote.profileStore?.updatedAt ?? {},
  })
}

export function joinRemoteResetEpoch(remote: SyncPayload): void {
  setPrefsIfChanged({ iCloudResetEpoch: remote.resetEpoch ?? null })
}

export async function overwriteRemoteWithLocal(): Promise<void> {
  if (cloudSyncOnly()) throw new Error('The web can’t rebuild Cloud Sync data')
  if (resetInProgress) throw new Error('iCloud reset already running')
  resetInProgress = true
  try {
    await overwriteRemoteWithLocalInner()
  } finally {
    resetInProgress = false
    const deferred = pullDeferredReason
    pullDeferredReason = null
    if (deferred) void pull(deferred)
  }
}

async function overwriteRemoteWithLocalInner(): Promise<void> {
  const source = usePreferences.getState().iCloudSyncEnabled
    ? 'can_sync'
    : 'initial_enable'
  if (!checkICloudIdentity(source)) throw new Error('Apple Account changed')
  const account = storedICloudAccount()
  const prefs = usePreferences.getState()
  const previous = {
    iCloudResetEpoch: prefs.iCloudResetEpoch,
    iCloudResetAdoptedNotice: prefs.iCloudResetAdoptedNotice,
    iCloudSyncEnabled: prefs.iCloudSyncEnabled,
    iCloudSyncNeedsResolution: prefs.iCloudSyncNeedsResolution,
    iCloudFreshSetup: prefs.iCloudFreshSetup,
  }
  await calibrateClock()

  while (pushInFlight || pullInFlight)
    await Promise.allSettled([pushInFlight, pullInFlight])
  if (!confirmICloudAccount(account, source))
    throw new Error('Apple Account changed')
  const deviceId = ensureDeviceId()
  const epoch = createResetEpoch({
    now: syncNow(),

    previous: usePreferences.getState().iCloudResetEpoch,
    deviceId,
    deviceName: syncDeviceName() ?? undefined,
  })

  setPrefsIfChanged({
    iCloudResetEpoch: epoch,
    iCloudResetAdoptedNotice: null,
    iCloudSyncEnabled: true,
    iCloudSyncNeedsResolution: false,
    iCloudFreshSetup: false,
  })
  if (!(await push('overwrite-remote'))) {
    if (isStoredICloudAccount(account)) usePreferences.setState(previous)
    throw new Error('iCloud write failed')
  }
  logger.log(`${tag()} reset published`, { epoch: epoch.id })
  errorTracking.addBreadcrumb({
    category: 'iCloudSync',
    message: 'reset — new generation published',
    level: 'info',
  })
  await reclaimAccountFile(useSupporter.getState().isSupporter)
  await removePreResetFiles(filenameForDevice(deviceId), epoch)
}

async function removePreResetFiles(
  ownFilename: string,
  epoch: ResetEpoch
): Promise<void> {
  try {
    const { files } = await syncTransport().readFiles(
      (filename) => isPayloadFilename(filename) && filename !== ownFilename
    )
    const stale = files
      .filter((file) => {
        const parsed = parsePayload(file.json)
        return parsed && compareResetEpochs(parsed.resetEpoch, epoch) < 0
      })
      .map((file) => file.filename)
    for (const filename of stale)
      await withTransportTimeout('delete', syncTransport().deleteFile(filename))
    logger.log(`${tag()} reset cleanup: payloads`, { deleted: stale.length })
  } catch (e) {
    logger.warn(`${tag()} reset cleanup: payloads failed`, e)
    errorTracking.addBreadcrumb({
      category: 'iCloudSync',
      message: 'reset cleanup — payload delete failed',
      level: 'warning',
    })
  }
  try {
    await deleteUnreferencedCloudPhotos()
  } catch (e) {
    logger.warn(`${tag()} reset cleanup: photos failed`, e)
    errorTracking.addBreadcrumb({
      category: 'iCloudSync',
      message: 'reset cleanup — photo delete failed',
      level: 'warning',
    })
  }
}

function deleteUnreferencedCloudPhotos(): Promise<void> {
  return serializeImages(async () => {
    if (!transportHoldsPhotos()) return
    const keep = new Set<string>()
    const { contacts, deletedContacts } = useContacts.getState()
    for (const contact of [...contacts, ...deletedContacts])
      if (contact.avatar?.type === 'image')
        keep.add(filenameForContact(contact.id, contact.avatar.revision))
    const { avatar } = useProfile.getState()
    if (avatar?.type === 'image') keep.add(filenameForProfile(avatar.revision))
    for (const id of referencedNoteImageIds()) {
      keep.add(filenameForNoteImage(id))
    }
    const deleted: string[] = []
    for (const { filename } of await withTransportTimeout(
      'photo list',
      syncTransport().listBinaryFiles()
    )) {
      if (keep.has(filename)) continue
      await withTransportTimeout(
        'photo delete',
        syncTransport().deleteBinaryFile(filename)
      )
      deleted.push(filename)
    }
    if (deleted.length === 0) return
    const next: ImageSyncBookkeeping = {
      ...(usePreferences.getState().iCloudImageSync ?? {}),
    }
    for (const filename of deleted) delete next[filename]
    setPrefsIfChanged({ iCloudImageSync: next })
    logger.log(`${tag()} reset cleanup: photos`, { deleted: deleted.length })
  })
}

export type RemoteIncompleteReason =
  | 'scan'
  | 'downloading'
  | 'newer-version'
  | 'other-account'
  | 'invalid-file'
  | 'timeout'

export type RemotePeek =
  | { status: 'found'; remote: SyncPayload; account: ICloudAccount }
  | { status: 'none' }
  | {
      status: 'incomplete'
      reason: RemoteIncompleteReason

      readable?: SyncPayload
    }
  | { status: 'offline' }
  | { status: 'unavailable' }

const PEEK_READ_ATTEMPTS = 2

export const PEEK_DEADLINE_MS = 25_000

function incompletePeek(
  reason: RemoteIncompleteReason,
  readable?: SyncPayload
): RemotePeek {
  logger.warn(`${tag()} peekRemotePayload: remote incomplete`, { reason })
  errorTracking.addBreadcrumb({
    category: 'iCloudSync',
    message: `peek — remote incomplete (${reason})`,
    level: 'warning',
  })
  return readable
    ? { status: 'incomplete', reason, readable }
    : { status: 'incomplete', reason }
}

export async function peekRemotePayload(): Promise<RemotePeek> {
  if (!hasSyncEngine()) return { status: 'unavailable' }
  if (!syncTransport().isAvailable()) return { status: 'unavailable' }
  checkICloudIdentity('initial_enable')
  const account = storedICloudAccount()
  if (isKnownOffline()) return { status: 'offline' }
  let timer: ReturnType<typeof setTimeout> | undefined
  const peek = await Promise.race([
    readRemotePeek(account),
    new Promise<RemotePeek>((resolve) => {
      timer = setTimeout(
        () => resolve(incompletePeek('timeout')),
        PEEK_DEADLINE_MS
      )
    }),
  ]).finally(() => clearTimeout(timer))
  return confirmICloudAccount(account) ? peek : { status: 'unavailable' }
}

async function readRemotePeek(account: ICloudAccount): Promise<RemotePeek> {
  try {
    if (!(await syncTransport().waitForInitialScan(5000))) {
      return incompletePeek('scan')
    }
    for (let attempt = 1; ; attempt++) {
      const { files, pending } = await syncTransport().readFiles(
        (filename) =>
          isPayloadFilename(filename) &&
          filename !== filenameForDevice(ensureDeviceId())
      )
      const payloads: SyncPayload[] = []
      let unreadable:
        | 'newer-version'
        | 'other-account'
        | 'invalid-file'
        | null = null
      for (const file of files) {
        const parsed = parsePayload(file.json)
        if (parsed) payloads.push(alignPayloadClock(parsed, file.modifiedAt))
        else if (isLockedPlaceholder(file.json)) {
          if (unreadable !== 'newer-version') unreadable = 'other-account'
        } else if (isNewerPayloadVersion(file.json))
          unreadable = 'newer-version'
        else unreadable ??= 'invalid-file'
      }

      if (unreadable)
        return incompletePeek(
          unreadable,
          pending?.length
            ? undefined
            : (foldRemotePayloads(payloads) ?? undefined)
        )

      if (!pending?.length) {
        const remote = foldRemotePayloads(payloads)
        return remote
          ? { status: 'found', remote, account }
          : { status: 'none' }
      }
      if (attempt >= PEEK_READ_ATTEMPTS) return incompletePeek('downloading')
    }
  } catch (e) {
    const code = syncTransportErrorCode(e)
    if (
      (code === 'network' && syncTransport().writeConfirmsUpload) ||
      code === 'rate-limited' ||
      isKnownOffline()
    ) {
      logger.warn(`${tag()} peekRemotePayload offline`, e)
      return { status: 'offline' }
    }
    logger.error(`${tag()} peekRemotePayload failed`, e)
    return { status: 'unavailable' }
  }
}

export type InitialEnableDecision =
  | { outcome: 'unavailable' }
  | {
      outcome: 'incomplete'
      reason: RemoteIncompleteReason

      remote?: SyncPayload
    }
  | { outcome: 'seed' }
  | { outcome: 'pull'; remote: SyncPayload }
  | { outcome: 'conflict'; remote: SyncPayload; account: ICloudAccount }

export async function resolveInitialEnable(): Promise<InitialEnableDecision> {
  if (!hasSyncEngine()) return { outcome: 'unavailable' }
  if (!syncTransport().isAvailable()) return { outcome: 'unavailable' }

  if (!checkICloudIdentity('initial_enable')) return { outcome: 'unavailable' }
  const peek = await peekRemotePayload()
  switch (peek.status) {
    case 'unavailable':
    case 'offline':
      return { outcome: 'unavailable' }
    case 'incomplete':
      return peek.readable
        ? { outcome: 'incomplete', reason: peek.reason, remote: peek.readable }
        : { outcome: 'incomplete', reason: peek.reason }
    case 'none':
      return { outcome: 'seed' }
    case 'found':
      if (!hasMeaningfulLocalData()) {
        return { outcome: 'pull', remote: peek.remote }
      }
      return { outcome: 'conflict', remote: peek.remote, account: peek.account }
  }
}

export async function applySeedEnable(
  source: 'settings' | 'supporter_default' = 'settings'
): Promise<void> {
  backfillUpdatedAtIfNeeded()
  const wasEnabled = usePreferences.getState().iCloudSyncEnabled
  usePreferences.getState().set({
    iCloudSyncEnabled: true,
    iCloudSyncNeedsResolution: false,
    iCloudFreshSetup: false,
  })
  if (!wasEnabled) {
    analytics.capture('icloud_sync_enabled_changed', { enabled: true, source })
  }
  if (!(await push('initial-enable-seed')))
    throw new Error('iCloud write failed')
}

export function applyPullEnable(
  remote: SyncPayload,
  source: 'settings' | 'supporter_default' | 'onboarding_restore' = 'settings'
): void {
  replaceLocalWithRemote(remote)
  const wasEnabled = usePreferences.getState().iCloudSyncEnabled
  usePreferences.getState().set({
    iCloudSyncEnabled: true,
    iCloudSyncNeedsResolution: false,
    iCloudFreshSetup: false,
  })
  if (!wasEnabled) {
    analytics.capture('icloud_sync_enabled_changed', { enabled: true, source })
  }
}

export async function applyMergeEnable(
  remote: SyncPayload,
  source: 'settings' | 'supporter_default' = 'settings',
  { keepRemoteSettings = false }: { keepRemoteSettings?: boolean } = {}
): Promise<void> {
  backfillUpdatedAtIfNeeded()
  joinRemoteResetEpoch(remote)

  if (keepRemoteSettings)
    withRemoteDataMutation(() =>
      writeRemoteSettings(foldRemotePayloads([remote])!)
    )
  const wasEnabled = usePreferences.getState().iCloudSyncEnabled
  usePreferences.getState().set({
    iCloudSyncEnabled: true,
    iCloudSyncNeedsResolution: false,
    iCloudFreshSetup: false,
  })
  if (!wasEnabled) {
    analytics.capture('icloud_sync_enabled_changed', { enabled: true, source })
  }
  await pullAndMerge('initial-enable-merge')
  if (
    usePreferences.getState().iCloudSyncIssue ||
    !(await push('initial-enable-merge'))
  )
    throw new Error('Sync merge incomplete')
}

const SLOT_PUT_INTERVAL_MS = 2_100

const FLUSH_BUDGET_MS = 5_000

export async function flushPendingPush(
  reason: string,
  budgetMs = FLUSH_BUDGET_MS
): Promise<void> {
  const deadline = Date.now() + budgetMs
  for (let attempt = 0; attempt < 3; attempt++) {
    resetPushBackoff()
    await waitForSyncIdle()
    if (!usePreferences.getState().iCloudSyncPendingPush || !canSync()) return
    if (await push(reason)) continue
    if (usePreferences.getState().iCloudSyncErrorCode !== 'rate-limited') return

    const wait = lastPushRetryAfterMs ?? SLOT_PUT_INTERVAL_MS
    if (Date.now() + wait > deadline) return
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

function buildImageSyncDeps(
  oneShot = false,
  epoch = photoEpoch()
): ImageSyncDeps {
  return {
    canTransfer: () =>
      epoch === photoEpoch() &&
      photosTravel() &&
      syncTransport().isAvailable() &&
      (oneShot || canSync()),
    canUpload: () => !syncTransport().binaryWritesPaused,
    immutableNames: syncTransport().kind === 'cloud',
    fullRetriesOnSignal: syncTransport().kind === 'cloud',
    ...(syncTransport().kind === 'cloud' && { putsAgain }),
    bridge: {
      writeBinary: (filename, sourcePath) =>
        withTransferTimeout(
          'photo upload',
          (phases) => syncTransport().writeBinary(filename, sourcePath, phases),
          syncTransport().binaryTimeoutMs,
          syncTransport().binarySetupTimeoutMs
        ),
      readBinary: (filename, destinationPath) =>
        withTransferTimeout(
          'photo download',
          (phases) =>
            syncTransport().readBinary(filename, destinationPath, phases),
          syncTransport().binaryTimeoutMs,
          syncTransport().binarySetupTimeoutMs
        ),
      listBinaryFiles: () =>
        withTransportTimeout('photo list', syncTransport().listBinaryFiles()),
      deleteBinaryFile: (filename) =>
        withTransportTimeout(
          'photo delete',
          syncTransport().deleteBinaryFile(filename)
        ),
    },
    fs: {
      getModifiedAt: async (path) => {
        if (Platform.OS === 'web') return webPhotoModifiedAt(path)
        const info = await FileSystem.getInfoAsync(path)
        if (!info.exists) return null
        return typeof info.modificationTime === 'number'
          ? info.modificationTime * 1000
          : Date.now()
      },
    },
    now: () => syncNow(),
  }
}

const deletedPhotos = new Map<string, number>()
let deletedPhotosNoticed = false
function putsAgain(filename: string): boolean {
  const noticed = deletedPhotos.get(filename)
  if (noticed === undefined) {
    deletedPhotos.set(filename, pullsStarted)
    deletedPhotosNoticed = true
    return false
  }
  if (completePull <= noticed) return false
  deletedPhotos.delete(filename)
  return currentPhotoReferences().all.has(filename)
}

function pullForDeletedPhotos(): void {
  if (!deletedPhotosNoticed) return
  deletedPhotosNoticed = false
  void pull('photo-deleted')
}

let imageWork: Promise<void> = Promise.resolve()
function serializeImages<T>(work: () => Promise<T>): Promise<T> {
  const result = imageWork.then(work)
  imageWork = result.then(
    () => undefined,
    () => undefined
  )
  return result
}
const DOCUMENT_DIR = avatarDirectory()

let imagePushJob: Promise<void> | null = null
let queuedImagePush: {
  trigger: ImagePushTrigger
  sources?: AvatarSource[]
} | null = null

function startImagePush(
  trigger: ImagePushTrigger,
  sources?: AvatarSource[]
): void {
  if (imagePushJob) {
    queuedImagePush = {
      trigger:
        queuedImagePush?.trigger === 'foreground' ? 'foreground' : trigger,
      sources,
    }
    return
  }
  imagePushJob = pushImagesIfEnabled(trigger, sources).finally(() => {
    imagePushJob = null
    const next = queuedImagePush
    queuedImagePush = null
    if (next) startImagePush(next.trigger, next.sources)
  })
}

const deletesReplacedPhotos = () =>
  syncTransport().kind === 'cloud' && photosTravel()

setPhotoReferenceReader(currentPhotoReferences)

function deleteReplacedPhotos(references: PhotoReferences, mark: number): void {
  takeReplacedPhotos(
    syncTransport().identityToken(),
    references,
    mark,
    currentPhotoReferences
  )
  deletePendingPhotos()
}

function deletePendingPhotos(): void {
  if (!deletesReplacedPhotos() || !lastPullComplete) return
  if (!pendingPhotoDeletes(syncTransport().identityToken()).length) return
  void serializeImages(async () => {
    if (!deletesReplacedPhotos() || !lastPullComplete) return
    const pending = pendingPhotoDeletes(syncTransport().identityToken())
    if (!pending.length) return
    const { all } = currentPhotoReferences()
    const done: string[] = []
    const deleted: string[] = []
    for (const filename of pending) {
      if (all.has(filename)) {
        done.push(filename)
        continue
      }
      try {
        await withTransportTimeout(
          'photo delete',
          syncTransport().deleteBinaryFile(filename)
        )
        deleted.push(filename)
        done.push(filename)
      } catch (e) {
        logger.warn(`${tag()} replaced photo delete failed`, e)
        if (syncTransportErrorCode(e) === 'not-found') done.push(filename)
      }
    }
    photoDeletesDone(done)
    if (!deleted.length) return
    const next: ImageSyncBookkeeping = {
      ...(usePreferences.getState().iCloudImageSync ?? {}),
    }
    for (const filename of deleted) delete next[filename]
    setPrefsIfChanged({ iCloudImageSync: next })
    logger.log(`${tag()} replaced photos deleted`, { deleted: deleted.length })
  })
}

const newRevision = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

function reviseLegacyAvatars(sources: AvatarSource[]): void {
  for (const source of sources) {
    if (source.revision) continue
    if (source.kind === 'profile') {
      const avatar = useProfile.getState().avatar
      if (avatar?.type === 'image' && !avatar.revision)
        useProfile.getState().setAvatar({ ...avatar, revision: newRevision() })
      continue
    }
    const avatar = useContacts
      .getState()
      .contacts.find((contact) => contact.id === source.id)?.avatar
    if (avatar?.type === 'image' && !avatar.revision)
      useContacts.getState().updateContact({
        id: source.id,
        avatar: { ...avatar, revision: newRevision() },
      })
  }
}

async function imagePushesSettled(): Promise<void> {
  while (imagePushJob) await imagePushJob
}

function pushImagesIfEnabled(
  trigger: ImagePushTrigger,
  publishedSources?: AvatarSource[]
): Promise<void> {
  return serializeImages(async () => {
    await pushImagesInner(trigger, publishedSources)
    await pushNoteImagesInner(trigger, !!publishedSources)
    pullForDeletedPhotos()
  })
}

async function pushNoteImagesInner(
  trigger: ImagePushTrigger,
  published: boolean
): Promise<void> {
  const epoch = photoEpoch()
  const prefs = usePreferences.getState()
  if (!photosTravel() || !canSync()) return
  if (syncTransport().binaryWritesPaused) return
  if (!published && prefs.iCloudSyncPendingPush) return
  if (!hasSyncEngine()) return
  const ids = referencedNoteImageIds()
  if (!ids.size) return
  try {
    const result = await pushNoteImages({
      ids,
      localPath: noteImageFilePath,
      bookkeeping: prefs.iCloudImageSync ?? {},
      deps: buildImageSyncDeps(false, epoch),
      trigger,
    })

    if (epoch !== photoEpoch()) return
    setPrefsIfChanged({ iCloudImageSync: result.bookkeeping })
    if (!result.uploaded && !result.failed) return
    logger.log(`${tag()} note photo push`, {
      uploaded: result.uploaded,
      failed: result.failed,
    })
  } catch (e) {
    logger.error(`${tag()} note photo push failed`, e)
    errorTracking.captureException(e, { iCloudSync: 'note-image-push' })
  }
}

async function pullNoteImagesInner(oneShot: boolean): Promise<void> {
  if (!photosTravel()) return
  if (!hasSyncEngine()) return
  if (!oneShot && !canSync()) return
  const epoch = photoEpoch()
  const deps = buildImageSyncDeps(oneShot, epoch)
  const ids: string[] = []
  for (const id of referencedNoteImageIds()) {
    if (isNoteImageKnownLocal(id)) continue
    if ((await deps.fs.getModifiedAt(noteImageFilePath(id))) != null) {
      markNoteImagesLocal([id])
      continue
    }
    ids.push(id)
  }
  if (!ids.length) return
  try {
    const result = await pullNoteImages({
      ids,
      localPath: noteImageFilePath,
      deps,
      prepare: ensureNoteImageDirectory,
    })
    if (epoch !== photoEpoch()) return
    markNoteImagesLocal(result.downloaded)
    if (Object.keys(result.seen).length)
      setPrefsIfChanged({
        iCloudImageSync: {
          ...(usePreferences.getState().iCloudImageSync ?? {}),
          ...result.seen,
        },
      })
    if (result.downloaded.length) noteImagesArrived()
    if (result.downloaded.length || result.failed) {
      logger.log(`${tag()} note photo pull`, {
        downloaded: result.downloaded.length,
        failed: result.failed,
      })
    }
  } catch (e) {
    logger.error(`${tag()} note photo pull failed`, e)
    errorTracking.captureException(e, { iCloudSync: 'note-image-pull' })
  }
}
async function pushImagesInner(
  trigger: ImagePushTrigger,
  publishedSources?: AvatarSource[]
): Promise<void> {
  const epoch = photoEpoch()
  const prefs = usePreferences.getState()
  if (!avatarPhotosTravel()) return
  if (!photosTravel() || !canSync()) return

  if (syncTransport().binaryWritesPaused) return
  if (!publishedSources && prefs.iCloudSyncPendingPush) return
  if (!hasSyncEngine()) return
  try {
    const sources =
      publishedSources ??
      collectLocalAvatarSources({
        contacts: useContacts.getState().contacts,
        profileAvatar: useProfile.getState().avatar,
        profileUpdatedAt: useProfile.getState().profileUpdatedAt.avatar,
        documentDirectory: DOCUMENT_DIR,
      })
    if (sources.length === 0) return

    const onCloud = syncTransport().kind === 'cloud'
    if (onCloud) reviseLegacyAvatars(sources)
    const uploadable = onCloud
      ? sources.filter((source) => source.revision)
      : sources
    if (uploadable.length === 0) return
    const deps = buildImageSyncDeps(false, epoch)
    const result = await pushAllImages({
      sources: uploadable,
      bookkeeping: prefs.iCloudImageSync ?? {},
      deps,
      trigger,
    })
    if (epoch !== photoEpoch()) return
    setPrefsIfChanged({ iCloudImageSync: result.bookkeeping })

    const firstError = Object.values(result.bookkeeping).find(
      (e) => e.lastError
    )?.lastError
    logger.log(`${tag()} image push`, {
      trigger,
      uploaded: result.uploaded,
      failed: result.failed,
      skipped: result.skipped,
      ...(firstError ? { firstError } : {}),
    })
  } catch (e) {
    logger.error(`${tag()} image push failed`, e)
    errorTracking.captureException(e, { iCloudSync: 'image-push' })
  }
}

let materializingImages = false
function pullImagesIfEnabled(oneShot = false): Promise<void> {
  return serializeImages(async () => {
    await pullImagesInner(oneShot)
    await pullNoteImagesInner(oneShot)
  })
}

let imagePullJob: Promise<void> | null = null
let imagePullQueued = false
function startImagePull(): void {
  if (imagePullJob) {
    imagePullQueued = true
    return
  }
  imagePullJob = pullImagesIfEnabled()
    .catch((e) => logger.warn(`${tag()} image pull job failed`, e))
    .finally(() => {
      imagePullJob = null
      if (!imagePullQueued) return
      imagePullQueued = false
      startImagePull()
    })
}

async function imagePullsSettled(): Promise<void> {
  while (imagePullJob) await imagePullJob
}
async function pullImagesInner(oneShot = false): Promise<void> {
  const epoch = photoEpoch()
  const prefs = usePreferences.getState()
  if (!avatarPhotosTravel()) return
  if (!photosTravel()) return
  if (!hasSyncEngine()) return
  if (!oneShot && !canSync()) return
  try {
    const expected = collectExpectedMarkerSources({
      contacts: useContacts.getState().contacts,
      profileAvatar: useProfile.getState().avatar,
      profileUpdatedAt: useProfile.getState().profileUpdatedAt.avatar,
      documentDirectory: DOCUMENT_DIR,
    })

    const sources =
      syncTransport().kind === 'cloud'
        ? expected.filter((source) => source.revision)
        : expected
    if (sources.length === 0) return
    const deps = buildImageSyncDeps(oneShot, epoch)
    const result = await pullMissingImages({
      expectedSources: sources,
      bookkeeping: prefs.iCloudImageSync ?? {},
      deps,
    })

    if (epoch !== photoEpoch()) return
    if (result.failed > 0) {
      logger.warn(`${tag()} image pull: downloads failed`, {
        failed: result.failed,
      })
    }
    if (result.downloaded.length === 0) {
      setPrefsIfChanged({ iCloudImageSync: result.bookkeeping })
      return
    }
    const contactsState = useContacts.getState()
    const profileState = useProfile.getState()
    const applied = photosTravel()
      ? applyDownloadedAvatars({
          contacts: contactsState.contacts,
          profileAvatar: profileState.avatar,
          profileUpdatedAt: profileState.profileUpdatedAt.avatar,
          downloaded: result.downloaded,
        })
      : { contacts: contactsState.contacts, profileAvatar: profileState.avatar }

    if (applied.contacts !== contactsState.contacts) {
      materializingImages = true
      try {
        contactsState.set({ contacts: applied.contacts })
      } finally {
        materializingImages = false
      }
    }
    if (
      applied.profileAvatar &&
      applied.profileAvatar !== profileState.avatar
    ) {
      useProfile.setState({ avatar: applied.profileAvatar })
    }
    const deletedPaths = new Set<string>()
    for (const download of result.downloaded) {
      const obsolete = obsoleteDownloadPaths({
        contacts: useContacts.getState().contacts,
        deletedContacts: useContacts.getState().deletedContacts,
        profileAvatar: useProfile.getState().avatar,
        downloaded: [download],
        documentDirectory: DOCUMENT_DIR,
      })
      for (const path of obsolete) {
        if (deletedPaths.has(path)) continue
        await deleteAvatarFile(path)
        deletedPaths.add(path)
      }
    }

    for (const download of result.downloaded) {
      if (deletedPaths.has(download.localUri.split('?')[0]))
        delete result.bookkeeping[
          filenameForSource({ ...download, localPath: '' })
        ]
    }
    setPrefsIfChanged({ iCloudImageSync: result.bookkeeping })
    logger.log(`${tag()} image pull`, {
      downloaded: result.downloaded.length,
      missing: result.missing.length,
    })
  } catch (e) {
    logger.error(`${tag()} image pull failed`, e)
    errorTracking.captureException(e, { iCloudSync: 'image-pull' })
  }
}

function gcImagesIfEnabled(): Promise<void> {
  if (gcInFlight) return gcInFlight
  if (pullInFlight) return Promise.resolve()
  gcStopRequested = false
  gcStarted = false
  gcInFlight = serializeImages(gcImages).finally(() => {
    gcInFlight = null
    gcStarted = false
  })
  return gcInFlight
}

const sameIds = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id))

async function gcImages(): Promise<void> {
  if (!photosTravel()) return
  if (!hasSyncEngine()) return

  if (pullInFlight) return
  gcStopRequested = false
  gcStarted = true
  try {
    const { contacts, deletedContacts } = useContacts.getState()
    const { avatar } = useProfile.getState()

    const restorable = usesCloudSync() ? deletedContacts : []
    const active: ActiveIdentity[] = [...contacts, ...restorable]
      .filter((c) => c.avatar?.type === 'image')
      .map((c) => ({ kind: 'contact', id: c.id, revision: c.avatar?.revision }))
    if (avatar?.type === 'image') {
      active.push({ kind: 'profile', revision: avatar.revision })
    }
    const epoch = photoEpoch()
    const deps = buildImageSyncDeps(false, epoch)
    const result = avatarPhotosTravel()
      ? await gcOrphanImages({
          activeIdentities: active,
          deletions: [
            ...useContacts.getState().deletedContacts.map((c) => ({
              identity: { kind: 'contact' as const, id: c.id },
              deletedAt: c.updatedAt ?? 0,
            })),
            ...contacts
              .filter((c) => c.updatedAt && c.updatedAt > 1 && c.avatar)
              .map((c) => ({
                identity: { kind: 'contact' as const, id: c.id },
                deletedAt: c.updatedAt!,
              })),
            ...(useProfile.getState().profileUpdatedAt.avatar
              ? [
                  {
                    identity: { kind: 'profile' as const },
                    deletedAt: useProfile.getState().profileUpdatedAt.avatar,
                  },
                ]
              : []),
          ],
          deps,

          shouldStop: () =>
            gcStopRequested ||
            useContacts.getState().contacts !== contacts ||
            useProfile.getState().avatar !== avatar,
        })
      : ({ deleted: [], stopped: false } satisfies GcResult)
    if (result.stopped) {
      logger.log(`${tag()} image gc stopped early`, {
        deleted: result.deleted.length,
      })
    }

    const referenced = referencedNoteImageIds()
    const notes = result.stopped
      ? { deleted: [], stopped: true }
      : await gcNoteImages({
          referenced,
          deps,
          shouldStop: () =>
            gcStopRequested || !sameIds(referencedNoteImageIds(), referenced),
        })
    const deletedFiles = [...result.deleted, ...notes.deleted]
    if (deletedFiles.length > 0 && epoch === photoEpoch()) {
      const next: ImageSyncBookkeeping = {
        ...(usePreferences.getState().iCloudImageSync ?? {}),
      }
      for (const filename of deletedFiles) delete next[filename]
      setPrefsIfChanged({ iCloudImageSync: next })
      logger.log(`${tag()} image gc`, {
        deleted: result.deleted.length,
        notePhotos: notes.deleted.length,
      })
    }
    if (!result.stopped && !notes.stopped)
      await syncTransport().migratePhotos?.(
        () => gcStopRequested || deps.canTransfer?.() === false
      )
  } catch (e) {
    logger.error(`${tag()} image gc failed`, e)
    errorTracking.captureException(e, { iCloudSync: 'image-gc' })
  }
}

export function push(
  reason: string,
  { ifChanged = false }: { ifChanged?: boolean } = {}
): Promise<boolean> {
  if (pushInFlight) {
    if (ifChanged || pushInFlightWrites) return pushInFlight
    return pushInFlight.then(() => push(reason))
  }
  let succeeded = false
  pushInFlightWrites = !ifChanged
  pushInFlight = pushInner(reason, ifChanged)
    .then((result) => {
      succeeded = result
      return result
    })
    .finally(() => {
      pushInFlight = null

      if (
        succeeded &&
        usePreferences.getState().iCloudSyncPendingPush &&
        canSync()
      )
        schedulePush()
    })
  return pushInFlight
}
async function calibrateClock(): Promise<void> {
  const offset = await refreshSyncClock()
  if (offset !== null)
    setPrefsIfChanged({
      iCloudClockOffsetMs: offset,
      iCloudClockCalibrated: true,
    })
}

async function pushInner(reason: string, ifChanged: boolean): Promise<boolean> {
  perf.count('sync:push')
  if (!canSync()) {
    setPrefsIfChanged({ iCloudSyncPendingPush: true })
    logger.log(`${tag()} push skipped (canSync=false)`, { reason })
    return false
  }

  try {
    await calibrateClock()
    if (!canSync()) {
      setPrefsIfChanged({ iCloudSyncPendingPush: true })
      return false
    }
    const generation = editGeneration

    const prunePlan = mergedForPrune
    const deviceId = ensureDeviceId()
    const filename = filenameForDevice(deviceId)
    const imageSources = collectLocalAvatarSources({
      contacts: useContacts.getState().contacts,
      profileAvatar: useProfile.getState().avatar,
      documentDirectory: DOCUMENT_DIR,
    })
    const photosMark = publishedPhotosMark()
    const photoReferences = deletesReplacedPhotos()
      ? currentPhotoReferences()
      : null
    const payload = buildPayload({
      deviceId,
      deviceName: syncDeviceName() ?? undefined,
    })
    const json = JSON.stringify(payload)
    logger.log(`${tag()} push start`, {
      reason,
      filename,
      writtenAt: payload.writtenAt,
      bytes: json.length,
      contacts: payload.contactStore.contacts.length,
      deletedContacts: payload.contactStore.deletedContacts.length,
      conversations: payload.conversationStore.conversations.length,
      deletedConversations:
        payload.conversationStore.deletedConversations?.length ?? 0,
      serviceReports: countReports(payload.serviceReportStore.serviceReports),
      dayPlans: payload.serviceReportStore.dayPlans.length,
      recurringPlans: payload.serviceReportStore.recurringPlans.length,
      deletedDayPlans: payload.serviceReportStore.deletedDayPlans?.length ?? 0,
      deletedRecurringPlans:
        payload.serviceReportStore.deletedRecurringPlans?.length ?? 0,
      preferenceKeys: Object.keys(payload.preferencesStore.values).length,
    })
    const transport = syncTransport()
    const snapshot =
      transport.writeConfirmsUpload && !transport.skipsUnchangedWrites
        ? publishedSnapshot(payload)
        : null
    const published =
      ifChanged && snapshot ? unchangedSince(snapshot, deviceId) : null
    if (published) perf.count('sync:push-unchanged')
    const modifiedAt = published
      ? published.modifiedAt
      : await withTransportTimeout(
          'write',
          transport.write(filename, json, {
            compact: reason !== 'store-change',
            fold: reason === 'key-change',
          }),
          transport.writeTimeoutMs
        )
    if (!published)
      lastOwnFileModifiedAt =
        snapshot && typeof modifiedAt === 'number' ? modifiedAt : null
    const covered = generation === editGeneration
    const now = Date.now()
    const prefs = usePreferences.getState()
    const confirmsUpload = syncTransport().writeConfirmsUpload

    const awaitsUpload =
      !confirmsUpload && syncTransport().supportsUploadStatus()

    setPrefsIfChanged({
      iCloudSyncPendingPush: !covered,
      lastiCloudSyncAt: now,
      lastiCloudPushedAt: now,
      iCloudPublished:
        published ??
        (snapshot && typeof modifiedAt === 'number'
          ? { ...snapshot, modifiedAt, deviceId }
          : null),
      ...(prefs.iCloudSyncIssue === 'push-failed' && {
        iCloudSyncIssue: null,
        iCloudSyncErrorCode: null,
      }),

      ...(confirmsUpload && uploadedAt(now)),

      ...(awaitsUpload &&
        prefs.iCloudUploadPendingSince === null && {
          iCloudUploadPendingSince: now,
        }),
    })
    if (confirmsUpload) reportUploadRecovered(prefs.iCloudUploadIssue)
    else if (awaitsUpload) {
      uploadGeneration++
      restartUploadChecks()
    }
    resetPushBackoff()
    lastPushRetryAfterMs = null
    publishedThisLaunch = true
    if (!covered) schedulePush()
    if (prunePlan) void pruneEndedWebSnapshots(prunePlan)
    logger.log(`${tag()} push success`, {
      reason,
      filename,
      unchanged: published !== null,
    })
    errorTracking.addBreadcrumb({
      category: 'iCloudSync',
      message: `push (${reason}) ${published ? 'unchanged' : sizeBucket(json.length)}`,
      level: 'info',
    })

    startImagePush(
      reason === 'foreground' ? 'foreground' : 'store-edit',
      imageSources
    )
    if (photoReferences) deleteReplacedPhotos(photoReferences, photosMark)
    return true
  } catch (e) {
    lastOwnFileModifiedAt = null
    const code = syncTransportErrorCode(e)
    lastPushRetryAfterMs =
      e instanceof SyncTransportError ? e.retryAfterMs : null
    if (isExpectedTransportFailure(e)) {
      logger.warn(`${tag()} push failed (${reason})`, e)
      errorTracking.addBreadcrumb({
        category: 'iCloudSync',
        message: `push (${reason}) failed: ${syncTransportErrorCode(e)}`,
        level: 'warning',
      })
    } else {
      logger.error(`${tag()} push failed (${reason})`, e)
      errorTracking.captureException(e, { iCloudSync: 'push' })
    }
    setPrefsIfChanged({
      iCloudSyncPendingPush: true,
      iCloudSyncIssue: 'push-failed',
      iCloudSyncErrorCode: code ?? 'unknown',
    })

    if (code === 'storage-full') recordUploadIssue()
    recordPushFailure(code)
    return false
  }
}

type PublishedSnapshot = NonNullable<
  ReturnType<typeof usePreferences.getState>['iCloudPublished']
>

const PUBLISHED_MAX_AGE_MS = 24 * 60 * 60_000

function publishedSnapshot(
  payload: SyncPayload
): Pick<PublishedSnapshot, 'hash' | 'claim'> {
  const { revenueCat, ...data } = payload
  const json = JSON.stringify({ ...data, writtenAt: 0 })
  return {
    hash: `${json.length}:${contentHash(json)}`,
    claim: revenueCat ? JSON.stringify(revenueCat) : '',
  }
}

function unchangedSince(
  snapshot: Pick<PublishedSnapshot, 'hash' | 'claim'>,
  deviceId: string
): PublishedSnapshot | null {
  const published = usePreferences.getState().iCloudPublished
  if (
    !published ||
    published.deviceId !== deviceId ||
    published.modifiedAt !== lastOwnFileModifiedAt ||
    Math.abs(syncNow() - published.modifiedAt) >= PUBLISHED_MAX_AGE_MS ||
    published.hash !== snapshot.hash
  )
    return null
  const claimLoading = !ownClaimSettled && snapshot.claim === ''
  return claimLoading || published.claim === snapshot.claim ? published : null
}

async function pruneEndedWebSnapshots(plan: {
  files: ReadonlyMap<string, number>
  generation: number
}): Promise<void> {
  const transport = syncTransport()
  if (
    prunedThisLaunch ||
    mergedForPrune !== plan ||
    plan.generation !== completePullGeneration() ||
    !usesCloudSync() ||
    !transport.deleteEndedWebSnapshots
  )
    return
  prunedThisLaunch = true
  mergedForPrune = null
  try {
    const deleted = await transport.deleteEndedWebSnapshots(plan.files)
    if (deleted.length)
      logger.log(`${tag()} removed signed-out browsers' slots`, {
        count: deleted.length,
      })
  } catch (e) {
    prunedThisLaunch = false
    logger.warn(`${tag()} couldn't remove signed-out browsers' slots`, e)
  }
}

function isExpectedTransportFailure(error: unknown): boolean {
  const code = syncTransportErrorCode(error)
  return code !== null && code !== 'unknown' && code !== 'not-found'
}

const uploadedAt = (at: number) => ({
  lastiCloudUploadedAt: at,
  iCloudUploadPendingSince: null,
  iCloudUploadIssue: null,
})

function reportUploadRecovered(
  previousIssue: PreferencesState['iCloudUploadIssue']
): void {
  if (!previousIssue) return
  logger.log(`${tag()} upload recovered`, { previousIssue })
  analytics.capture('icloud_sync_upload_recovered', {
    previous_issue: analyticsReason(previousIssue),
  })
}

function recordUploadIssue(): void {
  if (usePreferences.getState().iCloudUploadIssue === 'icloud-full') return
  setPrefsIfChanged({ iCloudUploadIssue: 'icloud-full' })
  analytics.capture('icloud_sync_upload_failed', {
    reason: analyticsReason('icloud-full'),
  })
}

function awaitingUpload(): boolean {
  const prefs = usePreferences.getState()
  return prefs.iCloudUploadPendingSince !== null || !!prefs.iCloudUploadIssue
}

function cancelUploadChecks(): void {
  if (uploadCheckTimer) clearTimeout(uploadCheckTimer)
  uploadCheckTimer = null
  uploadChecks = 0
}

function restartUploadChecks(): void {
  cancelUploadChecks()
  scheduleUploadCheck()
}

function scheduleUploadCheck(): void {
  if (syncTransport().writeConfirmsUpload) return
  if (!installed || uploadCheckTimer || !awaitingUpload()) return
  if (AppState.currentState !== 'active' || !canSync()) return
  const delay = UPLOAD_CHECK_DELAYS_MS[uploadChecks++]
  if (delay === undefined) return
  uploadCheckTimer = setTimeout(() => {
    uploadCheckTimer = null
    void checkUpload().then((verdict) => {
      if (verdict !== 'uploaded') scheduleUploadCheck()
    })
  }, delay)
}

export function checkUpload(): Promise<UploadVerdict | null> {
  if (uploadCheckInFlight) return uploadCheckInFlight
  uploadCheckInFlight = checkUploadInner().finally(() => {
    uploadCheckInFlight = null
  })
  return uploadCheckInFlight
}

async function checkUploadInner(): Promise<UploadVerdict | null> {
  if (syncTransport().writeConfirmsUpload) return null
  if (!awaitingUpload() || !canSync()) return null
  if (!syncTransport().supportsUploadStatus()) {
    setPrefsIfChanged({
      iCloudUploadPendingSince: null,
      iCloudUploadIssue: null,
    })
    return null
  }
  const generation = uploadGeneration
  let status: UploadStatus | null
  try {
    status = await syncTransport().uploadStatus(
      filenameForDevice(ensureDeviceId())
    )
  } catch (e) {
    logger.warn(`${tag()} upload status unavailable`, e)
    return null
  }

  if (!status || !canSync()) return null
  const verdict = classifyUploadStatus(status)
  const previousIssue = usePreferences.getState().iCloudUploadIssue
  switch (verdict) {
    case 'uploaded':
      if (generation !== uploadGeneration) return 'waiting'
      cancelUploadChecks()
      setPrefsIfChanged(uploadedAt(Date.now()))
      reportUploadRecovered(previousIssue)
      break
    case 'icloud-full':
    case 'upload-failed':
      if (previousIssue === verdict) break
      setPrefsIfChanged({ iCloudUploadIssue: verdict })
      logger.warn(`${tag()} upload failed`, { verdict, error: status.error })
      errorTracking.addBreadcrumb({
        category: 'iCloudSync',
        message: `upload failed (${verdict})`,
        level: 'warning',
      })
      analytics.capture('icloud_sync_upload_failed', {
        reason: analyticsReason(verdict),
      })
      break
    case 'unreachable':
      logger.log(`${tag()} upload waiting: iCloud unreachable`)
      break
    case 'waiting':
      break
  }
  return verdict
}

const analyticsReason = (issue: 'icloud-full' | 'upload-failed') =>
  issue === 'icloud-full' ? 'icloud_full' : 'other'

const pushStoreChange = () => {
  pushScheduled = false

  if (!usePreferences.getState().iCloudSyncPendingPush) {
    perf.count('sync:push-skipped')
    return
  }
  void push('store-change', { ifChanged: true })
}

const debouncedSnapshotPush = debounce(pushStoreChange, PUSH_DEBOUNCE_MS, {
  leading: false,
  trailing: true,
})

let lastChangePushAt = -Infinity
let changePushTimer: ReturnType<typeof setTimeout> | null = null

const debouncedChangePush = debounce(
  () => {
    const wait = lastChangePushAt + CHANGE_PUSH_INTERVAL_MS - Date.now()
    if (wait <= 0) {
      lastChangePushAt = Date.now()
      pushStoreChange()
      return
    }
    if (changePushTimer) return
    changePushTimer = setTimeout(() => {
      changePushTimer = null
      lastChangePushAt = Date.now()
      pushStoreChange()
    }, wait)
  },
  CHANGE_PUSH_DEBOUNCE_MS,
  { leading: false, trailing: true, maxWait: CHANGE_PUSH_MAX_WAIT_MS }
)

const debouncedPush = Object.assign(
  () =>
    syncTransport().skipsUnchangedWrites
      ? debouncedChangePush()
      : debouncedSnapshotPush(),
  {
    flush() {
      debouncedSnapshotPush.flush()
      debouncedChangePush.cancel()
      if (changePushTimer) clearTimeout(changePushTimer)
      changePushTimer = null
      if (pushScheduled) {
        lastChangePushAt = Date.now()
        pushStoreChange()
      }
    },
    cancel() {
      debouncedSnapshotPush.cancel()
      debouncedChangePush.cancel()
      if (changePushTimer) clearTimeout(changePushTimer)
      changePushTimer = null
    },
  }
)

function schedulePush() {
  editGeneration++
  setPrefsIfChanged({ iCloudSyncPendingPush: true })
  if (!canSync()) {
    return
  }

  if (Date.now() < nextPushAllowedAt) {
    armPushRetry()
    return
  }
  pushScheduled = true
  debouncedPush()
}

class ICloudReadError extends Error {}

export async function pullAndMerge(reason: string): Promise<boolean> {
  return (await pull(reason)).changed
}

export async function pullBeforeCalendarPublish(): Promise<void> {
  const check = (outcome: PullOutcome) => {
    if (!outcome.complete)
      throw new ICloudReadError('iCloud data could not be fully read')
  }
  if (!canSync()) throw new ICloudReadError('iCloud data sync unavailable')
  if (!(await syncTransport().waitForInitialScan()))
    throw new ICloudReadError('iCloud data scan incomplete')

  const since = lastForegroundAt()
  const fresh = pullInFlight
    ? pullInFlightStartedAt >= since
    : completePullStartedAt >= since
  if (!fresh) check(await pull('calendar-publish'))
  while (pullInFlight) check(await pullInFlight)
  if (!canSync()) throw new ICloudReadError('iCloud data sync unavailable')
}

function pull(reason: string): Promise<PullOutcome> {
  if (resetInProgress) {
    pullDeferredReason ??= reason

    lastPullComplete = false
    return Promise.resolve({ changed: false, complete: false })
  }
  if (pullInFlight) {
    if (!pullQueuedReason) pullQueuedReason = reason
    return pullInFlight
  }
  const startedAt = Date.now()
  const started = ++pullsStarted
  pullInFlightStartedAt = startedAt

  const settledGeneration = completePullGeneration()
  const onCloudSync = usesCloudSync()

  pullInFlight = Promise.resolve().then(async () => {
    try {
      if (gcInFlight && gcStarted) {
        gcStopRequested = true
        await Promise.race([
          gcInFlight,
          new Promise((resolve) => setTimeout(resolve, GC_STOP_WAIT_MS)),
        ])
      }
      lastReadFoundFiles = false
      const outcome = await pullAndMergeInner(reason, settledGeneration)
      lastPullComplete = outcome.complete
      if (outcome.complete) {
        completePullStartedAt = startedAt
        completePull = started

        if (deletedPhotos.size) {
          const { all } = currentPhotoReferences()
          for (const name of deletedPhotos.keys())
            if (!all.has(name)) deletedPhotos.delete(name)
          if (deletedPhotos.size) startImagePush('store-edit')
        }
      }
      if (outcome.complete && lastReadFoundFiles) markCompleteICloudPull()

      if (outcome.claimsRead && onCloudSync && usesCloudSync()) {
        markCompletePull(settledGeneration)

        if (cloudSyncOnly() && !prunedThisLaunch)
          mergedForPrune = {
            files: lastReadModifiedAt,
            generation: settledGeneration,
          }
      }
      return outcome
    } finally {
      const queued = pullQueuedReason
      pullQueuedReason = null
      pullInFlight = null
      if (queued) void pull(queued)
    }
  })
  return pullInFlight
}

function scheduleReadRetry(): void {
  if (!installed || readRetryTimer) return
  if (AppState.currentState !== 'active' || !canSync()) return
  const delay = READ_RETRY_DELAYS_MS[readRetries]
  if (delay === undefined) {
    logger.warn(`${tag()} read retries exhausted`)
    return
  }
  readRetries++
  readRetryTimer = setTimeout(() => {
    readRetryTimer = null
    if (AppState.currentState !== 'active' || !canSync()) return
    void pull('read-retry')
  }, delay)
}

function cancelReadRetry(): void {
  if (readRetryTimer) clearTimeout(readRetryTimer)
  readRetryTimer = null
  readRetries = 0
}

function canApplyPull(reason: string): boolean {
  if (resetInProgress) {
    pullDeferredReason ??= reason
    return false
  }
  return canSync()
}

async function pullAndMergeInner(
  reason: string,
  generation: number
): Promise<PullOutcome> {
  perf.count('sync:pull')

  const setPeerClaims = (claims: readonly AccountClaim[]) => {
    if (generation === completePullGeneration()) setPeerAccountClaims(claims)
  }
  if (!canSync()) {
    logger.log(`${tag()} pullAndMerge skipped (canSync=false)`, { reason })
    return { changed: false, complete: false }
  }

  logger.log(`${tag()} pullAndMerge start`, { reason })

  const deviceId = ensureDeviceId()
  const ownFilename = filenameForDevice(deviceId)

  const seenAt = nextReadStamp()
  let read: SyncRead
  try {
    read = await withTransportTimeout(
      'read',
      syncTransport().readFiles(isPayloadFilename, {
        listOnly: (filename) => filename === ownFilename,
      }),
      TRANSPORT_READ_TIMEOUT_MS
    )
  } catch (e) {
    const expected = isExpectedTransportFailure(e)
    if (expected) logger.warn(`${tag()} read failed (${reason})`, e)
    else logger.error(`${tag()} read failed (${reason})`, e)

    if (readRetries === 0 && !expected) {
      errorTracking.captureException(e, { iCloudSync: 'pull' })
    }
    setPrefsIfChanged({
      iCloudSyncIssue: 'read-failed',
      iCloudSyncErrorCode: syncTransportErrorCode(e) ?? 'unknown',
    })
    scheduleReadRetry()
    lastOwnFileModifiedAt = null
    return { changed: false, complete: false, ownFile: null }
  }
  cancelReadRetry()
  lastOwnFileModifiedAt =
    read.files.find((file) => file.filename === ownFilename)?.modifiedAt ?? null
  let issue:
    | 'newer-version'
    | 'other-account'
    | 'invalid-file'
    | 'read-failed'
    | null = null
  const { files, pending } = read
  lastReadFoundFiles = files.length > 0

  lastReadModifiedAt = new Map()

  const ownFile =
    files.some((f) => f.filename === ownFilename) ||
    (pending ?? []).includes(ownFilename)
  let complete = (pending?.length ?? 0) === 0
  if (!complete) {
    issue = 'read-failed'
    scheduleReadRetry()
  }

  logger.log(`${tag()} pullAndMerge: read`, {
    reason,
    totalFiles: files.length,
    filenames: files.map((f) => f.filename),
    pending,
  })

  let claimsRead = complete
  if (files.length === 0) {
    setPeerClaims([])
    usePreferences.getState().set({
      lastiCloudPulledAt: Date.now(),
      iCloudSyncIssue: issue,
      iCloudSyncErrorCode: null,
    })
    logger.log(`${tag()} pullAndMerge: no remote files`, { reason })
    errorTracking.addBreadcrumb({
      category: 'iCloudSync',
      message: `pull (${reason}) — no remote`,
      level: 'info',
    })
    return { changed: false, complete, ownFile, claimsRead }
  }

  let remotePayloads: Array<{
    payload: SyncPayload
    filename: string
    modifiedAt: number
  }> = []
  const legacyFilenames: string[] = []
  const unparsed: SyncDeviceFiles = {}

  const partlyRead = new Set<string>()
  for (const file of files) {
    if (file.filename === ownFilename) continue
    let dropped: string[] = []
    let rejection: PayloadRejection | undefined
    const parsed = parsePayload(
      file.json,
      (fields) => (dropped = fields),
      (rejected) => (rejection = rejected)
    )
    if (dropped.length) {
      partlyRead.add(file.filename)
      reportDroppedFields(file.filename, dropped)

      if (dropped.some((field) => PHOTO_OWNER_FIELD.test(field)))
        complete = false
    }
    if (!parsed) {
      unparsed[file.filename] = unparsedDeviceFile(file, seenAt)
      complete = false
      if (isLockedPlaceholder(file.json)) {
        if (issue !== 'newer-version') issue = 'other-account'
        continue
      }
      issue = isNewerPayloadVersion(file.json)
        ? 'newer-version'
        : (issue ?? 'invalid-file')
      if (isNewerPayloadVersion(file.json)) {
        logger.warn(`${tag()} pullAndMerge: skipping newer payload version`, {
          reason,
          filename: file.filename,
        })
        errorTracking.addBreadcrumb({
          category: 'iCloudSync',
          message: `pull (${reason}) — skipped newer payload version; image GC paused`,
          level: 'warning',
        })
        continue
      }
      reportInvalidPayload(reason, file, rejection)
      continue
    }
    remotePayloads.push({
      payload: alignPayloadClock(parsed, file.modifiedAt),
      filename: file.filename,
      modifiedAt: file.modifiedAt,
    })
    if (isLegacyFilename(file.filename)) {
      legacyFilenames.push(file.filename)
    }
  }

  setPeerClaims(
    remotePayloads
      .map((r) => r.payload.revenueCat)
      .filter((claim): claim is AccountClaim => claim !== undefined)
  )

  claimsRead &&= Object.keys(unparsed).length === 0
  lastReadModifiedAt = new Map(
    files
      .filter((f) => !partlyRead.has(f.filename) && !(f.filename in unparsed))
      .map((f) => [f.filename, f.modifiedAt])
  )

  const localEpoch = usePreferences.getState().iCloudResetEpoch
  const newestEpoch = newestResetEpoch(
    remotePayloads.map((r) => r.payload.resetEpoch)
  )
  recordDeviceFiles({
    read,
    ownFilename,
    deviceId,
    remotePayloads,
    unparsed,
    epoch: newestResetEpoch([newestEpoch, localEpoch]),
    seenAt,
  })
  if (compareResetEpochs(newestEpoch, localEpoch) > 0) {
    if (!canApplyPull(reason))
      return { changed: false, complete: false, ownFile }
    const adopted = await adoptResetEpoch(
      reason,
      remotePayloads
        .filter(
          (r) => compareResetEpochs(r.payload.resetEpoch, newestEpoch) === 0
        )
        .map((r) => r.payload),
      complete,
      issue
    )
    return { ...adopted, claimsRead }
  }
  const preReset = remotePayloads.filter(
    (r) => compareResetEpochs(r.payload.resetEpoch, localEpoch) < 0
  )
  if (preReset.length > 0) {
    logger.log(`${tag()} pullAndMerge: ignoring pre-reset payloads`, {
      reason,
      filenames: preReset.map((r) => r.filename),
    })
    errorTracking.addBreadcrumb({
      category: 'iCloudSync',
      message: `pull (${reason}) — ignored ${preReset.length} pre-reset payload(s)`,
      level: 'info',
    })
    remotePayloads = remotePayloads.filter((r) => !preReset.includes(r))
  }

  let freshest: (typeof remotePayloads)[number] | null = null
  for (const r of remotePayloads) {
    if (!freshest || r.modifiedAt > freshest.modifiedAt) {
      freshest = r
    }
  }

  const now = syncNow()
  usePreferences.getState().set({
    lastiCloudPulledAt: now,
    iCloudSyncIssue: issue,
    iCloudSyncErrorCode: null,
    ...(freshest
      ? {
          lastiCloudRemoteWrittenAt: freshest.payload.writtenAt,
          lastiCloudRemoteDeviceId: freshest.payload.deviceId,
          lastiCloudRemoteDeviceName: freshest.payload.deviceName ?? null,
        }
      : {}),
  })

  if (remotePayloads.length === 0) {
    logger.log(`${tag()} pullAndMerge: no foreign payloads`, {
      reason,
      totalFiles: files.length,
      skippedOwn: files.some((f) => f.filename === ownFilename),
    })

    return { changed: false, complete, ownFile, claimsRead }
  }

  if (!canApplyPull(reason)) return { changed: false, complete: false, ownFile }

  const local = localMergeState()

  logger.log(`${tag()} pullAndMerge: local snapshot`, {
    reason,
    contacts: local.contacts.length,
    deletedContacts: local.deletedContacts.length,
    conversations: local.conversations.length,
    deletedConversations: local.deletedConversations.length,
    serviceReports: countReports(local.serviceReports),
    dayPlans: local.dayPlans.length,
    recurringPlans: local.recurringPlans.length,
    deletedDayPlans: local.deletedDayPlans.length,
    deletedRecurringPlans: local.deletedRecurringPlans.length,
    preferenceUpdatedAtKeys: Object.keys(local.preferenceUpdatedAt).length,
  })

  const { changed: anyChanged, merged: acc } = mergePayloadsInto(
    local,
    remotePayloads.map((r) => r.payload)
  )

  logger.log(`${tag()} pullAndMerge: merge result`, {
    reason,
    changed: anyChanged,
    remoteFiles: remotePayloads.length,
    legacyFiles: legacyFilenames.length,
    contacts: acc.contacts.length,
    deletedContacts: acc.deletedContacts.length,
    conversations: acc.conversations.length,
    deletedConversations: acc.deletedConversations.length,
    serviceReports: countReports(acc.serviceReports),
    dayPlans: acc.dayPlans.length,
    recurringPlans: acc.recurringPlans.length,
    deletedDayPlans: acc.deletedDayPlans.length,
    deletedRecurringPlans: acc.deletedRecurringPlans.length,
  })

  if (!anyChanged) {
    startImagePull()
    return { changed: false, complete, ownFile, claimsRead }
  }

  applyMergedState(acc, local)
  setPrefsIfChanged({
    lastiCloudSyncAt: Date.now(),
    lastiCloudPulledAt: Date.now(),
  })

  logger.log(`${tag()} pullAndMerge: applied merge to stores`, {
    reason,
    contactsNow: useContacts.getState().contacts.length,
    conversationsNow: useConversations.getState().conversations.length,
    serviceReportsNow: countReports(useServiceReport.getState().serviceReports),
  })

  errorTracking.addBreadcrumb({
    category: 'iCloudSync',
    message: `pull (${reason}) — merged changes`,
    level: 'info',
  })

  startImagePull()

  return { changed: true, complete, ownFile, claimsRead }
}

let lastReadStamp = 0
function nextReadStamp(): number {
  lastReadStamp = Math.max(Date.now(), lastReadStamp + 1)
  return lastReadStamp
}

function unparsedDeviceFile(file: SyncFile, seenAt: number): SyncDeviceFile {
  return {
    deviceId: deviceIdFromSyncFilename(file.filename),
    deviceName: null,
    writtenAt: null,
    modifiedAt: file.modifiedAt,
    status: isLockedPlaceholder(file.json)
      ? 'other-account'
      : isNewerPayloadVersion(file.json)
        ? 'newer-version'
        : 'unreadable',
    seenAt,
  }
}

function recordDeviceFiles(args: {
  read: SyncRead
  ownFilename: string
  deviceId: string
  remotePayloads: Array<{
    payload: SyncPayload
    filename: string
    modifiedAt: number
  }>
  unparsed: SyncDeviceFiles
  epoch: ResetEpoch | null
  seenAt: number
}): void {
  if (!canSync()) return
  const { read, ownFilename, seenAt } = args
  const observed: SyncDeviceFiles = { ...args.unparsed }
  const own = read.files.find((file) => file.filename === ownFilename)
  if (own) {
    observed[ownFilename] = {
      deviceId: args.deviceId,
      deviceName: syncDeviceName(),
      writtenAt: null,
      modifiedAt: own.modifiedAt,
      status: 'ok',
      seenAt,
    }
  }
  for (const r of args.remotePayloads) {
    observed[r.filename] = {
      deviceId: r.payload.deviceId ?? null,
      deviceName: r.payload.deviceName ?? null,
      writtenAt: r.payload.writtenAt,
      modifiedAt: r.modifiedAt,
      status:
        compareResetEpochs(r.payload.resetEpoch, args.epoch) < 0
          ? 'pre-reset'
          : 'ok',
      seenAt,
    }
  }
  setPrefsIfChanged({
    iCloudSyncDevices: mergeSyncDeviceFiles(
      usePreferences.getState().iCloudSyncDevices ?? {},
      observed,

      Array.isArray(read.pending) && read.pending.length === 0
    ),
  })
}

export type RemoveSyncDeviceOutcome =
  | 'removed'
  | 'sync-first'
  | 'update-app'
  | 'unavailable'

export async function removeSyncDevice(filename: string): Promise<{
  outcome: RemoveSyncDeviceOutcome
  entry: SyncDeviceFile | null
}> {
  if (!canSync()) return { outcome: 'unavailable', entry: null }
  if (
    filename === filenameForDevice(ensureDeviceId()) ||
    !isPayloadFilename(filename) ||
    !filename.startsWith(SYNC_FILE_PREFIX) ||
    !filename.endsWith(SYNC_FILE_EXT)
  )
    throw new Error('Not another device’s sync file')
  const since = nextReadStamp()
  await pull('remove-device')

  while (pullInFlight) await pullInFlight
  if (!canSync()) return { outcome: 'unavailable', entry: null }
  const entry = usePreferences.getState().iCloudSyncDevices?.[filename] ?? null
  if (!entry) return { outcome: 'removed', entry: null }
  const decision = syncDeviceRemoval(entry, {
    complete: lastPullComplete,
    issue: usePreferences.getState().iCloudSyncIssue,
    since,
  })
  if (decision !== 'allowed') {
    logger.log(`${tag()} device removal blocked`, { filename, decision })
    return { outcome: decision, entry }
  }
  await withTransportTimeout('delete', syncTransport().deleteFile(filename))
  const { [filename]: _removed, ...rest } =
    usePreferences.getState().iCloudSyncDevices ?? {}
  setPrefsIfChanged({ iCloudSyncDevices: rest })
  logger.log(`${tag()} device removed`, { filename, status: entry.status })
  errorTracking.addBreadcrumb({
    category: 'iCloudSync',
    message: `device file removed (${entry.status})`,
    level: 'info',
  })
  return { outcome: 'removed', entry }
}

async function adoptResetEpoch(
  reason: string,
  payloads: SyncPayload[],
  complete: boolean,
  issue: PreferencesState['iCloudSyncIssue']
): Promise<PullOutcome> {
  const remote = foldRemotePayloads(payloads)!
  const epoch = remote.resetEpoch!
  replaceLocalWithRemote(remote)
  setPrefsIfChanged({
    iCloudSyncIssue: issue,
    iCloudResetAdoptedNotice: {
      epochId: epoch.id,
      deviceName: epoch.deviceName ?? null,
      at: Date.now(),
    },
  })
  analytics.capture('icloud_sync_reset_adopted', {
    remote_files: payloads.length,
  })
  logger.log(`${tag()} pullAndMerge: adopted reset`, {
    reason,
    epoch: epoch.id,
    remoteFiles: payloads.length,
  })
  errorTracking.addBreadcrumb({
    category: 'iCloudSync',
    message: `pull (${reason}) — adopted newer reset`,
    level: 'info',
  })
  await push('reset-adopted')
  startImagePull()
  return { changed: true, complete }
}

export function backfillUpdatedAtIfNeeded(): void {
  const prefs = usePreferences.getState()
  const contactStore = useContacts.getState()
  const expired = expireDeletedContactDetails(contactStore.deletedContacts)
  if (
    expired.some(
      (contact, index) => contact !== contactStore.deletedContacts[index]
    )
  )
    contactStore.set({ deletedContacts: expired })
  if (!prefs.hasReconciledSyncDefinitions) {
    const reports = useServiceReport.getState()
    const categories = useCategories.getState()
    const reconciled = reconcileSyncDefinitions({
      ...reports,
      ...contactStore,
      categories: categories.categories,
    })
    useContacts.setState({
      contacts: reconciled.contacts,
      deletedContacts: expireDeletedContactDetails(reconciled.deletedContacts),
      customFieldDefs: reconciled.customFieldDefs,
    })
    useServiceReport.setState({
      serviceReports: reconciled.serviceReports,
      dayPlans: reconciled.dayPlans,
      recurringPlans: reconciled.recurringPlans,
    })
    useCategories.setState({ categories: reconciled.categories })
    setPrefsIfChanged({ hasReconciledSyncDefinitions: true })
  }
  if (prefs.hasMigratedToSyncSchema) return

  const contacts = useContacts.getState()
  const conversations = useConversations.getState()
  const reports = useServiceReport.getState()
  const categories = useCategories.getState()

  contacts.set({
    contacts: contacts.contacts.map((c) =>
      c.updatedAt ? c : { ...c, updatedAt: 1 }
    ),
    deletedContacts: contacts.deletedContacts.map((c) =>
      c.updatedAt ? c : { ...c, updatedAt: 1 }
    ),
  })
  conversations.set({
    conversations: conversations.conversations.map((c) =>
      c.updatedAt ? c : { ...c, updatedAt: 1 }
    ),
  })

  const rebuiltReports: typeof reports.serviceReports = {}
  let reportsMutated = false
  for (const [yearKey, year] of Object.entries(reports.serviceReports)) {
    rebuiltReports[yearKey] = {}
    for (const [monthKey, month] of Object.entries(year)) {
      rebuiltReports[yearKey][monthKey] = month.map((r) => {
        if (r.updatedAt) return r
        reportsMutated = true
        return { ...r, updatedAt: 1 }
      })
    }
  }
  reports.set({
    serviceReports: reportsMutated ? rebuiltReports : reports.serviceReports,
    dayPlans: reports.dayPlans.map((p) =>
      p.updatedAt ? p : { ...p, updatedAt: 1 }
    ),
    recurringPlans: reports.recurringPlans.map((p) =>
      p.updatedAt ? p : { ...p, updatedAt: 1 }
    ),
  })

  categories.set({
    categories: categories.categories.map((c) =>
      c.updatedAt ? c : { ...c, updatedAt: 1 }
    ),
  })

  prefs.set({ hasMigratedToSyncSchema: true })
}

async function catchUp(reason: string): Promise<void> {
  perf.count('sync:catchUp')
  if (!canSync()) return
  backfillUpdatedAtIfNeeded()
  if (catchUpInFlight) {
    catchUpQueuedReason ??= reason
    return
  }
  catchUpInFlight = true
  const pass: CatchUpPass = {
    transport: syncTransport(),
    identity: syncTransport().identityToken(),
    generation: completePullGeneration(),
    finishedAt: null,
    complete: false,
    announced: false,
  }
  lastCatchUpPass = pass
  try {
    await calibrateClock()
    const scanned = await syncTransport().waitForInitialScan(5000)
    const pulled = await pull(reason)
    pass.complete = pulled.complete

    if (
      usePreferences.getState().iCloudSyncPendingPush ||
      pulled.ownFile === false ||
      !publishedThisLaunch
    ) {
      await push(reason, { ifChanged: true })
    } else {
      perf.count('sync:push-skipped')

      startImagePush('foreground')
    }

    restartUploadChecks()

    while (pullInFlight) await pullInFlight

    deletePendingPhotos()

    if (scanned && lastPullComplete) {
      const IMAGE_GC_INTERVAL_MS = 12 * 60 * 60_000
      const IMAGE_GC_KEY = 'ww:last-image-gc-at'
      const now = Date.now()
      let lastGc = 0
      try {
        lastGc = mmkvStorage.getNumber(IMAGE_GC_KEY) ?? 0
      } catch {}
      if (now - lastGc >= IMAGE_GC_INTERVAL_MS) {
        try {
          mmkvStorage.set(IMAGE_GC_KEY, now)
        } catch {}
        void gcImagesIfEnabled()
      }
    } else logger.log(`${tag()} image gc skipped`, { reason, scanned })
  } finally {
    pass.finishedAt = Date.now()
    catchUpInFlight = false
    const queued =
      catchUpQueuedReason ??
      (pass.announced && !pass.complete ? 'icloud-available' : null)
    catchUpQueuedReason = null
    if (queued) void catchUp(queued)
  }
}

export function installiCloudSync(): () => void {
  if (!hasSyncEngine()) return () => {}
  if (installed) return () => {}
  installed = true

  checkICloudIdentity('launch')
  setSyncClockOffset(
    usePreferences.getState().iCloudClockOffsetMs ?? 0,
    usePreferences.getState().iCloudClockCalibrated
  )
  backfillUpdatedAtIfNeeded()

  const unsubLocalData = subscribeToLocalDataChanges((store) => {
    if (store === 'contacts' && materializingImages) return
    schedulePush()
  })

  const unsubAccountClaim = onOwnAccountClaimChange(() => {
    ownClaimSettled = true
    schedulePush()
  })

  let lastForegroundCatchUpAt = 0
  let launchCatchUpStarted = false
  const catchUpOnReturn = () => {
    launchCatchUpStarted = true

    resetPushBackoff()
    const now = Date.now()
    if (now - lastForegroundCatchUpAt < FOREGROUND_CATCH_UP_MS) {
      perf.count('sync:catchUp-throttled')
      if (usePreferences.getState().iCloudSyncPendingPush && canSync())
        void push('foreground', { ifChanged: true })
      return
    }
    lastForegroundCatchUpAt = now

    void catchUp('foreground')
  }
  const foregroundSub = addForegroundListener(catchUpOnReturn)

  const focusSub = addWindowFocusListener(() => {
    if (AppState.currentState === 'active') catchUpOnReturn()
  })
  const refreshSub = onPullToRefresh(async () => {
    await pullAndMerge('pull-to-refresh')
    await push('pull-to-refresh')
  })

  const unsubPhotoRoom = onPhotoRoom(() => {
    if (usesCloudSync() && canSync()) startImagePush('foreground')
  })
  const backgroundSub = addBackgroundListener(() => {
    cancelReadRetry()
    cancelPushRetry()
    cancelUploadChecks()
  })
  const onAppState = (state: AppStateStatus) => {
    if (state === 'active') {
      if (!launchCatchUpStarted) catchUpIfActive('launch')
      return
    }

    if (pushScheduled) {
      debouncedPush.flush()
    } else if (canSync() && syncTransport().wantsCompaction?.()) {
      void push('compact', { ifChanged: true })
    }
  }
  const appStateSub = AppState.addEventListener('change', onAppState)

  registeredCloudSyncTransport()?.setPushRequester?.(() => {
    if (usesCloudSync() && canSync()) void push('compact', { ifChanged: true })
  })

  const reconnectSub = addReconnectListener(() => {
    resetPushBackoff()
    const prefs = usePreferences.getState()
    if (
      AppState.currentState === 'active' &&
      (prefs.iCloudSyncPendingPush || prefs.iCloudSyncIssue)
    )
      void catchUp('reconnect')
  })

  platformSyncTransport().setShouldPoll?.(
    () =>
      !usesCloudSync() &&
      (usePreferences.getState().iCloudSyncEnabled ||
        !useSupporter.getState().isSupporter)
  )

  setICloudPullWaitGate(
    () =>
      usePreferences.getState().iCloudSyncEnabled &&
      syncEntitled() &&
      syncTransport().isAvailable() &&
      !isKnownOffline()
  )

  let remoteChangeSub: { remove: () => void } | null = null
  let availabilitySub: { remove: () => void } | null = null
  const debouncedRemotePull = debounce(
    () => {
      if (!canSync()) return
      void pullAndMerge('remote-change')
    },
    REMOTE_CHANGE_DEBOUNCE_MS,
    { leading: true, trailing: true }
  )
  remoteChangeSub = addActiveRemoteChangeListener(() => {
    if (!canSync()) return
    debouncedRemotePull()
  })

  const catchUpIfActive = (reason: string) => {
    if (AppState.currentState !== 'active') return
    launchCatchUpStarted = true
    lastForegroundCatchUpAt = Date.now()
    void catchUp(reason)
  }

  const unsubEntitled = usePreferences.subscribe((state, prev) => {
    if (state.cloudSyncEntitled && !prev.cloudSyncEntitled && usesCloudSync())
      catchUpIfActive('entitled')
  })

  const unsubUpdateRequired = useUpdateRequired.subscribe((state, prev) => {
    if (state.required || !prev.required || !usesCloudSync()) return
    resetPushBackoff()
    catchUpIfActive('update-required-lifted')
  })
  availabilitySub = addActiveAvailabilityListener((e) => {
    checkICloudIdentity('availability')
    if (!e.available) {
      logger.warn(`${tag()} iCloud became unavailable`)
      return
    }
    if (availabilityAlreadyCaughtUp()) {
      perf.count('sync:catchUp-covered')
      return
    }
    catchUpIfActive('icloud-available')
  })
  catchUpIfActive('launch')

  return () => {
    unsubLocalData()
    unsubAccountClaim()
    unsubPhotoRoom()
    unsubEntitled()
    unsubUpdateRequired()
    appStateSub.remove()
    foregroundSub.remove()
    focusSub.remove()
    refreshSub.remove()
    backgroundSub.remove()
    reconnectSub.remove()
    platformSyncTransport().setShouldPoll?.(() => true)
    setICloudPullWaitGate(() => true)
    remoteChangeSub?.remove()
    availabilitySub?.remove()
    debouncedRemotePull.cancel()
    cancelReadRetry()
    resetPushBackoff()
    cancelUploadChecks()
    debouncedPush.cancel()
    registeredCloudSyncTransport()?.setPushRequester?.(null)
    pushScheduled = false
    lastCatchUpPass = null
    installed = false
  }
}

export function clearCloudPhotos(): Promise<void> {
  return serializeImages(async () => {
    await syncTransport().deleteAllBinaries()
    setPrefsIfChanged({ iCloudImageSync: {} })
  })
}

export function deleteCloudPhotosNotInUse(
  filenames: Iterable<string>
): Promise<number> {
  const wanted = new Set(filenames)
  return serializeImages(async () => {
    if (!transportHoldsPhotos() || wanted.size === 0) return 0
    const { all } = currentPhotoReferences()
    const deleted: string[] = []
    let freed = 0
    for (const { filename, size } of await withTransportTimeout(
      'photo list',
      syncTransport().listBinaryFiles()
    )) {
      if (!wanted.has(filename) || all.has(filename)) continue
      try {
        await withTransportTimeout(
          'photo delete',
          syncTransport().deleteBinaryFile(filename)
        )
      } catch (e) {
        if (syncTransportErrorCode(e) !== 'not-found') throw e
      }
      deleted.push(filename)
      freed += size ?? 0
    }
    if (deleted.length === 0) return 0
    const next: ImageSyncBookkeeping = {
      ...(usePreferences.getState().iCloudImageSync ?? {}),
    }
    for (const filename of deleted) delete next[filename]
    setPrefsIfChanged({ iCloudImageSync: next })
    logger.log(`${tag()} photo storage cleanup`, { deleted: deleted.length })
    return freed
  })
}

export async function disableImageSync(): Promise<void> {
  setPrefsIfChanged({ iCloudSyncIncludeImages: false })
}

export async function enableImageSync(): Promise<void> {
  setPrefsIfChanged({ iCloudSyncIncludeImages: true })
  if (canSync() && !(await push('images-enabled'))) {
    throw new Error('Could not write photo references to iCloud')
  }

  await imagePushesSettled()
  await pullImagesIfEnabled(!canSync())
}

export async function waitForSyncIdle(): Promise<void> {
  while (pushInFlight || pullInFlight)
    await Promise.allSettled([pushInFlight, pullInFlight])
}

export const iCloudSync = {
  push,
  resetPushBackoff,
  imagePushesSettled,

  imageWorkSettled: async () => {
    while (imagePushJob || imagePullJob) {
      await imagePushesSettled()
      await imagePullsSettled()
    }
    await serializeImages(async () => {})
  },
  photosTravel,
  pullAndMerge,

  catchUp,
  pullBeforeCalendarPublish,
  canSync,
  confirmICloudAccount,
  backfillUpdatedAtIfNeeded,
  hasMeaningfulLocalData,
  replaceLocalWithRemote,
  joinRemoteResetEpoch,
  overwriteRemoteWithLocal,
  peekRemotePayload,
  resolveInitialEnable,
  applySeedEnable,
  applyPullEnable,
  applyMergeEnable,
  flushPendingPush,
  enableImageSync,
  disableImageSync,
  clearCloudPhotos,
  deleteCloudPhotosNotInUse,
  checkUpload,
  removeSyncDevice,
  pushImagesIfEnabled: () => pushImagesIfEnabled('foreground'),
  pullImagesIfEnabled: () => pullImagesIfEnabled(true),
  gcImagesIfEnabled,
  isPushScheduled: () => pushScheduled,
  waitForSyncIdle,
}
