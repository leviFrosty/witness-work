import { describe, expect, it, vi } from 'vitest'
import { fromB64u, toB64u, utf8 } from '@/features/buddies/lib/bytes'
import { seal } from '@/features/buddies/lib/crypto'
import { aad } from '@/features/buddies/lib/keys'
import {
  BUDDY_ALERT_CONTEXT_LIMITS,
  describeBuddyEvent,
  parseBuddyAlertContextJson,
  parsePushMarker,
  pushMarkerOf,
  serializeBuddyAlertContext,
  validateBuddyAlertContext,
  type BuddiesPushMarker,
  type LegacyBuddyAlertContext,
  type V2BuddyAlertContext,
} from '@/features/buddies/lib/pushAlerts'
import { buddyAlertText } from '@/features/buddies/lib/pushAlertText'
import { followUpShareKey, planShareKey } from '@/features/buddies/lib/shares'
import {
  incomingShareKey,
  type OutgoingShareSpec,
} from '@/features/buddies/lib/state'
import { pair, setup } from '@/features/buddies/lib/testing/engineHarness'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageTag: 'en-US', regionCode: 'US' }],
  getCalendars: () => [{ uses24hourClock: false, firstWeekday: 1 }],
}))
vi.mock('@/lib/locales', async () => {
  const { I18n } = await import('i18n-js')
  const { default: enUS } = await import('@/locales/en-US.json')
  const i18n = new I18n({ 'en-us': enUS })
  i18n.locale = 'en-us'
  return { default: i18n }
})

type Env = ReturnType<typeof setup>
type User = ReturnType<Env['user']>

const lastMarker = (env: Env, user: User): BuddiesPushMarker => {
  const pushes = env.fake.markers.filter((m) => m.inboxId === user.inboxId)
  return pushes[pushes.length - 1].marker
}

async function alertFor(env: Env, user: User, marker = lastMarker(env, user)) {
  const outcome = await user.engine.describePush(marker)
  if ('alert' in outcome) return buddyAlertText(outcome.alert)
  return 'quiet' in outcome
    ? { quiet: outcome.quiet }
    : { failed: outcome.failed }
}

const saturday = {
  d: '2026-09-26',
  s: 600,
  m: 120,
  title: 'Cart witnessing',
  location: { name: 'Lakeside Kingdom Hall', address: '1 Main St' },
  note: 'Bring the cart',
}
const planSpec = (recipients: string[], details = saturday) =>
  ({
    key: planShareKey('sat'),
    type: 'plan',
    details,
    recipients,
    endsAt: Date.parse('2026-09-27T00:00:00Z'),
    expiresAt: Date.parse('2026-09-28T00:00:00Z'),
  }) satisfies OutgoingShareSpec
const followUpSpec = (recipients: string[]) =>
  ({
    key: followUpShareKey('visit'),
    type: 'followUp',
    details: {
      d: '2026-09-25',
      s: 900,
      firstName: 'Margarita',
      topic: 'Is there hope for the dead?',
      location: { address: '22 Elm Street' },
    },
    recipients,
    endsAt: Date.parse('2026-09-26T00:00:00Z'),
    expiresAt: Date.parse('2026-09-27T00:00:00Z'),
  }) satisfies OutgoingShareSpec

async function duo() {
  const env = setup()
  const levi = env.user('Levi')
  const anna = env.user('Anna')
  await pair(levi, anna)
  return { env, levi, anna }
}

describe('named Buddies alerts', () => {
  it('names who accepted an invite, from the claim the push carried', async () => {
    const env = setup()
    const levi = env.user('Levi')
    const joe = env.user('Joe')
    await joe.engine.acceptInvite(await levi.engine.createInvite())

    expect(await alertFor(env, levi)).toEqual({
      title: 'Joe accepted your invite',
      body: 'Open Buddies to confirm your new buddy.',
    })
  })

  it('names the inviter once they confirm, with the nickname kept here', async () => {
    const env = setup()
    const levi = env.user('Levi')
    const anna = env.user('Anna')
    await anna.engine.acceptInvite(await levi.engine.createInvite())
    await levi.engine.sync()
    await anna.engine.setNickname(
      anna.store.getState().buddies[0].inboxId,
      'Brother Levi'
    )
    const [claim] = levi.store.getState().incomingClaims
    await levi.engine.confirmClaim(claim.inviteId)

    expect(await alertFor(env, anna)).toEqual({
      title: 'You and Brother Levi are buddies now',
      body: "You can now see each other's planned service days.",
    })
  })

  it('gives the day and time of a Plan invitation, and none of its text', async () => {
    const { env, levi, anna } = await duo()
    levi.setShares([planSpec([anna.inboxId])])
    await levi.engine.publishShares()

    const alert = await alertFor(env, anna)
    expect(alert).toEqual({
      title: 'Levi invited you to a Plan',
      body: 'Sat, Sep 26 · 10:00 AM',
    })
    expect(JSON.stringify(alert)).not.toMatch(/Cart|Lakeside|Main|cart/)
  })

  it("never puts a Follow-up's householder on the lock screen", async () => {
    const { env, levi, anna } = await duo()
    levi.setShares([followUpSpec([anna.inboxId])])
    await levi.engine.publishShares()

    const alert = await alertFor(env, anna)
    expect(alert).toEqual({
      title: 'Levi invited you to a Follow-up',
      body: 'Fri, Sep 25 · 3:00 PM',
    })
    expect(JSON.stringify(alert)).not.toMatch(/Margarita|hope|Elm/)
  })

  it('gives the new time of a changed Plan, and the old one of a canceled Plan', async () => {
    const { env, levi, anna } = await duo()
    levi.setShares([planSpec([anna.inboxId])])
    await levi.engine.publishShares()
    await anna.engine.sync()

    env.advance(2 * 60 * 1000)
    levi.setShares([planSpec([anna.inboxId], { ...saturday, s: 660 })])
    await levi.engine.publishShares()
    expect(await alertFor(env, anna)).toEqual({
      title: 'Levi changed a Plan',
      body: 'Sat, Sep 26 · 11:00 AM',
    })
    await anna.engine.sync()

    env.advance(2 * 60 * 1000)
    levi.setShares([])
    await levi.engine.publishShares()
    expect(lastMarker(env, anna).kind).toBe('plan.cancel')
    expect(await alertFor(env, anna)).toEqual({
      title: 'Levi canceled a Plan',
      body: 'Sat, Sep 26 · 11:00 AM',
    })
  })

  it("says who's going and who can't make it, with which of your Plans", async () => {
    const { env, levi, anna } = await duo()
    levi.setShares([planSpec([anna.inboxId])])
    await levi.engine.publishShares()
    await anna.engine.sync()
    const key = incomingShareKey(
      levi.inboxId,
      levi.engine.shareIdForKey(planShareKey('sat'))
    )

    await anna.engine.replyToShare(key, 'going')
    expect(await alertFor(env, levi)).toEqual({
      title: 'Anna is going',
      body: 'Your Plan · Sat, Sep 26 · 10:00 AM',
    })

    env.advance(2 * 60 * 1000)
    await anna.engine.replyToShare(key, 'declined')
    expect(await alertFor(env, levi)).toEqual({
      title: "Anna can't make it",
      body: 'Your Plan · Sat, Sep 26 · 10:00 AM',
    })
  })

  it('names who asks to join, and stays quiet for a buddy muted here', async () => {
    const { env, levi, anna } = await duo()
    const startsAt = new Date('2026-09-26T09:00:00').getTime()
    await levi.engine.askToJoin(
      anna.inboxId,
      '2026-09-26',
      { s: 540, m: 120 },
      startsAt
    )
    expect(await alertFor(env, anna)).toEqual({
      title: 'Levi would like to join you',
      body: 'Your Plan · Sat, Sep 26 · 9:00 AM',
    })

    anna.engine.setBuddyAlert(levi.inboxId, 'joinRequests', false)
    expect(await alertFor(env, anna)).toEqual({ quiet: true })
    anna.engine.setBuddyAlert(levi.inboxId, 'joinRequests', undefined)
    anna.store.setState({ joinRequestNotifications: false })
    expect(await alertFor(env, anna)).toEqual({ quiet: true })

    anna.engine.setBuddyAlert(levi.inboxId, 'joinRequests', true)
    expect(await alertFor(env, anna)).toMatchObject({
      title: 'Levi would like to join you',
    })
  })

  it('names the badges a buddy earned, and stays quiet with Badge Alerts off', async () => {
    const { env, levi, anna } = await duo()
    env.advance(65 * 1000)
    await levi.engine.announceBadges(['yearRound.2'])
    expect(await alertFor(env, anna)).toEqual({
      title: 'Levi earned a badge',
      body: 'Year Round, Silver',
    })

    env.advance(25 * 60 * 60 * 1000)
    await levi.engine.announceBadges(['monthsShared.1', 'returnVisits.3'])
    expect(await alertFor(env, anna)).toEqual({
      title: 'Levi earned new badges',
      body: 'Return Visits, Gold · Sharing the Good News, Bronze',
    })

    anna.store.setState({ badgeNotifications: false })
    expect(await alertFor(env, anna)).toEqual({ quiet: true })
    anna.engine.setBuddyAlert(levi.inboxId, 'badges', true)
    expect(await alertFor(env, anna)).toMatchObject({
      title: 'Levi earned new badges',
    })
    anna.store.setState({ badgeNotifications: true })
    anna.engine.setBuddyAlert(levi.inboxId, 'badges', false)
    expect(await alertFor(env, anna)).toEqual({ quiet: true })
  })

  it('says which badge a buddy reacted to, with the emoji', async () => {
    const { env, levi, anna } = await duo()
    anna.profile.badges = [{ c: 'yearRound', l: 3 }]
    await anna.engine.publishCards()
    await levi.engine.sync()
    env.advance(65 * 1000)
    await levi.engine.reactToBadge(
      anna.inboxId,
      { c: 'yearRound', l: 3 },
      'fire'
    )

    expect(lastMarker(env, anna).kind).toBe('badge.reaction')
    expect(await alertFor(env, anna)).toEqual({
      title: 'Levi reacted 🔥 to your badge',
      body: 'Year Round, Gold',
    })
  })

  it('fetches an event that was too big for the push, by its seq', async () => {
    const { env, levi, anna } = await duo()
    levi.setShares([planSpec([anna.inboxId])])
    await levi.engine.publishShares()
    const { kind, seq } = lastMarker(env, anna)

    expect(await alertFor(env, anna, { kind, seq })).toEqual({
      title: 'Levi invited you to a Plan',
      body: 'Sat, Sep 26 · 10:00 AM',
    })
  })

  it('names an alert whose push carries only its seq, and says its kind', async () => {
    const { env, levi, anna } = await duo()
    levi.setShares([planSpec([anna.inboxId])])
    await levi.engine.publishShares()
    const { seq } = lastMarker(env, anna)

    const outcome = await anna.engine.describePush({ seq })
    expect(outcome.kind).toBe('plan.invite')
    expect(outcome.invitationEventId).toBe(lastMarker(env, anna).eventId)
    expect('alert' in outcome && buddyAlertText(outcome.alert)).toEqual({
      title: 'Levi invited you to a Plan',
      body: 'Sat, Sep 26 · 10:00 AM',
    })
  })

  it('keeps the template when the event is missing, foreign, or tampered with', async () => {
    const { env, levi, anna } = await duo()
    levi.setShares([planSpec([anna.inboxId])])
    await levi.engine.publishShares()
    const marker = lastMarker(env, anna)

    expect(await levi.engine.describePush(marker)).toEqual({
      failed: 'unknownSender',
      kind: 'plan.invite',
    })
    const bytes = fromB64u(marker.blob!)
    bytes[bytes.length - 1] ^= 1
    expect(
      await anna.engine.describePush({ ...marker, blob: toB64u(bytes) })
    ).toEqual({ failed: 'unknownSender', kind: 'plan.invite' })
    expect(
      await anna.engine.describePush({ kind: marker.kind, seq: 9_999 })
    ).toEqual({ failed: 'noEvent' })
    expect(
      await anna.engine.describePush({ ...marker, kind: 'plan.joined' })
    ).toEqual({ failed: 'unknownKind', kind: 'plan.joined' })

    const stranger = env.user('Stranger')
    expect(await stranger.engine.describePush(marker)).toEqual({
      failed: 'noContext',
    })
  })

  it('validates contact transfer and follow-up proposal replies and quiets cancelled transfers', async () => {
    const { levi } = await duo()
    const context = levi.engine.alertContext()!
    const annaInLevi = context.buddies[0]
    const relayId = 'AAAAAAAAAAAAAAAAAAAAAA'
    let n = 0
    const sealed = (kind: string, body: unknown) => {
      const idx = n++
      const eventId = `AAAAAAAAAAAAAAAAAAAA${String(idx).padStart(2, '0')}`
      return {
        eventId,
        kind,
        blob: seal(
          fromB64u(annaInLevi.key),
          utf8(typeof body === 'string' ? body : JSON.stringify(body)),
          aad.event(context.inboxId, annaInLevi.slot, eventId),
          new Uint8Array(12).fill(idx)
        ),
      }
    }

    expect(
      describeBuddyEvent(
        context,
        sealed('contact.transfer.reply', {
          v: 1,
          spaceId: relayId,
          transferId: relayId,
          status: 'accepted',
          rev: 1,
        })
      )
    ).toEqual({
      alert: { type: 'contactTransferReply', name: 'Anna', accepted: true },
    })

    expect(
      describeBuddyEvent(
        context,
        sealed('contact.transfer.reply', {
          v: 1,
          spaceId: relayId,
          transferId: relayId,
          status: 'declined',
          rev: 1,
        })
      )
    ).toEqual({
      alert: { type: 'contactTransferReply', name: 'Anna', accepted: false },
    })

    expect(
      describeBuddyEvent(
        context,
        sealed('contact.transfer.reply', {
          v: 1,
          spaceId: relayId,
          transferId: relayId,
          status: 'cancelled',
          rev: 1,
        })
      )
    ).toEqual({ quiet: true })

    expect(
      describeBuddyEvent(context, sealed('contact.transfer.reply', '{'))
    ).toEqual({ failed: 'unreadable' })
    expect(
      describeBuddyEvent(
        context,
        sealed('contact.transfer.reply', { v: 1, status: 'declined' })
      )
    ).toEqual({ failed: 'unreadable' })

    expect(
      describeBuddyEvent(
        context,
        sealed('followup.propose.reply', {
          v: 1,
          shareId: relayId,
          proposalId: 'prop-1',
          decision: 'accepted',
          createdAt: 1,
        })
      )
    ).toEqual({
      alert: { type: 'followUpProposalReply', name: 'Anna', accepted: true },
    })

    expect(
      describeBuddyEvent(
        context,
        sealed('followup.propose.reply', {
          v: 1,
          shareId: relayId,
          proposalId: 'prop-1',
          decision: 'declined',
          createdAt: 1,
        })
      )
    ).toEqual({
      alert: { type: 'followUpProposalReply', name: 'Anna', accepted: false },
    })

    expect(
      describeBuddyEvent(context, sealed('followup.propose.reply', '{'))
    ).toEqual({ failed: 'unreadable' })
    expect(
      describeBuddyEvent(
        context,
        sealed('followup.propose.reply', { v: 1, decision: 'declined' })
      )
    ).toEqual({ failed: 'unreadable' })
  })
})

describe('Buddies push markers', () => {
  const eventId = 'AAAAAAAAAAAAAAAAAAAAAA'

  it('reads the marker from iOS payloads and Android data', () => {
    const ww = { kind: 'plan.invite', seq: 4, eventId, blob: 'AQAB' }
    expect(pushMarkerOf({ ww })).toEqual(ww)
    expect(pushMarkerOf({ dataString: JSON.stringify({ ww }) })).toEqual(ww)
    expect(pushMarkerOf({ dataString: '{' })).toBeNull()
    expect(pushMarkerOf({ reminder: {} })).toBeNull()
    expect(pushMarkerOf(undefined)).toBeNull()
  })

  it('drops what it cannot use, keeping the kind or seq', () => {
    expect(parsePushMarker({ kind: 'plan.invite' })).toEqual({
      kind: 'plan.invite',
    })
    expect(
      parsePushMarker({ kind: 'k', seq: 1.5, eventId: 'short', blob: 'AQAB' })
    ).toEqual({ kind: 'k' })
    expect(parsePushMarker({ kind: 'k', eventId, blob: 'not b64u!' })).toEqual({
      kind: 'k',
    })
    expect(parsePushMarker({ seq: 1 })).toEqual({ seq: 1 })
    expect(parsePushMarker({ seq: 1, passive: true })).toEqual({
      seq: 1,
      passive: true,
    })
    expect(parsePushMarker({ seq: 1, eventId, blob: 'AQAB' })).toEqual({
      seq: 1,
    })
    expect(parsePushMarker({ passive: true })).toBeNull()
    expect(parsePushMarker('ww')).toBeNull()
  })
})

describe('BuddyAlertContext serialization and validation', () => {
  const bytes = (length: number, start: number) =>
    Uint8Array.from({ length }, (_, index) => (start + index) & 0xff)

  const legacyContext = (): LegacyBuddyAlertContext => ({
    v: 1,
    inboxId: toB64u(bytes(16, 0x10)),
    ownerSeed: toB64u(bytes(32, 0x20)),
    buddies: [
      {
        slot: toB64u(bytes(16, 0x30)),
        key: toB64u(bytes(32, 0x40)),
        name: 'Anna',
        shares: {
          [toB64u(bytes(16, 0x45))]: { t: 'plan', d: '2026-10-10', s: 600 },
        },
      },
    ],
    invites: [
      {
        id: toB64u(bytes(16, 0x50)),
        key: toB64u(bytes(32, 0x60)),
      },
    ],
    myShares: {
      [toB64u(bytes(16, 0x55))]: { t: 'followUp', d: '2026-10-11' },
    },
    badgeAlerts: true,
    joinAlerts: true,
    catalog: { order: ['yearRound'], oneTime: ['firstBuddy'] },
  })

  const v2Context = (): V2BuddyAlertContext => ({
    ...legacyContext(),
    protocolVersion: 2,
    accountId: toB64u(bytes(16, 0x70)),
    keyEpoch: 0,
    keyGeneration: 1,
    ownerSeed: toB64u(bytes(32, 0x80)),
  })

  it('validates and round-trips legacy v1 and dormant v2 contexts', () => {
    const legacyJson = serializeBuddyAlertContext(legacyContext(), {
      relay: 'https://relay.example',
      display: { language: 'en-us', dayFirst: false, clock24: false },
    })
    expect(legacyJson).not.toBeNull()
    const parsedLegacy = parseBuddyAlertContextJson(legacyJson!)
    expect(parsedLegacy).toEqual({
      ok: true,
      context: {
        ...legacyContext(),
        relay: 'https://relay.example',
        display: { language: 'en-us', dayFirst: false, clock24: false },
      },
    })
    expect('protocolVersion' in JSON.parse(legacyJson!)).toBe(false)

    const v2Json = serializeBuddyAlertContext(v2Context(), {
      relay: 'https://relay.example',
      display: { language: 'en-us', dayFirst: true, clock24: true },
    })
    expect(v2Json).not.toBeNull()
    expect(parseBuddyAlertContextJson(v2Json!)).toEqual({
      ok: true,
      context: {
        ...v2Context(),
        relay: 'https://relay.example',
        display: { language: 'en-us', dayFirst: true, clock24: true },
      },
    })
  })

  it('accepts safe integer boundaries for keyEpoch and keyGeneration', () => {
    const maxV2: V2BuddyAlertContext = {
      ...v2Context(),
      keyEpoch: Number.MAX_SAFE_INTEGER,
      keyGeneration: Number.MAX_SAFE_INTEGER,
    }
    expect(validateBuddyAlertContext(maxV2)).toEqual({
      ok: true,
      context: maxV2,
    })
  })

  it('fails closed on unknown version, unknown protocolVersion, and ambiguous fields', () => {
    for (const badV of [0, 2, '1', true, null, undefined]) {
      expect(
        validateBuddyAlertContext({ ...legacyContext(), v: badV })
      ).toEqual({ ok: false, reason: 'unsupported_version' })
    }

    for (const badPv of [0, 1, 3, '2', true, 2.5, null]) {
      expect(
        validateBuddyAlertContext({ ...v2Context(), protocolVersion: badPv })
      ).toEqual({ ok: false, reason: 'unsupported_protocol_version' })
    }

    for (const field of ['accountId', 'keyEpoch', 'keyGeneration'] as const) {
      expect(
        validateBuddyAlertContext({
          ...legacyContext(),
          [field]: field === 'accountId' ? toB64u(bytes(16, 0x70)) : 1,
        })
      ).toEqual({ ok: false, reason: 'ambiguous_context' })
      expect(
        validateBuddyAlertContext({ ...legacyContext(), [field]: null })
      ).toEqual({ ok: false, reason: 'ambiguous_context' })
    }
  })

  it('fails closed on missing or out-of-bounds v2 fields and non-canonical base64url', () => {
    const withoutAccountId = (({ accountId: _a, ...rest }) => rest)(v2Context())
    expect(validateBuddyAlertContext(withoutAccountId)).toEqual({
      ok: false,
      reason: 'invalid_account_id',
    })

    for (const badEpoch of [-1, Number.MAX_SAFE_INTEGER + 1, 1.5, '0', null]) {
      expect(
        validateBuddyAlertContext({ ...v2Context(), keyEpoch: badEpoch })
      ).toEqual({ ok: false, reason: 'invalid_key_epoch' })
    }

    for (const badGen of [0, -1, Number.MAX_SAFE_INTEGER + 1, 1.5, '1', null]) {
      expect(
        validateBuddyAlertContext({ ...v2Context(), keyGeneration: badGen })
      ).toEqual({ ok: false, reason: 'invalid_key_generation' })
    }

    const nonCanonical16 = `${'A'.repeat(21)}B`
    const nonCanonical32 = `${'A'.repeat(42)}B`
    expect(
      validateBuddyAlertContext({ ...v2Context(), accountId: nonCanonical16 })
    ).toEqual({ ok: false, reason: 'invalid_account_id' })
    expect(
      validateBuddyAlertContext({ ...v2Context(), inboxId: nonCanonical16 })
    ).toEqual({ ok: false, reason: 'invalid_inbox_id' })
    expect(
      validateBuddyAlertContext({ ...v2Context(), ownerSeed: nonCanonical32 })
    ).toEqual({ ok: false, reason: 'invalid_owner_seed' })
  })

  it('rejects forbidden account/root key fields, unknown keys, and duplicate top-level JSON keys', () => {
    for (const forbidden of [
      'rootSeed',
      'accountKey',
      'accountSeed',
      'accountPrivateKey',
      'privateKey',
      'signingKey',
      'publicKey',
      'proof',
      'signature',
      'unexpectedKey',
    ]) {
      const leaked = { ...v2Context(), [forbidden]: toB64u(bytes(32, 0x99)) }
      expect(validateBuddyAlertContext(leaked)).toEqual({
        ok: false,
        reason: 'unknown_key',
      })
      expect(serializeBuddyAlertContext(leaked)).toBeNull()
    }

    expect(
      serializeBuddyAlertContext(v2Context(), {
        relay: 'https://relay.example',
        ...({ rootSeed: toB64u(bytes(32, 0x99)) } as Record<string, unknown>),
      })
    ).toBeNull()

    const ctx = v2Context()
    const duplicateLiteral = `{"v":1,"protocolVersion":2,"protocolVersion":1,"accountId":"${ctx.accountId}","keyEpoch":0,"keyGeneration":1,"inboxId":"${ctx.inboxId}","ownerSeed":"${ctx.ownerSeed}","buddies":[],"invites":[],"myShares":{},"badgeAlerts":true,"joinAlerts":true,"catalog":{"order":[],"oneTime":[]}}`
    expect(parseBuddyAlertContextJson(duplicateLiteral)).toEqual({
      ok: false,
      reason: 'ambiguous_context',
    })

    const duplicateEscaped = `{"v":1,"protocolVersion":2,"\\u0070rotocolVersion":2,"accountId":"${ctx.accountId}","keyEpoch":0,"keyGeneration":1,"inboxId":"${ctx.inboxId}","ownerSeed":"${ctx.ownerSeed}","buddies":[],"invites":[],"myShares":{},"badgeAlerts":true,"joinAlerts":true,"catalog":{"order":[],"oneTime":[]}}`
    expect(parseBuddyAlertContextJson(duplicateEscaped)).toEqual({
      ok: false,
      reason: 'ambiguous_context',
    })
  })

  it('enforces the max encoded byte bound exactly', () => {
    const base = {
      ...v2Context(),
      buddies: [],
      invites: [],
      myShares: {},
      catalog: { order: [''], oneTime: [] },
    }
    const emptySerialized = serializeBuddyAlertContext(base)!
    const fillerNeeded =
      BUDDY_ALERT_CONTEXT_LIMITS.maxEncodedBytes - utf8(emptySerialized).length
    const exactMax = {
      ...base,
      catalog: { order: ['a'.repeat(fillerNeeded)], oneTime: [] },
    }
    const exactJson = serializeBuddyAlertContext(exactMax)
    expect(exactJson).not.toBeNull()
    expect(utf8(exactJson!).byteLength).toBe(
      BUDDY_ALERT_CONTEXT_LIMITS.maxEncodedBytes
    )
    expect(parseBuddyAlertContextJson(exactJson!).ok).toBe(true)

    const oversized = {
      ...base,
      catalog: { order: ['a'.repeat(fillerNeeded + 1)], oneTime: [] },
    }
    expect(validateBuddyAlertContext(oversized)).toEqual({
      ok: false,
      reason: 'context_too_large',
    })
    expect(serializeBuddyAlertContext(oversized)).toBeNull()
    expect(
      parseBuddyAlertContextJson(
        `${exactJson!.slice(0, -15)}a${exactJson!.slice(-15)}`
      )
    ).toEqual({
      ok: false,
      reason: 'context_too_large',
    })
  })
})
