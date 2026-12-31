import { describe, expect, it, vi } from 'vitest'
import { fromB64u, fromUtf8, toB64u, utf8 } from '@/features/buddies/lib/bytes'
import { open, seal } from '@/features/buddies/lib/crypto'
import { deriveIdentity } from '@/features/buddies/lib/keys'
import { DEFAULT_BUDDY_LIMITS } from '@/features/buddies/lib/limits'
import { rosterSchema } from '@/features/buddies/lib/schemas'
import {
  type Buddy,
  MAX_ANSWER_MARKS,
  MAX_BUDDIES,
  MAX_NOTIFICATION_MARKS,
  MAX_REMOVED_BUDDIES,
  MAX_ROSTER_PLAINTEXT_BYTES,
} from '@/features/buddies/lib/state'
import { random, setup } from '@/features/buddies/lib/testing/engineHarness'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

const DAY = 24 * 60 * 60 * 1000
const ROSTER_BYTES_CAP = 128 * 1024
const REQUEST_BYTES_CAP = 256 * 1024
const SEAL_OVERHEAD_BYTES = 29
const OPAQUE_CT_BYTES = 1_088
const OPAQUE_PK_BYTES = 1_184
const FIXED_TS = Date.UTC(2026, 11, 1, 12)

const id = () => toB64u(random(16))
const key = () => toB64u(random(32))
const longName = (n: number) =>
  `${'名'.repeat(57)}${String(n).padStart(3, '0')}`
const b64uLen = (rawBytes: number) => Math.ceil((rawBytes * 4) / 3)
const jsonBytes = (value: unknown) => utf8(JSON.stringify(value)).byteLength

const legacySignedEnvelopeBytes = (inboxId: string, blob: string) => {
  const payloadBytes = utf8(
    JSON.stringify({
      ts: FIXED_TS,
      nonce: 'N'.repeat(22),
      inboxId,
      blob,
    })
  )
  return jsonBytes({
    payload: toB64u(payloadBytes),
    signature: 'S'.repeat(86),
  })
}

const deterministicBytes = (length: number) =>
  Uint8Array.from({ length }, (_, index) => (index * 29 + 7) & 0xff || 1)

describe('shipped Buddies roster baseline and opaque additive projections', () => {
  it('measures the real worst-case 50-buddy serialized roster against rosterBytes and requestBytes', async () => {
    const env = setup()
    const anna = env.user('Anna')
    await anna.engine.sync()
    const now = FIXED_TS

    const buddies: Buddy[] = Array.from({ length: MAX_BUDDIES }, (_, n) => ({
      inboxId: id(),
      name: longName(n),
      nickname: longName(n),
      avatar: { t: 'emoji', v: '👨‍👩‍👧‍👦' },
      tenure: { kind: 'specialPioneer', since: '2001-09' },
      dhPub: key(),
      inviteSecret: id(),
      status: 'active',
      pairedAt: now,
      colorIndex: n,
      color: '#12345678',
      overrides: {
        photo: false,
        tenure: false,
        streak: false,
        badges: false,
        pet: false,
        plans: false,
        planTimes: 'timeOfDay',
        showOnCalendar: true,
        petVisits: false,
      },
      prefsAt: now,
      expiresAt: now + 7 * DAY,
    }))
    const later = now + 30 * DAY
    const pairKey = () => `${id()}|${id()}`
    anna.store.setState({
      buddies,
      removedBuddies: Object.fromEntries(
        Array.from({ length: MAX_REMOVED_BUDDIES }, (_, n) => [id(), now - n])
      ),
      closedInviteIds: Object.fromEntries(
        Array.from({ length: 20 * 7 }, () => [id(), later])
      ),
      outgoingInvites: Array.from(
        { length: DEFAULT_BUDDY_LIMITS.maxOpenInvites },
        () => ({
          inviteId: id(),
          secret: id(),
          createdAt: now,
          expiresAt: later,
        })
      ),
      answerMarks: Object.fromEntries(
        Array.from({ length: MAX_ANSWER_MARKS }, () => [
          pairKey(),
          { s: 'maybe', v: now, r: now, x: later },
        ])
      ),
      notificationMarks: {
        read: Object.fromEntries(
          Array.from({ length: MAX_NOTIFICATION_MARKS }, () => [
            `pending|${id()}|${id()}`,
            later,
          ])
        ),
        dismissed: {},
      },
    } as never)
    anna.engine.noteCarMemberships()
    for (const { run } of anna.timers.splice(0)) run()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const { rosterKey, inboxId } = deriveIdentity(anna.seed)
    const aad = `ww-buddies/v1/roster|${inboxId}`
    const baselineBlob = env.fake.inboxes.get(anna.inboxId)!.roster!.blob
    const baselinePlaintext = open(rosterKey, baselineBlob, aad)
    const baselineJson = JSON.parse(fromUtf8(baselinePlaintext)) as Record<
      string,
      unknown
    >
    expect(rosterSchema.parse(baselineJson).buddies).toHaveLength(MAX_BUDDIES)

    const baselineSealedBytes = fromB64u(baselineBlob).byteLength
    expect(baselinePlaintext.byteLength).toBe(73_426)
    expect(baselineSealedBytes).toBe(73_426 + SEAL_OVERHEAD_BYTES)
    expect(baselinePlaintext.byteLength).toBeLessThanOrEqual(
      MAX_ROSTER_PLAINTEXT_BYTES
    )
    expect(baselineSealedBytes).toBeLessThanOrEqual(ROSTER_BYTES_CAP)
    expect(baselineBlob).toHaveLength(97_940)
    expect(jsonBytes({ inboxId, blob: baselineBlob })).toBe(97_986)
    expect(legacySignedEnvelopeBytes(inboxId, baselineBlob)).toBe(130_833)

    const measureOpaqueAddition = (opaqueRawBytes: number) => {
      const probe = toB64u(deterministicBytes(opaqueRawBytes))
      expect(probe).toHaveLength(b64uLen(opaqueRawBytes))
      const projected = {
        ...baselineJson,
        buddies: (baselineJson.buddies as Record<string, unknown>[]).map(
          (buddy) => ({
            ...buddy,
            p: probe,
          })
        ),
      }
      const plaintext = utf8(JSON.stringify(projected))
      const blob = seal(rosterKey, plaintext, aad, deterministicBytes(12))
      const sealedBytes = fromB64u(blob).byteLength
      return {
        probeChars: probe.length,
        plaintextBytes: plaintext.byteLength,
        sealedBytes,
        blobChars: blob.length,
        bearerJsonBytes: jsonBytes({ inboxId, blob }),
        signedEnvelopeBytes: legacySignedEnvelopeBytes(inboxId, blob),
      }
    }

    const ctProjection = measureOpaqueAddition(OPAQUE_CT_BYTES)
    expect(ctProjection).toEqual({
      probeChars: 1_451,
      plaintextBytes: 146_326,
      sealedBytes: 146_355,
      blobChars: 195_140,
      bearerJsonBytes: 195_186,
      signedEnvelopeBytes: 260_433,
    })
    expect(ctProjection.sealedBytes).toBeGreaterThan(ROSTER_BYTES_CAP)
    expect(ctProjection.bearerJsonBytes).toBeLessThan(REQUEST_BYTES_CAP)
    expect(ctProjection.signedEnvelopeBytes).toBeLessThan(REQUEST_BYTES_CAP)

    const pkProjection = measureOpaqueAddition(OPAQUE_PK_BYTES)
    expect(pkProjection).toEqual({
      probeChars: 1_579,
      plaintextBytes: 152_726,
      sealedBytes: 152_755,
      blobChars: 203_674,
      bearerJsonBytes: 203_720,
      signedEnvelopeBytes: 271_811,
    })
    expect(pkProjection.sealedBytes).toBeGreaterThan(ROSTER_BYTES_CAP)
    expect(pkProjection.bearerJsonBytes).toBeLessThan(REQUEST_BYTES_CAP)
    expect(pkProjection.signedEnvelopeBytes).toBeGreaterThan(REQUEST_BYTES_CAP)
  })
})
