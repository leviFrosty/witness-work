import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHarness, randomBytes, sha256B64u, type Harness } from '../test/buddies'
import {
  SYNC_LIMITS,
  SYNC_PHOTO_LIMITS,
  syncObjectKey,
  syncPhotoObjectKey,
} from './syncContracts'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: DurableObjectState
    env: unknown
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx
      this.env = env
    }
  },
}))

const START = Date.UTC(2026, 9, 19, 12)
const ACCOUNT_ID = 'acc-sync-do-test'
const SLOT_ID = 'phone-slot-1'
const SESSION_ID = 'sess-1'

let h: Harness

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  h = await createHarness()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const photoName = () => sha256B64u(randomBytes(16))

const putSlot = async (accountId = ACCOUNT_ID, slotId = SLOT_ID) => {
  const index = h.syncIndexes.object(accountId)
  const begun = await index.beginPut({
    accountId,
    slotId,
    size: 128,
    ifMatch: null,
  })
  if (!begun.ok) throw new Error(`beginPut failed: ${begun.error}`)
  const committed = await index.commitPut({
    accountId,
    slotId,
    reservation: begun.value.reservation,
    etag: 'etag-1',
    size: 128,
    updatedAt: Date.now(),
    sessionId: SESSION_ID,
    platform: 'ios',
  })
  if (!committed.ok) throw new Error(`commitPut failed: ${committed.error}`)
}

const putPhoto = async (size: number, limit?: number, accountId = ACCOUNT_ID) => {
  const index = h.syncIndexes.object(accountId)
  const name = await photoName()
  const bytes = randomBytes(size)
  const sha256 = await sha256B64u(bytes)
  const begun = await index.beginPhotoPut({
    accountId,
    name,
    size,
    sha256,
    meta: 'bWV0YQ',
    limit,
  })
  if (!begun.ok || !('reservation' in begun.value)) {
    throw new Error(`beginPhotoPut failed: ${begun.ok ? 'existed' : begun.error}`)
  }
  await h.env.ACCOUNT_PHOTOS!.put(
    syncPhotoObjectKey(accountId, name, begun.value.reservation),
    bytes
  )
  const committed = await index.commitPhotoPut({
    accountId,
    name,
    reservation: begun.value.reservation,
    limit,
  })
  if (!committed.ok) throw new Error(`commitPhotoPut failed: ${committed.error}`)
  return { name, putId: begun.value.reservation }
}

describe('AccountSync.deleteSlots with immediatePhotos', () => {
  it('resets photo_state bytes/count and clears exportSummary and R2 objects', async () => {
    const index = h.syncIndexes.object(ACCOUNT_ID)
    await putSlot()
    await putPhoto(600)
    await putPhoto(400)
    const softDeleted = await putPhoto(250)
    await index.deletePhotos({ accountId: ACCOUNT_ID, names: [softDeleted.name] })

    expect(index.exportSummary()).toMatchObject({
      photoCount: 2,
      photoBytes: 1_000,
      pendingPhotoPurges: 1,
    })

    await index.deleteSlots({
      accountId: ACCOUNT_ID,
      slotId: null,
      immediatePhotos: true,
    })

    expect(await index.photoUsage({ limit: 2_000 })).toEqual({
      bytes: 0,
      count: 0,
      limit: 2_000,
    })
    expect(index.exportSummary()).toEqual({
      slots: [],
      changeCount: 0,
      photoCount: 0,
      photoBytes: 0,
      pendingPhotoPurges: 0,
    })
    expect(
      h.syncIndexes.storage(ACCOUNT_ID).query('SELECT bytes, count FROM photo_state')
    ).toEqual([{ bytes: 0, count: 0 }])
    expect(h.photoBlobs.objects.size).toBe(0)
  })

  it('frees photo quota for subsequent puts after re-enabling Cloud Sync', async () => {
    const index = h.syncIndexes.object(ACCOUNT_ID)
    const limit = 1_000
    await putSlot()
    await putPhoto(800, limit)

    await index.deleteSlots({
      accountId: ACCOUNT_ID,
      slotId: null,
      immediatePhotos: true,
    })

    await putSlot()
    await putPhoto(800, limit)
    expect(await index.photoUsage({ limit })).toEqual({
      bytes: 800,
      count: 1,
      limit,
    })
  })

  it('cancels in-flight photo reservations so they fail on commit and do not consume quota', async () => {
    const index = h.syncIndexes.object(ACCOUNT_ID)
    const limit = 1_000
    await putSlot()

    const inFlightName = await photoName()
    const inFlightBytes = randomBytes(600)
    const begun = await index.beginPhotoPut({
      accountId: ACCOUNT_ID,
      name: inFlightName,
      size: 600,
      sha256: await sha256B64u(inFlightBytes),
      meta: 'bWV0YQ',
      limit,
    })
    if (!begun.ok || !('reservation' in begun.value)) {
      throw new Error('expected reservation')
    }
    const inFlightPutId = begun.value.reservation

    await index.deleteSlots({
      accountId: ACCOUNT_ID,
      slotId: null,
      immediatePhotos: true,
    })

    expect(
      h.syncIndexes
        .storage(ACCOUNT_ID)
        .query('SELECT cancelled FROM photo_reservation WHERE name = ?', inFlightName)
    ).toEqual([{ cancelled: 1 }])

    await putSlot()
    await putPhoto(600, limit)

    const lateObjectKey = syncPhotoObjectKey(ACCOUNT_ID, inFlightName, inFlightPutId)
    await h.env.ACCOUNT_PHOTOS!.put(lateObjectKey, inFlightBytes)
    const committed = await index.commitPhotoPut({
      accountId: ACCOUNT_ID,
      name: inFlightName,
      reservation: inFlightPutId,
      limit,
    })
    expect(committed).toEqual({ ok: false, error: 'conflict' })
    expect(await h.env.ACCOUNT_PHOTOS!.head(lateObjectKey)).toBeNull()
    expect(await index.photoUsage({ limit })).toEqual({
      bytes: 600,
      count: 1,
      limit,
    })
  })

  it('clears retention alarms and does not reschedule daily alarms forever', async () => {
    const index = h.syncIndexes.object(ACCOUNT_ID)
    const storage = h.syncIndexes.storage(ACCOUNT_ID)
    await putSlot()
    await putPhoto(500)
    expect(storage.alarm()).not.toBeNull()

    await index.deleteSlots({
      accountId: ACCOUNT_ID,
      slotId: null,
      immediatePhotos: true,
    })

    expect(storage.alarm()).toBeNull()

    vi.setSystemTime(START + SYNC_PHOTO_LIMITS.noSlotMs + 1)
    storage.query('UPDATE alarm_schedule SET retention_at = ?', Date.now())
    await h.syncIndexes.fireAlarm(ACCOUNT_ID)
    expect(storage.alarm()).toBeNull()
  })
})

describe('AccountSync retention alarm scheduling', () => {
  it('backs off by retentionCheckMs when deleting a max-retention slot from R2 fails', async () => {
    const storage = h.syncIndexes.storage(ACCOUNT_ID)
    await putSlot()
    await h.env.ACCOUNT_SYNC!.put(syncObjectKey(ACCOUNT_ID, SLOT_ID), randomBytes(128))

    const failureTime = START + SYNC_LIMITS.maxRetentionMs + 1_000
    vi.setSystemTime(failureTime)
    storage.query('UPDATE alarm_schedule SET retention_at = ?', failureTime)

    vi.spyOn(h.syncBlobs, 'delete').mockRejectedValueOnce(new Error('r2 down'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await h.syncIndexes.fireAlarm(ACCOUNT_ID)

    expect(storage.query('SELECT slot_id FROM slot')).toHaveLength(1)
    expect(storage.alarm()).toBe(failureTime + SYNC_LIMITS.retentionCheckMs)

    const retryTime = failureTime + SYNC_LIMITS.retentionCheckMs
    vi.setSystemTime(retryTime)
    await h.syncIndexes.fireAlarm(ACCOUNT_ID)
    expect(storage.query('SELECT slot_id FROM slot')).toEqual([])
    expect(storage.alarm()).toBeNull()
  })

  it('schedules the next alarm in the future when firing at the exact maxRetentionMs boundary', async () => {
    h.env.ACCOUNTS_DB = undefined
    const storage = h.syncIndexes.storage(ACCOUNT_ID)
    await putSlot()

    const boundary = START + SYNC_LIMITS.maxRetentionMs
    vi.setSystemTime(boundary)
    storage.query('UPDATE alarm_schedule SET retention_at = ?', boundary)

    await h.syncIndexes.fireAlarm(ACCOUNT_ID)

    expect(storage.query('SELECT slot_id FROM slot')).toHaveLength(1)
    expect(storage.alarm()).toBe(boundary + SYNC_LIMITS.retentionCheckMs)
  })
})

describe('AccountSync photo put alarm scheduling', () => {
  it('pulls the alarm in to 24h on beginPhotoPut and relaxes it on commitPhotoPut', async () => {
    const index = h.syncIndexes.object(ACCOUNT_ID)
    const storage = h.syncIndexes.storage(ACCOUNT_ID)
    await putSlot()
    const slotDeadline = START + SYNC_LIMITS.endedSessionRetentionMs
    expect(storage.alarm()).toBe(slotDeadline)

    const name = await photoName()
    const bytes = randomBytes(64)
    const sha256 = await sha256B64u(bytes)
    const begun = await index.beginPhotoPut({
      accountId: ACCOUNT_ID,
      name,
      size: 64,
      sha256,
      meta: 'bWV0YQ',
    })
    if (!begun.ok || !('reservation' in begun.value)) {
      throw new Error('expected reservation')
    }
    expect(storage.alarm()).toBe(START + SYNC_LIMITS.retentionCheckMs)

    await h.env.ACCOUNT_PHOTOS!.put(
      syncPhotoObjectKey(ACCOUNT_ID, name, begun.value.reservation),
      bytes
    )
    const committed = await index.commitPhotoPut({
      accountId: ACCOUNT_ID,
      name,
      reservation: begun.value.reservation,
    })
    expect(committed.ok).toBe(true)
    expect(storage.alarm()).toBe(slotDeadline)
  })

  it('relaxes the alarm on abortPhotoPut without wrote and keeps 24h when wrote is true', async () => {
    const index = h.syncIndexes.object(ACCOUNT_ID)
    const storage = h.syncIndexes.storage(ACCOUNT_ID)
    await putSlot()
    const slotDeadline = START + SYNC_LIMITS.endedSessionRetentionMs

    const name = await photoName()
    const sha256 = await sha256B64u(randomBytes(64))
    const begun = await index.beginPhotoPut({
      accountId: ACCOUNT_ID,
      name,
      size: 64,
      sha256,
      meta: 'bWV0YQ',
    })
    if (!begun.ok || !('reservation' in begun.value)) {
      throw new Error('expected reservation')
    }
    expect(storage.alarm()).toBe(START + SYNC_LIMITS.retentionCheckMs)

    await index.abortPhotoPut({
      name,
      reservation: begun.value.reservation,
      wrote: false,
    })
    expect(storage.alarm()).toBe(slotDeadline)

    await index.abortPhotoPut({
      name,
      reservation: 'orphan-put',
      wrote: true,
    })
    expect(storage.alarm()).toBe(START + SYNC_LIMITS.retentionCheckMs)
  })
})
