import { sha256 } from '@noble/hashes/sha2.js'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: {
    OS: 'ios',
    select: <T>(options: { ios?: T; default?: T }) =>
      options.ios ?? options.default,
  },
}))
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.0.0' } },
}))
vi.mock('expo-crypto', () => ({
  randomUUID: () => '00000000-0000-4000-8000-000000000001',
}))
vi.mock('expo-device', () => ({
  getDeviceTypeAsync: async () => 1,
  osName: 'iOS',
  deviceType: 1,
  DeviceType: { TABLET: 2 },
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: vi.fn() },
}))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)
vi.mock('@/app/sync/iCloudSync', () => ({}))
vi.mock('@/app/sync/mergeIntoLocal', () => ({}))
vi.mock('@/lib/iCloudIdentity', () => ({}))

import {
  backupFileFromPayload,
  readBackupPayload,
} from '@/app/account/backupData'
import { PAYLOAD_VERSION, type SyncPayload } from '@/app/sync/payload'
import {
  deriveIdentity,
  deriveInvite,
  derivePairSecret,
} from '@/features/buddies/lib/keys'
import { encodeRecoveryKey } from '@/lib/accountKey/recoveryKey'
import { isBackupFile } from '@/lib/backupFile'
import { lockWithAccountKey } from '@/lib/backupFileLock'
import { fromB64u, toB64u, utf8 } from '@/lib/bytes'
import {
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  openBackup,
  sealBackup,
} from '@/lib/serverAccount/backupCrypto'
import {
  CONTINUITY_MIGRATION_VERSION,
  createBackupContinuityAdapter,
  createContinuityRunner,
  createMemoryCheckpointStore,
  createMemoryProbePort,
  createPhotoContinuityAdapter,
  createRecoveryContinuityAdapter,
  createSharedDataContinuityAdapter,
  createSyncContinuityAdapter,
  verifyVerdictBinding,
} from '@/lib/serverAccount/continuity'
import {
  createDeterministicRandom,
  validAttemptId,
  validChallenge,
  validProbeObjectToken,
} from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
import {
  appendKeyHistory,
  keyHistoryEntry,
  sealKeyHistory,
} from '@/lib/serverAccount/keyHistory'
import {
  deriveSyncKey,
  sealSyncBlob,
} from '@/lib/syncTransport/server/syncCrypto'
import useContacts from '@/stores/contactsStore'
import useServiceReport from '@/stores/serviceReport'
import useSharedCars from '@/stores/sharedCars'

describe('continuity app-layer synthetic fixture compatibility', () => {
  it('verifies real SyncPayload backups and Buddies identity state without altering live stores', async () => {
    const contactsBefore = useContacts.getState().contacts
    const reportsBefore = useServiceReport.getState().serviceReports
    const carsBefore = useSharedCars.getState().cars

    const randomBytes = createDeterministicRandom('app-layer-fixture')
    const now = 1_760_100_000_000
    const accountId = toB64u(randomBytes(16))
    const oldKey = randomBytes(32)
    const currentKey = randomBytes(32)
    const keyHistory = appendKeyHistory(
      null,
      keyHistoryEntry(oldKey, 0, now - 86_400_000)
    )
    const sealedHistory = sealKeyHistory(
      currentKey,
      accountId,
      1,
      keyHistory,
      randomBytes(24)
    )

    const payload: SyncPayload = {
      version: PAYLOAD_VERSION,
      writtenAt: now - 5_000,
      deviceId: 'syn-app-device-1',
      deviceName: 'Synthetic App Device',
      contactStore: {
        contacts: [
          {
            id: 'syn-app-contact-1',
            name: 'Synthetic App Contact',
            notes: 'Private synthetic note',
            isBibleStudy: true,
            createdAt: now - 50_000,
            updatedAt: now - 5_000,
          },
        ],
        deletedContacts: [],
      },
      conversationStore: {
        conversations: [],
        deletedConversations: [],
        explicitFollowUps: true,
      },
      serviceReportStore: {
        serviceReports: {},
        dayPlans: [],
        recurringPlans: [],
        additivePlans: true,
      },
      preferencesStore: {
        values: {},
        updatedAt: {},
      },
    }

    const slotId = toB64u(randomBytes(16))
    const backupPlaintext = {
      v: BACKUP_PLAINTEXT_VERSION,
      deviceName: 'Synthetic App Device',
      platform: 'ios' as const,
      createdAt: now - 5_000,
      payload,
    }
    const backupBlob = sealBackup(
      deriveBackupKey(oldKey),
      backupPlaintext,
      { accountId, slotId },
      randomBytes(24)
    )

    const openedCheck = openBackup(
      deriveBackupKey(currentKey),
      backupBlob,
      { accountId, slotId },
      [deriveBackupKey(oldKey)]
    )
    const parsedAppPayload = readBackupPayload(openedCheck, now - 5_000)
    expect(parsedAppPayload.ok).toBe(true)

    const rawBackupFile = backupFileFromPayload(payload)
    expect(isBackupFile(rawBackupFile)).toBe(true)
    const lockedFile = lockWithAccountKey(rawBackupFile, oldKey, {
      origin: {
        deviceName: 'Synthetic App Device',
        platform: 'ios',
        createdAt: now - 5_000,
      },
      randomBytes,
    })

    const syncSlotId = 'synAppSyncSlot01'
    const syncBlob = sealSyncBlob(
      deriveSyncKey(currentKey),
      backupPlaintext,
      { accountId, slotId: syncSlotId },
      randomBytes(24)
    )

    const selfBuddy = deriveIdentity(currentKey)
    const peerBuddy = deriveIdentity(randomBytes(32))
    const pendingInvite = deriveInvite(randomBytes(16))
    const pairSecret = derivePairSecret(
      selfBuddy.dhPrivate,
      fromB64u(peerBuddy.dhPub),
      utf8('1234567890abcdef'),
      selfBuddy.inboxId,
      peerBuddy.inboxId
    )
    expect(pairSecret.length).toBe(32)

    const checkpointStore = createMemoryCheckpointStore()
    const probePort = createMemoryProbePort()
    const runner = createContinuityRunner({
      loader: {
        loadFresh: async (context) => ({
          accountId,
          accountKey: new Uint8Array(currentKey),
          keyEpoch: 1,
          keyGeneration: 1,
          keyHistory,
          sessionId: `app-session-${context.reloadSequence}`,
          sessionProtocolVersion: context.phase === 'before' ? 1 : 2,
          sessionAccepted: true,
          keyProvenance:
            context.phase === 'before'
              ? 'device_keystore'
              : context.phase === 'after'
                ? 'fresh_recovery_key'
                : 'device_keystore',
          usedCachedKey: false,
          freshSessionReload: true,
          freshKeyReload: true,
          plaintextCacheBypassed: true,
          floor: {
            keyEpoch: 1,
            keyGeneration: 1,
            protocolFloor: context.phase === 'before' ? 1 : 2,
            committedProtocolFloor: context.phase === 'before' ? 1 : 2,
            serverMode: 'dual_or_current',
          },
        }),
      },
      adapters: {
        backup: createBackupContinuityAdapter({
          slots: {
            list: async () => [
              { slotId, size: backupBlob.length, uploadedAt: now - 5_000 },
            ],
            get: async () => ({
              blob: new Uint8Array(backupBlob),
              etag: toB64u(sha256(backupBlob)),
            }),
          },
          localFiles: async () => [
            {
              fileId: 'app-backup-file-1',
              revision: 'app-file-rev-1',
              updatedAt: now - 5_000,
              raw: lockedFile,
              scope: 'remote',
            },
          ],
        }),
        sync: createSyncContinuityAdapter({
          reader: {
            listSlots: async () => ({
              seq: 1,
              slots: [
                {
                  slotId: syncSlotId,
                  etag: toB64u(sha256(syncBlob)),
                  size: syncBlob.length,
                  updatedAt: now - 5_000,
                  platform: 'ios',
                  live: true,
                  ended: false,
                },
              ],
            }),
            getSlot: async () => new Uint8Array(syncBlob),
          },
        }),
        photos: createPhotoContinuityAdapter({}),
        shared: createSharedDataContinuityAdapter({
          readSpaces: async () => [],
          readBuddies: async () => ({
            inboxId: selfBuddy.inboxId,
            revision: 'buddies-app-rev-1',
            updatedAt: now - 2_000,
            activeBuddyIds: [peerBuddy.inboxId],
            pendingInviteIds: [pendingInvite.inviteId],
            removedBuddyIds: ['removed-buddy-inbox-1'],
          }),
        }),
        recovery: createRecoveryContinuityAdapter({
          readRecoveryInputs: async () => ({
            recoveryKeyText: encodeRecoveryKey(currentKey),
            sealedKeyHistory: sealedHistory,
            protocolFloor: 2,
            serverCapabilities: ['legacy_v1', 'pq_dual_v2'],
          }),
        }),
      },
      checkpointStore,
      probePort,
      randomBytes,
      now: () => now,
    })

    const request = {
      accountId,
      attemptId: validAttemptId('app_fixture_1'),
      challenge: validChallenge('app_fixture_1'),
      probeObjectToken: validProbeObjectToken('app_fixture_1'),
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      deviceMode: 'clean_device_restore' as const,
    }

    const before = await runner.captureBefore(request)
    expect(before.ready).toBe(true)
    const result = await runner.verifyAfter(request)

    expect(result.verdict.verdict).toBe('pass')
    expect(result.verdict.commitEligible).toBe(true)
    expect(result.verdict.recovery.cleanDeviceFreshRecoveryVerified).toBe(true)
    expect(result.verdict.recovery.cleanDeviceRecoveryMethod).toBe(
      'recovery_key'
    )
    expect(
      verifyVerdictBinding(result.verdict, {
        attemptId: request.attemptId,
        challenge: request.challenge,
        migrationVersion: 2,
        keyEpoch: 1,
        keyGeneration: 1,
      })
    ).toBe(true)
    expect(JSON.stringify(result.verdict)).not.toContain(
      'Synthetic App Contact'
    )
    expect(JSON.stringify(result.verdict)).not.toContain(selfBuddy.inboxId)
    expect(probePort.handles()).toEqual([])

    expect(useContacts.getState().contacts).toBe(contactsBefore)
    expect(useServiceReport.getState().serviceReports).toBe(reportsBefore)
    expect(useSharedCars.getState().cars).toBe(carsBefore)
  })
})
