import { sha256 } from '@noble/hashes/sha2.js'
import { encodeRecoveryKey } from '@/lib/accountKey/recoveryKey'
import {
  lockWithAccountKey,
  lockWithPassword,
  type LockedBackupFile,
} from '@/lib/backupFileLock'
import { concatBytes, toB64u, utf8 } from '@/lib/bytes'
import {
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  sealBackup,
} from '@/lib/serverAccount/backupCrypto'
import type { BackupSlot } from '@/lib/serverAccount/backupClient'
import { createMemoryCheckpointStore } from '@/lib/serverAccount/continuity/checkpoint'
import { createBackupContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/backupAdapter'
import { createPhotoContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/photoAdapter'
import { createRecoveryContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/recoveryAdapter'
import {
  createSharedDataContinuityAdapter,
  type BuddiesContinuitySnapshotInput,
  type SharedSpaceSnapshotInput,
} from '@/lib/serverAccount/continuity/adapters/sharedDataAdapter'
import {
  createSyncContinuityAdapter,
  type LocalUnsyncedEditInput,
  type SealedPlatformSnapshotInput,
} from '@/lib/serverAccount/continuity/adapters/syncAdapter'
import { createMemoryProbePort } from '@/lib/serverAccount/continuity/probe'
import {
  createContinuityRunner,
  type ContinuityRunner,
} from '@/lib/serverAccount/continuity/runner'
import {
  CONTINUITY_MIGRATION_VERSION,
  type ContinuityDomain,
  type ContinuityFloorSnapshot,
  type ContinuityProbePort,
  type ContinuityProbeSessionContext,
  type ContinuitySessionKeyLoader,
  type FreshReloadContext,
  type LoadedContinuitySession,
  type SessionKeyProvenance,
} from '@/lib/serverAccount/continuity/types'
import {
  appendKeyHistory,
  keyHistoryEntry,
  openKeyHistory,
  sealKeyHistory,
  type KeyHistory,
} from '@/lib/serverAccount/keyHistory'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import {
  newPasskeyWrapId,
  wrapAccountKey,
  type PasskeyWrap,
} from '@/lib/serverAccount/passkeys'
import { createSoftwarePasskey } from '@/lib/serverAccount/testing/softwarePasskey'
import type { SpaceSyncPage, SpaceWireRecord } from '@/lib/sharedSpaces/client'
import {
  deriveSpaceMember,
  memberCheck,
  memberTag,
  newSpaceId,
  newSpaceKey,
  wrapSpaceKey,
} from '@/lib/sharedSpaces/crypto'
import {
  HEADER_RECORD_ID,
  guestKeysRecordId,
  inScopeRecordId,
  inviteRecordId,
  keysRecordData,
  keysRecordId,
  memberRecordId,
  sealRecord,
  sealRecordWithKey,
  scopedRecordKey,
  streetRecordId,
} from '@/lib/sharedSpaces/records'
import {
  deriveLinkCredentials,
  deriveLinkSecret,
  newLinkId,
  scopeIdForStreet,
} from '@/lib/sharedSpaces/scopes'
import {
  filenameForContact,
  filenameForNoteImage,
  filenameForProfile,
} from '@/lib/syncTransport/imageNames'
import {
  sealKeyId,
  sealPhotoBytes,
  sealPhotoName,
  sealSnapshot,
} from '@/lib/syncTransport/sealed/sealCrypto'
import {
  photoMiddle,
  sealedEnvelopeJson,
  sealedPhotoNameFor,
  sealedSnapshotName,
} from '@/lib/syncTransport/sealed/sealedFiles'
import {
  newChangeId,
  sealChange,
} from '@/lib/syncTransport/server/changeCrypto'
import {
  derivePhotoKeys,
  photoName,
  sealPhoto,
  sealPhotoMeta,
} from '@/lib/syncTransport/server/photoCrypto'
import type {
  SyncChange,
  SyncPhoto,
  SyncSlot,
} from '@/lib/syncTransport/server/syncClient'
import {
  deriveSyncKey,
  sealSyncBlob,
} from '@/lib/syncTransport/server/syncCrypto'

export function createDeterministicRandom(seedLabel: string) {
  let counter = 0
  const seed = utf8(seedLabel)
  return (length: number): Uint8Array => {
    const out = new Uint8Array(length)
    let offset = 0
    while (offset < length) {
      counter += 1
      const block = sha256(concatBytes(seed, utf8(`:${counter}`)))
      const take = Math.min(block.length, length - offset)
      out.set(block.subarray(0, take), offset)
      offset += take
    }
    return out
  }
}

export function validAttemptId(tag: string): string {
  const clean = tag.replace(/[^A-Za-z0-9_-]/g, '_')
  return `attempt_${clean}_0123456789`.slice(0, 48)
}

export function validChallenge(tag: string): string {
  const clean = tag.replace(/[^A-Za-z0-9_-]/g, '_')
  return `challenge_${clean}_0123456789abcdef`.slice(0, 64)
}

export function validProbeObjectToken(tag: string): string {
  const clean = tag.replace(/[^A-Za-z0-9_-]/g, '_')
  return `probe_${clean}_0123456789abcdef`.slice(0, 64)
}

export type SyntheticBackupEntry = {
  slot: BackupSlot
  blob: Uint8Array
  etag: string
}

export type SyntheticSyncSlotEntry = {
  slot: SyncSlot
  blob: Uint8Array
}

export type SyntheticPhotoEntry = {
  meta: SyncPhoto
  blob: Uint8Array
}

export type SyntheticContinuityWorld = {
  accountId: string
  keys: {
    epoch0: Uint8Array
    epoch1: Uint8Array
    epoch2: Uint8Array
  }
  currentKey: Uint8Array
  keyEpoch: number
  keyGeneration: number
  sealedKeyHistory: string
  keyHistory: KeyHistory
  recoveryKeyText: string
  retiredRecoveryKeyText: string
  passkey: {
    credentialId: string
    prfOutput: Uint8Array
    wraps: PasskeyWrap[]
  }
  floor: ContinuityFloorSnapshot
  sessionState: {
    accountIdOverride: string | null
    sessionProtocolVersion: number
    sessionAccepted: boolean
    keyProvenance: SessionKeyProvenance
    usedCachedKey: boolean
  }
  backupPassword: string
  backupSlots: Map<string, SyntheticBackupEntry>
  preExistingCorruptSlotId: string | null
  localBackupFiles: {
    fileId: string
    revision: string
    updatedAt: number
    raw: LockedBackupFile
    password?: string
    scope?: 'remote' | 'local_unsynced'
  }[]
  syncSlots: Map<string, SyntheticSyncSlotEntry>
  syncChanges: SyncChange[]
  sealedSnapshots: SealedPlatformSnapshotInput[]
  localUnsyncedEdits: LocalUnsyncedEditInput[]
  photos: Map<string, SyntheticPhotoEntry>
  sealedPhotos: {
    sealedName: string
    revision: string
    modifiedAt: number
    blob: Uint8Array
  }[]
  localUnsyncedPhotos: {
    filename: string
    revision: string
    updatedAt: number
    bytes: Uint8Array
  }[]
  expectedAttachments: string[]
  spaces: SharedSpaceSnapshotInput[]
  spaceIds: {
    carSpaceId: string
    territorySpaceId: string
  }
  memberIds: {
    selfCarMemberId: string
    coMemberId: string
    removedMemberId: string
    pendingInviteId: string
  }
  buddies: BuddiesContinuitySnapshotInput
  secretsForLeakCheck: string[]
  userStringsForLeakCheck: string[]
  randomBytes: (length: number) => Uint8Array
  now: () => number
  advanceClock: (ms: number) => void
  checkpointStore: ReturnType<typeof createMemoryCheckpointStore>
  probePort: ReturnType<typeof createMemoryProbePort>
  reloadLog: FreshReloadContext[]
  adapterCallLog: { phase: 'before' | 'after'; domain: ContinuityDomain }[]
  probeCallLog: {
    op: 'put' | 'get' | 'delete'
    handle: string
    sessionId?: string
  }[]
  commitProtocolV2: (overrides?: {
    keyProvenance?: SessionKeyProvenance
    usedCachedKey?: boolean
  }) => void
  loaderFlags: {
    freshSessionReload: boolean
    freshKeyReload: boolean
    plaintextCacheBypassed: boolean
  }
  createRunner: (overrides?: {
    pageSize?: number
    maxPagesPerDomain?: number
    maxChangePages?: number
    observerSlotId?: string
    failOn?: {
      phase?: 'before' | 'after'
      domain?: 'backup' | 'sync' | 'photos' | 'shared' | 'recovery'
      once?: boolean
    }
    includeRecoveryCredentials?: {
      recoveryKey?: boolean
      passkey?: boolean
      deviceApproval?: boolean | null
      keyHistory?: boolean
    }
    truncateSyncChanges?: boolean
    truncateSharedSpace?: boolean
    loader?: ContinuitySessionKeyLoader
    onLoadSession?: (
      context: FreshReloadContext,
      base: LoadedContinuitySession
    ) => LoadedContinuitySession
    probePort?: ContinuityProbePort
  }) => ContinuityRunner
}

export async function buildSyntheticLegacyFixture(
  seedLabel = 'ww-pq-continuity-fixture-v1',
  options: {
    includePreExistingUnreadable?: boolean
    unrotatedEpochZero?: boolean
  } = {}
): Promise<SyntheticContinuityWorld> {
  const randomBytes = createDeterministicRandom(seedLabel)
  let clock = 1_760_000_000_000
  const now = () => clock
  const advanceClock = (ms: number) => {
    clock += ms
  }

  const accountId = toB64u(randomBytes(16))
  const unrotated = options.unrotatedEpochZero === true
  const epoch0 = randomBytes(32)
  const epoch1 = unrotated ? new Uint8Array(epoch0) : randomBytes(32)
  const epoch2 = unrotated ? new Uint8Array(epoch0) : randomBytes(32)
  const keyEpoch = unrotated ? 0 : 2
  const keyGeneration = unrotated ? 1 : 2

  const keyHistory: KeyHistory = unrotated
    ? { v: 1, entries: [] }
    : appendKeyHistory(
        appendKeyHistory(
          null,
          keyHistoryEntry(epoch0, 0, clock - 86_400_000 * 60)
        ),
        keyHistoryEntry(epoch1, 1, clock - 86_400_000 * 14)
      )
  const sealedKeyHistory = sealKeyHistory(
    epoch2,
    accountId,
    keyEpoch,
    keyHistory,
    randomBytes(24)
  )
  const verifiedHistory = openKeyHistory(
    epoch2,
    accountId,
    keyEpoch,
    sealedKeyHistory
  )

  const recoveryKeyText = encodeRecoveryKey(epoch2)
  const retiredRecoveryKeyText = encodeRecoveryKey(epoch1)

  const softwarePasskey = createSoftwarePasskey(randomBytes, {
    rpId: 'app.witnesswork.app',
    origin: 'https://app.witnesswork.app',
  })
  const prfOutput = softwarePasskey.prfOutput()
  const staleWrap: PasskeyWrap = {
    wrapId: newPasskeyWrapId(randomBytes),
    keyEpoch: unrotated ? 0 : 1,
    wrap: wrapAccountKey(
      {
        accountId,
        credentialId: softwarePasskey.credentialId,
        keyEpoch: unrotated ? 0 : 1,
        prfOutput,
        accountKey: epoch1,
      },
      randomBytes(24)
    ),
  }
  const currentWrap: PasskeyWrap = {
    wrapId: newPasskeyWrapId(randomBytes),
    keyEpoch,
    wrap: wrapAccountKey(
      {
        accountId,
        credentialId: softwarePasskey.credentialId,
        keyEpoch,
        prfOutput,
        accountKey: epoch2,
      },
      randomBytes(24)
    ),
  }

  const userSecretContactName = 'Synthetic Ada Reyes Private'
  const userSecretNote = 'Synthetic private study note alpha-7'
  const userSecretAddress = '742 Synthetic Maple Lane'
  const backupPassword = 'synthetic-backup-passphrase-2026'

  const basePayload = {
    version: 1,
    writtenAt: clock - 10_000,
    deviceId: 'synthetic-device-ios-1',
    deviceName: 'Synthetic iPhone',
    contactStore: {
      contacts: [
        {
          id: 'syn-contact-1',
          name: userSecretContactName,
          address: userSecretAddress,
          notes: userSecretNote,
          avatar: { type: 'image', revision: 'revA1' },
        },
      ],
      deletedContacts: [],
    },
    conversationStore: {
      conversations: [
        {
          id: 'syn-visit-1',
          contactId: 'syn-contact-1',
          notes: userSecretNote,
          date: '2026-10-01',
        },
      ],
      deletedConversations: [],
    },
    serviceReportStore: {
      serviceReports: {
        '2026': {
          '9': [{ id: 'syn-report-1', date: '2026-10-01', minutes: 90 }],
        },
      },
      dayPlans: [],
      recurringPlans: [],
    },
    profileStore: {
      name: 'Synthetic Publisher',
      avatar: { type: 'image', revision: 'profR1' },
    },
  }

  const backupSlots = new Map<string, SyntheticBackupEntry>()
  const histSlotId0 = toB64u(randomBytes(16))
  const histBackupBlob0 = sealBackup(
    deriveBackupKey(epoch0),
    {
      v: BACKUP_PLAINTEXT_VERSION,
      deviceName: 'Old iPhone Epoch 0',
      platform: 'ios',
      createdAt: clock - 86_400_000 * 70,
      payload: { ...basePayload, writtenAt: clock - 86_400_000 * 70 },
    },
    { accountId, slotId: histSlotId0 },
    randomBytes(24)
  )
  backupSlots.set(histSlotId0, {
    slot: {
      slotId: histSlotId0,
      size: histBackupBlob0.length,
      uploadedAt: clock - 86_400_000 * 70,
    },
    blob: histBackupBlob0,
    etag: toB64u(sha256(histBackupBlob0)),
  })

  const currentBackupSlotId = toB64u(randomBytes(16))
  const currentBackupBlob = sealBackup(
    deriveBackupKey(epoch2),
    {
      v: BACKUP_PLAINTEXT_VERSION,
      deviceName: 'Synthetic iPhone',
      platform: 'ios',
      createdAt: clock - 5_000,
      payload: basePayload,
    },
    { accountId, slotId: currentBackupSlotId },
    randomBytes(24)
  )
  backupSlots.set(currentBackupSlotId, {
    slot: {
      slotId: currentBackupSlotId,
      size: currentBackupBlob.length,
      uploadedAt: clock - 5_000,
    },
    blob: currentBackupBlob,
    etag: toB64u(sha256(currentBackupBlob)),
  })

  let preExistingCorruptSlotId: string | null = null
  if (options.includePreExistingUnreadable === true) {
    preExistingCorruptSlotId = toB64u(randomBytes(16))
    const preExistingCorruptBlob = concatBytes(
      new Uint8Array([1]),
      randomBytes(24 + 48)
    )
    backupSlots.set(preExistingCorruptSlotId, {
      slot: {
        slotId: preExistingCorruptSlotId,
        size: preExistingCorruptBlob.length,
        uploadedAt: clock - 86_400_000 * 90,
      },
      blob: preExistingCorruptBlob,
      etag: toB64u(sha256(preExistingCorruptBlob)),
    })
  }

  const lockedHistoricalFile = lockWithAccountKey(basePayload, epoch1, {
    origin: {
      deviceName: 'Old iPad Epoch 1',
      platform: 'ios',
      createdAt: clock - 86_400_000 * 20,
    },
    randomBytes,
  })
  const lockedPasswordFile = await lockWithPassword(
    basePayload,
    backupPassword,
    {
      origin: {
        deviceName: 'Synthetic Web Export',
        platform: 'web',
        createdAt: clock - 86_400_000 * 5,
      },
      randomBytes,
      kdf: { m: 128, t: 1, p: 1 },
    }
  )

  const localBackupFiles: SyntheticContinuityWorld['localBackupFiles'] = [
    {
      fileId: 'historical-account-locked-e1',
      revision: 'rev-e1-1',
      updatedAt: clock - 86_400_000 * 20,
      raw: lockedHistoricalFile,
      scope: 'remote',
    },
    {
      fileId: 'password-locked-archive',
      revision: 'rev-pw-1',
      updatedAt: clock - 86_400_000 * 5,
      raw: lockedPasswordFile,
      password: backupPassword,
      scope: 'remote',
    },
  ]

  const syncSlots = new Map<string, SyntheticSyncSlotEntry>()
  const ownSyncSlotId = 'synDevicePrimary1'
  const peerSyncSlotId = 'synDeviceLegacy01'

  const ownSyncBlob = sealSyncBlob(
    deriveSyncKey(epoch2),
    {
      v: BACKUP_PLAINTEXT_VERSION,
      deviceName: 'Synthetic iPhone',
      platform: 'ios',
      createdAt: clock - 2_000,
      payload: basePayload,
    },
    { accountId, slotId: ownSyncSlotId },
    randomBytes(24)
  )
  syncSlots.set(ownSyncSlotId, {
    slot: {
      slotId: ownSyncSlotId,
      etag: toB64u(sha256(ownSyncBlob)),
      size: ownSyncBlob.length,
      updatedAt: clock - 2_000,
      platform: 'ios',
      live: true,
      ended: false,
    },
    blob: ownSyncBlob,
  })

  const peerSyncBlob = sealSyncBlob(
    deriveSyncKey(epoch1),
    {
      v: BACKUP_PLAINTEXT_VERSION,
      deviceName: 'Synthetic Android Peer',
      platform: 'android',
      createdAt: clock - 86_400_000 * 16,
      payload: { ...basePayload, deviceId: 'synthetic-device-android-2' },
    },
    { accountId, slotId: peerSyncSlotId },
    randomBytes(24)
  )
  syncSlots.set(peerSyncSlotId, {
    slot: {
      slotId: peerSyncSlotId,
      etag: toB64u(sha256(peerSyncBlob)),
      size: peerSyncBlob.length,
      updatedAt: clock - 86_400_000 * 16,
      platform: 'android',
      live: true,
      ended: false,
    },
    blob: peerSyncBlob,
  })

  const changeId1 = newChangeId(randomBytes)
  const changeBlob1 = sealChange(
    deriveSyncKey(epoch1),
    { op: 'upsert', recordId: 'syn-contact-1', note: userSecretNote },
    { accountId, slotId: peerSyncSlotId, changeId: changeId1 },
    randomBytes(24)
  )
  const changeId2 = newChangeId(randomBytes)
  const changeBlob2 = sealChange(
    deriveSyncKey(epoch2),
    { op: 'upsert', recordId: 'syn-visit-1', minutes: 90 },
    { accountId, slotId: ownSyncSlotId, changeId: changeId2 },
    randomBytes(24)
  )
  const syncChanges: SyncChange[] = [
    {
      sequence: 1,
      slotId: peerSyncSlotId,
      changeId: changeId1,
      createdAt: clock - 86_400_000 * 15,
      blob: toB64u(changeBlob1),
    },
    {
      sequence: 2,
      slotId: ownSyncSlotId,
      changeId: changeId2,
      createdAt: clock - 1_500,
      blob: toB64u(changeBlob2),
    },
  ]

  const sealedSnapshotLogical = 'witness-work-platform-slot-1.json'
  const sealedSnapshotBlob = sealSnapshot(
    deriveSyncKey(epoch2),
    sealedSnapshotLogical,
    basePayload,
    {
      deviceName: 'Synthetic iCloud Mirror',
      platform: 'ios',
      createdAt: clock - 4_000,
    },
    randomBytes(24)
  )
  const sealedSnapshots: SealedPlatformSnapshotInput[] = [
    {
      filename: sealedSnapshotName(sealedSnapshotLogical),
      revision: 'icloud-rev-1',
      modifiedAt: clock - 4_000,
      envelopeJson: sealedEnvelopeJson(
        sealKeyId(deriveSyncKey(epoch2)),
        sealedSnapshotBlob
      ),
    },
  ]

  const localUnsyncedEdits: LocalUnsyncedEditInput[] = [
    {
      editId: 'unsynced-visit-draft-1',
      revision: 'local-rev-1',
      updatedAt: clock - 500,
      value: {
        kind: 'visit_draft',
        contactId: 'syn-contact-1',
        draftNote: 'Synthetic unsynced draft note before push',
      },
    },
  ]

  const photos = new Map<string, SyntheticPhotoEntry>()
  const contactAvatarFile = filenameForContact('syn-contact-1', 'revA1')
  const profilePhotoFile = filenameForProfile('profR1')
  const notePhotoFile = filenameForNoteImage('noteimg-12345678')

  const e0PhotoKeys = derivePhotoKeys(epoch0)
  const e2PhotoKeys = derivePhotoKeys(epoch2)

  const contactPhotoBytes = utf8('synthetic-jpeg-contact-avatar-epoch0-bytes')
  const contactPhotoName = photoName(e0PhotoKeys.nameKey, contactAvatarFile)
  const contactPhotoBlob = await sealPhoto(
    e0PhotoKeys.photoKey,
    contactPhotoBytes,
    { accountId, name: contactPhotoName },
    randomBytes(24)
  )
  const contactPhotoMeta = sealPhotoMeta(
    e0PhotoKeys.photoKey,
    contactAvatarFile,
    { accountId, name: contactPhotoName },
    randomBytes(24)
  )
  photos.set(contactPhotoName, {
    meta: {
      name: contactPhotoName,
      size: contactPhotoBlob.length,
      sha256: toB64u(sha256(contactPhotoBlob)),
      createdAt: clock - 86_400_000 * 65,
      meta: contactPhotoMeta,
    },
    blob: contactPhotoBlob,
  })

  const profilePhotoBytes = utf8('synthetic-jpeg-profile-epoch2-bytes')
  const profilePhotoName = photoName(e2PhotoKeys.nameKey, profilePhotoFile)
  const profilePhotoBlob = await sealPhoto(
    e2PhotoKeys.photoKey,
    profilePhotoBytes,
    { accountId, name: profilePhotoName },
    randomBytes(24)
  )
  const profilePhotoMeta = sealPhotoMeta(
    e2PhotoKeys.photoKey,
    profilePhotoFile,
    { accountId, name: profilePhotoName },
    randomBytes(24)
  )
  photos.set(profilePhotoName, {
    meta: {
      name: profilePhotoName,
      size: profilePhotoBlob.length,
      sha256: toB64u(sha256(profilePhotoBlob)),
      createdAt: clock - 3_000,
      meta: profilePhotoMeta,
    },
    blob: profilePhotoBlob,
  })

  const notePhotoBytes = utf8('synthetic-jpeg-note-image-epoch2-bytes')
  const notePhotoName = photoName(e2PhotoKeys.nameKey, notePhotoFile)
  const notePhotoBlob = await sealPhoto(
    e2PhotoKeys.photoKey,
    notePhotoBytes,
    { accountId, name: notePhotoName },
    randomBytes(24)
  )
  const notePhotoMeta = sealPhotoMeta(
    e2PhotoKeys.photoKey,
    notePhotoFile,
    { accountId, name: notePhotoName },
    randomBytes(24)
  )
  photos.set(notePhotoName, {
    meta: {
      name: notePhotoName,
      size: notePhotoBlob.length,
      sha256: toB64u(sha256(notePhotoBlob)),
      createdAt: clock - 2_500,
      meta: notePhotoMeta,
    },
    blob: notePhotoBlob,
  })

  const sealedAvatarLogical = filenameForContact('sealed-1', 'revS1')
  const sealedAvatarStoredName = sealedPhotoNameFor(
    sealPhotoName(e2PhotoKeys, photoMiddle(sealedAvatarLogical)!)!
  )
  const sealedAvatarCipher = await sealPhotoBytes(
    e2PhotoKeys,
    sealedAvatarLogical,
    utf8('synthetic-platform-sealed-avatar-bytes'),
    randomBytes(24)
  )
  const sealedNoteLogical = filenameForNoteImage('sealednote123456')
  const sealedNoteStoredName = sealedPhotoNameFor(
    sealPhotoName(e2PhotoKeys, photoMiddle(sealedNoteLogical)!)!
  )
  const sealedNoteCipher = await sealPhotoBytes(
    e2PhotoKeys,
    sealedNoteLogical,
    utf8('synthetic-platform-sealed-note-bytes'),
    randomBytes(24)
  )
  const sealedPhotos = [
    {
      sealedName: sealedAvatarStoredName,
      revision: 'sealed-photo-rev-1',
      modifiedAt: clock - 2_000,
      blob: sealedAvatarCipher,
    },
    {
      sealedName: sealedNoteStoredName,
      revision: 'sealed-note-rev-1',
      modifiedAt: clock - 1_900,
      blob: sealedNoteCipher,
    },
  ]

  const localUnsyncedPhotos = [
    {
      filename: filenameForNoteImage('localunsynced123'),
      revision: 'local-photo-rev-1',
      updatedAt: clock - 400,
      bytes: utf8('synthetic-unsynced-local-photo-bytes'),
    },
  ]

  const expectedAttachments = [
    contactAvatarFile,
    profilePhotoFile,
    notePhotoFile,
    sealedAvatarLogical,
    sealedNoteLogical,
  ]

  const carSpaceId = newSpaceId(randomBytes)
  const selfCarMember = deriveSpaceMember(epoch2, carSpaceId)
  const coMemberRoot = randomBytes(32)
  const coCarMember = deriveSpaceMember(coMemberRoot, carSpaceId)
  const removedMemberRoot = randomBytes(32)
  const removedCarMember = deriveSpaceMember(removedMemberRoot, carSpaceId)

  const carKeyE1 = newSpaceKey(randomBytes)
  const carKeyE2 = newSpaceKey(randomBytes)

  const selfCarJoinedAt = clock - 86_400_000 * 30
  const selfCarTag = memberTag(carSpaceId, 'inbox-self-1')
  const selfMemberRecordE1: SpaceWireRecord = {
    recordId: memberRecordId(selfCarMember.memberId),
    epoch: 1,
    stamp: selfCarJoinedAt,
    deleted: false,
    seq: 1,
    blob: sealRecord(
      carKeyE1,
      {
        spaceId: carSpaceId,
        epoch: 1,
        recordId: memberRecordId(selfCarMember.memberId),
        deleted: false,
        stamp: selfCarJoinedAt,
      },
      {
        kind: 'member',
        data: {
          name: 'Synthetic Driver',
          tag: selfCarTag,
          joinedAt: selfCarJoinedAt,
          check: memberCheck(selfCarMember.checkKey, {
            spaceId: carSpaceId,
            epoch: 1,
            spaceKey: carKeyE1,
            name: 'Synthetic Driver',
            tag: selfCarTag,
            joinedAt: selfCarJoinedAt,
          }),
        },
      },
      randomBytes(24)
    ),
  }

  const tripRecordE1: SpaceWireRecord = {
    recordId: 'trip-e1-001',
    epoch: 1,
    stamp: clock - 86_400_000 * 25,
    deleted: false,
    seq: 2,
    blob: sealRecord(
      carKeyE1,
      {
        spaceId: carSpaceId,
        epoch: 1,
        recordId: 'trip-e1-001',
        deleted: false,
        stamp: clock - 86_400_000 * 25,
      },
      {
        kind: 'trip',
        data: {
          miles: 24.5,
          note: 'Historical shared car trip before removal',
        },
      },
      randomBytes(24)
    ),
  }

  const keysLinkE2: SpaceWireRecord = {
    recordId: keysRecordId(2),
    epoch: 2,
    stamp: clock - 86_400_000 * 10,
    deleted: false,
    seq: 3,
    blob: sealRecord(
      carKeyE2,
      {
        spaceId: carSpaceId,
        epoch: 2,
        recordId: keysRecordId(2),
        deleted: false,
        stamp: clock - 86_400_000 * 10,
      },
      { kind: 'keys', data: keysRecordData(carKeyE1) },
      randomBytes(24)
    ),
  }

  const tripRecordE2: SpaceWireRecord = {
    recordId: 'trip-e2-002',
    epoch: 2,
    stamp: clock - 3_600_000,
    deleted: false,
    seq: 4,
    blob: sealRecord(
      carKeyE2,
      {
        spaceId: carSpaceId,
        epoch: 2,
        recordId: 'trip-e2-002',
        deleted: false,
        stamp: clock - 3_600_000,
      },
      {
        kind: 'trip',
        data: { miles: 12.2, note: 'Post-removal shared car trip' },
      },
      randomBytes(24)
    ),
  }

  const pendingInviteId = toB64u(randomBytes(16))
  const pendingInviteRecord: SpaceWireRecord = {
    recordId: inviteRecordId(pendingInviteId),
    epoch: 2,
    stamp: clock - 1_800_000,
    deleted: false,
    seq: 5,
    blob: sealRecord(
      carKeyE2,
      {
        spaceId: carSpaceId,
        epoch: 2,
        recordId: inviteRecordId(pendingInviteId),
        deleted: false,
        stamp: clock - 1_800_000,
      },
      {
        kind: 'invite',
        data: {
          invitedBy: selfCarMember.memberId,
          name: 'Synthetic Invited Buddy',
          tag: memberTag(carSpaceId, 'inbox-invited-1'),
          expiresAt: clock + 86_400_000 * 5,
        },
      },
      randomBytes(24)
    ),
  }

  const carWrapForSelf = wrapSpaceKey(
    carKeyE2,
    selfCarMember.dhPub,
    { spaceId: carSpaceId, epoch: 2, memberId: selfCarMember.memberId },
    { ephemeral: randomBytes(32), nonce: randomBytes(24) }
  )

  const carSyncPage: SpaceSyncPage = {
    mode: null,
    scoped: null,
    seq: 5,
    epoch: 2,
    wrap: carWrapForSelf,
    ownerId: selfCarMember.memberId,
    members: [
      {
        memberId: selfCarMember.memberId,
        dhPub: selfCarMember.dhPub,
        joinedAt: selfCarJoinedAt,
      },
      {
        memberId: coCarMember.memberId,
        dhPub: coCarMember.dhPub,
        joinedAt: selfCarJoinedAt + 1000,
      },
    ],
    invites: [
      {
        inviteId: pendingInviteId,
        invitedBy: selfCarMember.memberId,
        expiresAt: clock + 86_400_000 * 5,
      },
    ],
    rekeyNeeded: false,
    records: [
      selfMemberRecordE1,
      tripRecordE1,
      keysLinkE2,
      tripRecordE2,
      pendingInviteRecord,
    ],
    more: false,
    cursor: 5,
  }

  const territorySpaceId = newSpaceId(randomBytes)
  const selfTerrMember = deriveSpaceMember(epoch2, territorySpaceId)
  const terrKeyE1 = newSpaceKey(randomBytes)
  const streetUuid = '11111111-2222-4333-8444-555555555555'
  const doorUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  const streetScopeId = scopeIdForStreet(streetUuid)
  const terrWrap = wrapSpaceKey(
    terrKeyE1,
    selfTerrMember.dhPub,
    { spaceId: territorySpaceId, epoch: 1, memberId: selfTerrMember.memberId },
    { ephemeral: randomBytes(32), nonce: randomBytes(24) }
  )

  const terrHeaderRecord: SpaceWireRecord = {
    recordId: HEADER_RECORD_ID,
    epoch: 1,
    stamp: clock - 10_000,
    deleted: false,
    seq: 1,
    blob: sealRecordWithKey(
      scopedRecordKey(terrKeyE1, HEADER_RECORD_ID),
      {
        spaceId: territorySpaceId,
        epoch: 1,
        recordId: HEADER_RECORD_ID,
        deleted: false,
        stamp: clock - 10_000,
      },
      { kind: 'header', data: { name: 'Synthetic Territory 42' } },
      randomBytes(24)
    ),
  }
  const terrStreetRecordId = streetRecordId(streetScopeId)
  const terrStreetRecord: SpaceWireRecord = {
    recordId: terrStreetRecordId,
    epoch: 1,
    stamp: clock - 9_000,
    deleted: false,
    seq: 2,
    blob: sealRecordWithKey(
      scopedRecordKey(terrKeyE1, terrStreetRecordId),
      {
        spaceId: territorySpaceId,
        epoch: 1,
        recordId: terrStreetRecordId,
        deleted: false,
        stamp: clock - 9_000,
      },
      { kind: 'street', data: { name: 'Synthetic Cedar Ave' } },
      randomBytes(24)
    ),
  }
  const terrDoorRecordId = inScopeRecordId(streetScopeId, doorUuid)
  const terrDoorRecord: SpaceWireRecord = {
    recordId: terrDoorRecordId,
    epoch: 1,
    stamp: clock - 8_000,
    deleted: false,
    seq: 3,
    blob: sealRecordWithKey(
      scopedRecordKey(terrKeyE1, terrDoorRecordId),
      {
        spaceId: territorySpaceId,
        epoch: 1,
        recordId: terrDoorRecordId,
        deleted: false,
        stamp: clock - 8_000,
      },
      { kind: 'door', data: { houseNumber: '104', status: 'not_home' } },
      randomBytes(24)
    ),
  }

  const peerTerrRoot = randomBytes(32)
  const peerTerrMember = deriveSpaceMember(peerTerrRoot, territorySpaceId)
  const ownLinkId = newLinkId(randomBytes)
  const ownLinkCreds = deriveLinkCredentials(
    deriveLinkSecret(epoch2, territorySpaceId, ownLinkId)
  )
  const ownLinkRecordId = guestKeysRecordId(ownLinkId)
  const ownLinkRecord: SpaceWireRecord = {
    recordId: ownLinkRecordId,
    epoch: 1,
    stamp: clock - 7_000,
    deleted: false,
    seq: 4,
    blob: sealRecordWithKey(
      ownLinkCreds.linkKey,
      {
        spaceId: territorySpaceId,
        epoch: 1,
        recordId: ownLinkRecordId,
        deleted: false,
        stamp: clock - 7_000,
      },
      { kind: 'linkKeys', data: { scopes: { [streetScopeId]: 'key-ref' } } },
      randomBytes(24)
    ),
  }

  const peerLinkId = newLinkId(randomBytes)
  const peerLinkCreds = deriveLinkCredentials(
    deriveLinkSecret(peerTerrRoot, territorySpaceId, peerLinkId)
  )
  const peerLinkRecordId = guestKeysRecordId(peerLinkId)
  const peerLinkRecord: SpaceWireRecord = {
    recordId: peerLinkRecordId,
    epoch: 1,
    stamp: clock - 6_500,
    deleted: false,
    seq: 5,
    blob: sealRecordWithKey(
      peerLinkCreds.linkKey,
      {
        spaceId: territorySpaceId,
        epoch: 1,
        recordId: peerLinkRecordId,
        deleted: false,
        stamp: clock - 6_500,
      },
      { kind: 'linkKeys', data: { scopes: { [streetScopeId]: 'peer-ref' } } },
      randomBytes(24)
    ),
  }

  const territorySyncPage: SpaceSyncPage = {
    mode: 'scoped',
    scoped: {
      members: [
        {
          memberId: selfTerrMember.memberId,
          dhPub: selfTerrMember.dhPub,
          joinedAt: clock - 10_000,
          scopes: null,
          invitedBy: null,
        },
        {
          memberId: peerTerrMember.memberId,
          dhPub: peerTerrMember.dhPub,
          joinedAt: clock - 9_500,
          scopes: [streetScopeId],
          invitedBy: selfTerrMember.memberId,
        },
      ],
      invites: [],
      holders: [
        {
          scopeId: streetScopeId,
          memberId: peerTerrMember.memberId,
          inviteId: null,
          since: clock - 9_000,
        },
      ],
      links: [
        {
          linkId: ownLinkId,
          createdBy: selfTerrMember.memberId,
          scopes: [streetScopeId],
          createdAt: clock - 7_000,
          expiresAt: clock + 86_400_000,
          endedAt: null,
        },
        {
          linkId: peerLinkId,
          createdBy: peerTerrMember.memberId,
          scopes: [streetScopeId],
          createdAt: clock - 6_500,
          expiresAt: clock + 86_400_000,
          endedAt: null,
        },
      ],
    },
    seq: 5,
    epoch: 1,
    wrap: terrWrap,
    ownerId: selfTerrMember.memberId,
    members: [
      {
        memberId: selfTerrMember.memberId,
        dhPub: selfTerrMember.dhPub,
        joinedAt: clock - 10_000,
      },
      {
        memberId: peerTerrMember.memberId,
        dhPub: peerTerrMember.dhPub,
        joinedAt: clock - 9_500,
      },
    ],
    invites: [],
    rekeyNeeded: false,
    records: [
      terrHeaderRecord,
      terrStreetRecord,
      terrDoorRecord,
      ownLinkRecord,
      peerLinkRecord,
    ],
    more: false,
    cursor: 5,
  }

  const spaces: SharedSpaceSnapshotInput[] = [
    {
      spaceId: carSpaceId,
      pages: [carSyncPage],
      trustedEpochKeys: { 1: new Uint8Array(carKeyE1) },
      knownRemovedMemberIds: [removedCarMember.memberId],
      localPendingEdits: [
        {
          recordId: 'trip-local-pending-3',
          revision: 'local-car-rev-1',
          updatedAt: clock - 300,
          value: { miles: 7.4, note: 'Unsynced shared car trip' },
        },
      ],
      localPendingInvites: [
        {
          inviteId: 'local-pending-invite-1',
          revision: 'local-inv-1',
          updatedAt: clock - 200,
          summary: { status: 'queued' },
        },
      ],
    },
    {
      spaceId: territorySpaceId,
      pages: [territorySyncPage],
      trustedEpochKeys: { 1: new Uint8Array(terrKeyE1) },
      knownRemovedMemberIds: [],
    },
  ]

  const buddies: BuddiesContinuitySnapshotInput = {
    inboxId: toB64u(randomBytes(16)),
    revision: 'buddies-rev-1',
    updatedAt: clock - 1_000,
    activeBuddyIds: ['buddy-active-1'],
    pendingInviteIds: ['buddy-pending-invite-1'],
    removedBuddyIds: ['buddy-removed-1'],
    localUnsyncedEdits: [
      {
        editId: 'buddy-draft-share-1',
        revision: 'buddy-local-1',
        updatedAt: clock - 250,
        value: { status: 'queued_share' },
      },
    ],
  }

  const checkpointStore = createMemoryCheckpointStore()
  const rawProbePort = createMemoryProbePort()
  const reloadLog: FreshReloadContext[] = []
  const adapterCallLog: {
    phase: 'before' | 'after'
    domain: ContinuityDomain
  }[] = []
  const probeCallLog: {
    op: 'put' | 'get' | 'delete'
    handle: string
    sessionId?: string
  }[] = []
  const probePort: ReturnType<typeof createMemoryProbePort> = {
    put: async (handle, blob, metadata) => {
      probeCallLog.push({
        op: 'put',
        handle,
        sessionId: metadata.sessionId,
      })
      return rawProbePort.put(handle, blob, metadata)
    },
    get: async (handle, context?: ContinuityProbeSessionContext) => {
      probeCallLog.push({
        op: 'get',
        handle,
        sessionId: context?.sessionId,
      })
      return rawProbePort.get(handle, context)
    },
    delete: async (handle, context?: ContinuityProbeSessionContext) => {
      probeCallLog.push({
        op: 'delete',
        handle,
        sessionId: context?.sessionId,
      })
      return rawProbePort.delete(handle, context)
    },
    handles: () => rawProbePort.handles(),
  }
  let sessionCounter = 0
  const loaderFlags = {
    freshSessionReload: true,
    freshKeyReload: true,
    plaintextCacheBypassed: true,
  }

  const world: SyntheticContinuityWorld = {
    accountId,
    keys: { epoch0, epoch1, epoch2 },
    currentKey: epoch2,
    keyEpoch,
    keyGeneration,
    sealedKeyHistory,
    keyHistory: verifiedHistory,
    recoveryKeyText,
    retiredRecoveryKeyText,
    passkey: {
      credentialId: softwarePasskey.credentialId,
      prfOutput,
      wraps: [staleWrap, currentWrap],
    },
    floor: {
      keyEpoch,
      keyGeneration,
      protocolFloor: 1,
      committedProtocolFloor: 1,
      serverMode: 'dual_or_current',
    },
    sessionState: {
      accountIdOverride: null,
      sessionProtocolVersion: 1,
      sessionAccepted: true,
      keyProvenance: 'device_keystore',
      usedCachedKey: false,
    },
    backupPassword,
    backupSlots,
    preExistingCorruptSlotId,
    localBackupFiles,
    syncSlots,
    syncChanges,
    sealedSnapshots,
    localUnsyncedEdits,
    photos,
    sealedPhotos,
    localUnsyncedPhotos,
    expectedAttachments,
    spaces,
    spaceIds: {
      carSpaceId,
      territorySpaceId,
    },
    memberIds: {
      selfCarMemberId: selfCarMember.memberId,
      coMemberId: coCarMember.memberId,
      removedMemberId: removedCarMember.memberId,
      pendingInviteId,
    },
    buddies,
    secretsForLeakCheck: [
      toB64u(epoch0),
      toB64u(epoch1),
      toB64u(epoch2),
      deriveAccountSigningKey(epoch2).publicKey,
      recoveryKeyText,
      retiredRecoveryKeyText,
      toB64u(prfOutput),
      softwarePasskey.credentialId,
      currentWrap.wrap,
      sealedKeyHistory,
      backupPassword,
      toB64u(carKeyE1),
      toB64u(carKeyE2),
    ],
    userStringsForLeakCheck: [
      accountId,
      userSecretContactName,
      userSecretNote,
      userSecretAddress,
      contactAvatarFile,
      profilePhotoFile,
      notePhotoFile,
      carSpaceId,
      territorySpaceId,
      histSlotId0,
      currentBackupSlotId,
      ownSyncSlotId,
      peerSyncSlotId,
    ],
    randomBytes,
    now,
    advanceClock,
    checkpointStore,
    probePort,
    reloadLog,
    adapterCallLog,
    probeCallLog,
    commitProtocolV2(overrides = {}) {
      world.sessionState.sessionProtocolVersion = 2
      world.sessionState.sessionAccepted = true
      world.floor.protocolFloor = 2
      world.floor.committedProtocolFloor = 2
      world.floor.serverMode = 'dual_or_current'
      if (overrides.keyProvenance !== undefined) {
        world.sessionState.keyProvenance = overrides.keyProvenance
      }
      if (overrides.usedCachedKey !== undefined) {
        world.sessionState.usedCachedKey = overrides.usedCachedKey
      }
    },
    loaderFlags,
    createRunner(overrides = {}) {
      let failedOnce = false
      const maybeFail = (
        phase: 'before' | 'after',
        domain: 'backup' | 'sync' | 'photos' | 'shared' | 'recovery'
      ) => {
        const rule = overrides.failOn
        if (!rule) return
        if (rule.phase && rule.phase !== phase) return
        if (rule.domain && rule.domain !== domain) return
        if (rule.once && failedOnce) return
        failedOnce = true
        throw new Error(`Simulated interruption during ${phase}:${domain}`)
      }

      const defaultLoader: ContinuitySessionKeyLoader = {
        loadFresh: async (context) => {
          reloadLog.push(context)
          sessionCounter += 1
          const base: LoadedContinuitySession = {
            accountId: world.sessionState.accountIdOverride ?? world.accountId,
            accountKey: new Uint8Array(world.currentKey),
            keyEpoch: world.keyEpoch,
            keyGeneration: world.keyGeneration,
            keyHistory: world.keyHistory,
            sessionId: `syn-session-${sessionCounter}`,
            sessionProtocolVersion: world.sessionState.sessionProtocolVersion,
            sessionAccepted: world.sessionState.sessionAccepted,
            keyProvenance: world.sessionState.keyProvenance,
            usedCachedKey: world.sessionState.usedCachedKey,
            freshSessionReload: world.loaderFlags.freshSessionReload,
            freshKeyReload: world.loaderFlags.freshKeyReload,
            plaintextCacheBypassed: world.loaderFlags.plaintextCacheBypassed,
            floor: { ...world.floor },
          }
          return overrides.onLoadSession
            ? overrides.onLoadSession(context, base)
            : base
        },
      }

      const backupAdapter = createBackupContinuityAdapter({
        pageSize: overrides.pageSize,
        slots: {
          list: async () => [...world.backupSlots.values()].map((e) => e.slot),
          get: async (slotId) => {
            const entry = world.backupSlots.get(slotId)
            if (!entry) throw new Error('not_found')
            return { blob: new Uint8Array(entry.blob), etag: entry.etag }
          },
        },
        localFiles: async () => world.localBackupFiles,
      })

      const syncAdapter = createSyncContinuityAdapter({
        pageSize: overrides.pageSize,
        maxChangePages: overrides.maxChangePages,
        observerSlotId: overrides.observerSlotId,
        reader: {
          listSlots: async () => ({
            seq: world.syncChanges.length,
            slots: [...world.syncSlots.values()].map((e) => e.slot),
          }),
          getSlot: async (slotId) => {
            const entry = world.syncSlots.get(slotId)
            if (!entry) throw new Error('not_found')
            return new Uint8Array(entry.blob)
          },
          listChanges: async (callerSlotId, afterSequence) => {
            const changes = world.syncChanges.filter(
              (change) =>
                change.sequence > afterSequence &&
                change.slotId !== callerSlotId
            )
            return {
              sequence: world.syncChanges.at(-1)?.sequence ?? 0,
              slots: [],
              changes,
              more: overrides.truncateSyncChanges === true,
              snapshotReaders: false,
              requestedAt: null,
              photos: true,
            }
          },
        },
        sealedSnapshots: async () => world.sealedSnapshots,
        localUnsyncedEdits: async () => world.localUnsyncedEdits,
      })

      const photoAdapter = createPhotoContinuityAdapter({
        reader: {
          list: async (cursor) => {
            const all = [...world.photos.values()]
              .map((e) => e.meta)
              .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
            const start = cursor ? Number(cursor) : 0
            const step = overrides.pageSize ?? 2
            const slice = all.slice(start, start + step)
            const next = start + slice.length
            return {
              photos: slice,
              cursor: next < all.length ? String(next) : null,
            }
          },
          get: async (name) => {
            const entry = world.photos.get(name)
            if (!entry) throw new Error('not_found')
            return { blob: new Uint8Array(entry.blob) }
          },
        },
        sealedPhotos: async () => world.sealedPhotos,
        localUnsyncedPhotos: async () => world.localUnsyncedPhotos,
        expectedAttachmentFilenames: async () => world.expectedAttachments,
      })

      const sharedAdapter = createSharedDataContinuityAdapter({
        pageSize: overrides.pageSize,
        readSpaces: async () =>
          world.spaces.map((space, index) =>
            overrides.truncateSharedSpace && index === 0
              ? { ...space, truncated: true }
              : space
          ),
        readBuddies: async () => world.buddies,
      })

      const recoveryAdapter = createRecoveryContinuityAdapter({
        readRecoveryInputs: async () => ({
          ...(overrides.includeRecoveryCredentials?.recoveryKey !== false && {
            recoveryKeyText: world.recoveryKeyText,
          }),
          ...(overrides.includeRecoveryCredentials?.passkey !== false && {
            passkey: {
              credentialId: world.passkey.credentialId,
              prfOutput: world.passkey.prfOutput,
              wraps: world.passkey.wraps,
            },
          }),
          ...(overrides.includeRecoveryCredentials?.deviceApproval !==
            undefined && {
            deviceApprovalVerified:
              overrides.includeRecoveryCredentials.deviceApproval,
          }),
          ...(overrides.includeRecoveryCredentials?.keyHistory !== false && {
            sealedKeyHistory: world.sealedKeyHistory,
          }),
          protocolFloor: world.floor.protocolFloor,
          serverCapabilities:
            world.floor.serverMode === 'old_only'
              ? ['legacy_v1']
              : ['legacy_v1', 'pq_dual_v2'],
        }),
      })

      const wrap = <T extends ReturnType<typeof createBackupContinuityAdapter>>(
        adapter: T
      ): T => ({
        ...adapter,
        capture: async (ctx) => {
          adapterCallLog.push({ phase: ctx.phase, domain: adapter.domain })
          maybeFail(ctx.phase, adapter.domain)
          return adapter.capture(ctx)
        },
      })

      return createContinuityRunner({
        loader: overrides.loader ?? defaultLoader,
        adapters: {
          backup: wrap(backupAdapter),
          sync: wrap(syncAdapter),
          photos: wrap(photoAdapter),
          shared: wrap(sharedAdapter),
          recovery: wrap(recoveryAdapter),
        },
        checkpointStore: world.checkpointStore,
        probePort: overrides.probePort ?? world.probePort,
        randomBytes: world.randomBytes,
        now: world.now,
        maxPagesPerDomain: overrides.maxPagesPerDomain,
      })
    },
  }

  return world
}

export const DEFAULT_MIGRATION_VERSION = CONTINUITY_MIGRATION_VERSION
