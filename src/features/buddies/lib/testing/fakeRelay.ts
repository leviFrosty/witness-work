import {
  concatBytes,
  fromB64u,
  fromUtf8,
  toB64u,
  utf8,
} from '@/features/buddies/lib/bytes'
import { ed25519Verify, sha256 } from '@/features/buddies/lib/crypto'

type StoredEvent = {
  eventId: string
  slotId: string
  kind: string
  blob: string
  seq: number
  createdAt: number
}

type DeviceRegistration = {
  inboxId: string
  deviceId: string
  templates: Record<string, unknown>
  [key: string]: unknown
}

type OpPayloads = {
  'invite/fetch': { inviteId: string }
  'invite/claim': { inviteId: string; claimSecret: string; blob: string }
  'blob/get': { inboxId: string; blobId: string; token: string }
  'inbox/register': {
    inboxId: string
    ownerPub: string
    account?: { accountId: string; signature: string }
  }
  'inbox/successor': { inboxId: string }
  'inbox/delete': { inboxId: string; successor?: string }
  'card/put': { inboxId: string; slotId: string; blob: string }
  'event/put': {
    inboxId: string
    slotId: string
    eventId: string
    kind: string
    blob: string
    push?: boolean
  }
  'slot/leave': { inboxId: string; slotId: string }
  'slot/seal': { inboxId: string; slotId: string }
  'inbox/sync': { inboxId: string; since: number }
  'blob/delete': { inboxId: string; blobIds: string[] }
  'device/register': DeviceRegistration
  'device/unregister': { inboxId: string; deviceId: string }
  'slot/add': { inboxId: string; slotId: string; writerPub: string }
  'slot/remove': { inboxId: string; slotId: string }
  'roster/put': { inboxId: string; blob: string }
  'invite/create': {
    inboxId: string
    inviteId: string
    claimVerifier: string
    blob: string
    expiresAt: number
  }
  'invite/delete': { inboxId: string; inviteId: string }
}

type Inbox = {
  ownerPub: string
  seq: number

  slots: Map<string, { writerPub: string; createdAt: number; sealed?: true }>
  cards: Map<string, { blob: string; seq: number; updatedAt: number }>
  events: StoredEvent[]
  devices: Map<string, DeviceRegistration>
  roster: { blob: string; seq: number } | null
  openInvites: Set<string>
}

type Invite = {
  inboxId: string
  claimVerifier: string
  blob: string
  expiresAt: number
  status: 'open' | 'claimed'
  badClaims: number
}

const SUCCESSOR_TTL_MS = 90 * 24 * 60 * 60 * 1000

export const FAKE_RELAY_LIMITS = { openInvites: 50, slotsPlusOpenInvites: 50 }

export function createFakeRelay(
  now: () => number,
  limits: typeof FAKE_RELAY_LIMITS = FAKE_RELAY_LIMITS
) {
  const inboxes = new Map<string, Inbox>()
  const invites = new Map<string, Invite>()
  const pushes: { inboxId: string; kind: string }[] = []

  const markers: {
    inboxId: string
    marker: { kind: string; seq: number; eventId: string; blob: string }
  }[] = []

  const alerts: { inboxId: string; deviceId: string; kind: string }[] = []

  const writes = new Map<string, number[]>()

  const blobs = new Map<
    string,
    { data: Uint8Array; tokenHash: string; expiresAt: number }
  >()

  const capabilities = { photos: true }

  const accounts = new Map<
    string,
    { accountPub: string; status: 'active' | 'suspended' }
  >()
  const inboxAccounts = new Map<string, string>()

  const inboxLinkKeys = new Map<string, string>()

  const successors = new Map<
    string,
    { successor: string; at: number; accountId: string }
  >()
  const replaced = (inboxId: string) => {
    const recorded = successors.get(inboxId)
    return recorded !== undefined && recorded.at + SUCCESSOR_TTL_MS > now()
  }

  const refusals = new Map<
    string,
    { status: number; error: string; reason?: string }
  >()

  const sessions = new Map<
    string,
    { accountId: string; refreshToken: string; expiresAt: number }
  >()
  const accessTokens = new Map<
    string,
    { accountId: string; sessionId: string }
  >()
  let issued = 0

  const requests: {
    op: string
    headers: Record<string, string>
    body: unknown
  }[] = []
  const suspended = (inboxId: string) => {
    const accountId = inboxAccounts.get(inboxId)
    return (
      accountId !== undefined && accounts.get(accountId)?.status === 'suspended'
    )
  }

  function withinWriteLimit(inboxId: string, slotId: string) {
    const key = `${inboxId}|${slotId}`
    const recent = (writes.get(key) ?? []).filter(
      (at) => at > now() - 60 * 60 * 1000
    )
    if (recent.length >= 60) return false
    writes.set(key, [...recent, now()])
    return true
  }

  const respond = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  const ok = (extra: Record<string, unknown> = {}) =>
    respond(200, { ok: true, ...extra })
  const fail = (status: number, error: string) => respond(status, { error })

  function deleteInvite(inviteId: string) {
    const invite = invites.get(inviteId)
    if (!invite) return
    invites.delete(inviteId)
    inboxes.get(invite.inboxId)?.openInvites.delete(inviteId)
  }

  function clearSlot(inbox: Inbox, slotId: string) {
    inbox.slots.delete(slotId)
    inbox.cards.delete(slotId)
    inbox.events = inbox.events.filter((event) => event.slotId !== slotId)
  }

  const currentLink = (inboxId: string, accountId: string | undefined) =>
    accountId !== undefined &&
    inboxAccounts.get(inboxId) === accountId &&
    inboxLinkKeys.get(inboxId) === accounts.get(accountId)?.accountPub

  function notOwner(inboxId: string, accountId: string) {
    const linked = inboxAccounts.get(inboxId)
    if (linked === undefined) return fail(409, 'not_linked')
    if (linked !== accountId) return fail(403, 'forbidden')
    return null
  }

  function putBlob(
    init: RequestInit | undefined,
    headers: Record<string, string>,
    accountId: string
  ) {
    if (!capabilities.photos) return fail(503, 'photos_disabled')
    if (headers['x-buddies-signature'] !== undefined)
      return fail(400, 'bad_request')
    const payload = JSON.parse(
      fromUtf8(fromB64u(headers['x-buddies-payload']))
    ) as {
      inboxId: string
      blobId: string
      bytes: number
      expiresAt: number
      readTokenHash: string
    }
    const inbox = inboxes.get(payload.inboxId)
    if (!inbox) return fail(404, 'not_found')
    const refused = notOwner(payload.inboxId, accountId)
    if (refused) return refused
    const data = init?.body as Uint8Array
    if (data.length > 1024 * 1024) return fail(413, 'too_large')

    if (
      payload.expiresAt <= now() ||
      payload.expiresAt > now() + 90 * 24 * 60 * 60 * 1000
    )
      return fail(400, 'bad_request')
    if (!inbox.slots.size) return fail(403, 'no_buddies')
    if (
      data.length !== payload.bytes ||
      toB64u(sha256(data)) !== payload.blobId
    )
      return fail(400, 'bad_request')
    const key = `${payload.inboxId}|${payload.blobId}`
    const existing = blobs.get(key)
    const expiresAt = Math.max(existing?.expiresAt ?? 0, payload.expiresAt)
    blobs.set(key, {
      data,
      tokenHash: existing?.tokenHash ?? payload.readTokenHash,
      expiresAt,
    })
    return ok({ expiresAt })
  }

  function openSession(accountPub: string) {
    let accountId = [...accounts].find(
      ([, account]) => account.accountPub === accountPub
    )?.[0]
    if (!accountId) {
      accountId = toB64u(
        sha256(utf8(`fake-account|${accountPub}|${issued++}`)).slice(0, 16)
      )
      accounts.set(accountId, { accountPub, status: 'active' })
    }
    const sessionId = `session-${issued++}`
    const session = {
      accountId,
      refreshToken: `refresh-${issued++}`,
      expiresAt: now() + 90 * 24 * 60 * 60 * 1000,
    }
    sessions.set(sessionId, session)
    const accessToken = `access-${issued++}`
    accessTokens.set(accessToken, { accountId, sessionId })
    return {
      ok: true,
      accountId,
      status: accounts.get(accountId)!.status,
      sessionId,
      accessToken,
      accessExpiresAt: now() + 15 * 60 * 1000,
      refreshToken: session.refreshToken,
      sessionExpiresAt: session.expiresAt,
    }
  }

  function sessionRoute(path: string, init: RequestInit | undefined) {
    if (path === 'sessions') {
      const body = JSON.parse(String(init?.body)) as {
        payload: string
        signature: string
      }
      const bytes = fromB64u(body.payload)
      const { accountPub } = JSON.parse(fromUtf8(bytes)) as {
        accountPub: string
      }
      const signed = ed25519Verify(
        fromB64u(body.signature),
        concatBytes(utf8('ww-account/v1\nsession/open\n'), bytes),
        fromB64u(accountPub)
      )
      if (!signed) return fail(401, 'bad_signature')
      return respond(201, openSession(accountPub))
    }
    if (path === 'sessions/refresh') {
      const { refreshToken } = JSON.parse(String(init?.body)) as {
        refreshToken: string
      }
      const found = [...sessions].find(
        ([, session]) => session.refreshToken === refreshToken
      )
      if (!found || found[1].expiresAt <= now())
        return fail(401, 'unauthorized')
      const [sessionId, session] = found
      session.refreshToken = `refresh-${issued++}`
      const accessToken = `access-${issued++}`
      accessTokens.set(accessToken, { accountId: session.accountId, sessionId })
      return ok({
        accessToken,
        accessExpiresAt: now() + 15 * 60 * 1000,
        refreshToken: session.refreshToken,
        sessionExpiresAt: session.expiresAt,
      })
    }
    if (path === 'sessions/current') {
      const caller = callerOf(headersOf(init))
      if (caller instanceof Response) return caller
      sessions.delete(caller.sessionId)
      for (const [token, access] of accessTokens)
        if (access.sessionId === caller.sessionId) accessTokens.delete(token)
      return ok()
    }
    return fail(404, 'not_found')
  }

  const headersOf = (init: RequestInit | undefined) =>
    Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(
        ([name, value]) => [name.toLowerCase(), value]
      )
    )

  function callerOf(headers: Record<string, string>) {
    const authorization = headers.authorization

    if (!authorization?.startsWith('Bearer '))
      return fail(426, 'upgrade_required')
    return (
      accessTokens.get(authorization.slice('Bearer '.length)) ??
      fail(401, 'unauthorized')
    )
  }

  async function fetchImpl(url: string | URL | Request, init?: RequestInit) {
    if (String(url).includes('/accounts/v1/'))
      return sessionRoute(String(url).split('/accounts/v1/')[1], init)
    const op = String(url).split('/buddies/v1/')[1]
    const headers = headersOf(init)
    requests.push({
      op,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    })
    const caller = callerOf(headers)
    if (caller instanceof Response) return caller
    const refusal = refusals.get(op)
    if (refusal)
      return respond(refusal.status, {
        error: refusal.error,
        ...(refusal.reason ? { reason: refusal.reason } : {}),
      })
    const { accountId } = caller
    if (op === 'blob/put') return putBlob(init, headers, accountId)
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>

    const bytes =
      typeof body.payload === 'string' ? fromB64u(body.payload) : null
    const enveloped = bytes !== null

    const rawPayload: unknown = bytes ? JSON.parse(fromUtf8(bytes)) : body
    const payloadFor = <K extends keyof OpPayloads>(): OpPayloads[K] =>
      rawPayload as OpPayloads[K]
    const signedBy = (publicKey: string) =>
      bytes !== null &&
      typeof body.signature === 'string' &&
      ed25519Verify(
        fromB64u(body.signature),
        concatBytes(utf8(`ww-buddies/v1\n${op}\n`), bytes),
        fromB64u(publicKey)
      )

    if (
      ['card/put', 'event/put', 'invite/claim'].includes(op) &&
      accounts.get(accountId)?.status === 'suspended'
    )
      return fail(403, 'suspended')

    if (op === 'invite/fetch' || op === 'invite/claim') {
      const { inviteId } = payloadFor<'invite/fetch'>()
      const invite = invites.get(inviteId)
      if (!invite || invite.expiresAt <= now()) return fail(404, 'not_found')
      if (op === 'invite/fetch')
        return ok({
          blob: invite.blob,
          expiresAt: invite.expiresAt,
          status: invite.status,
        })
      const payload = payloadFor<'invite/claim'>()
      if (invite.status === 'claimed') return fail(409, 'conflict')
      if (
        toB64u(sha256(fromB64u(payload.claimSecret))) !== invite.claimVerifier
      ) {
        invite.badClaims += 1
        if (invite.badClaims >= 5) deleteInvite(payload.inviteId)
        return fail(401, 'bad_signature')
      }
      invite.status = 'claimed'

      inboxes.get(invite.inboxId)?.openInvites.delete(payload.inviteId)
      const creator = inboxes.get(invite.inboxId)!
      creator.seq += 1
      creator.events.push({
        eventId: payload.inviteId,
        slotId: '',
        kind: 'invite.claimed',
        blob: payload.blob,
        seq: creator.seq,
        createdAt: now(),
      })
      pushes.push({ inboxId: invite.inboxId, kind: 'invite.claimed' })
      markers.push({
        inboxId: invite.inboxId,
        marker: {
          kind: 'invite.claimed',
          seq: creator.seq,
          eventId: payload.inviteId,
          blob: payload.blob,
        },
      })
      return ok()
    }

    if (op === 'blob/get') {
      if (!capabilities.photos) return fail(503, 'photos_disabled')
      const payload = payloadFor<'blob/get'>()
      const blob = blobs.get(`${payload.inboxId}|${payload.blobId}`)
      if (
        !blob ||
        blob.expiresAt <= now() ||
        toB64u(sha256(fromB64u(payload.token))) !== blob.tokenHash
      )
        return fail(404, 'not_found')
      return new Response(blob.data as BodyInit, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
      })
    }

    if (op === 'inbox/register') {
      const payload = payloadFor<'inbox/register'>()
      if (!signedBy(payload.ownerPub)) return fail(401, 'bad_signature')

      if (replaced(payload.inboxId)) return fail(409, 'conflict')
      if (suspended(payload.inboxId)) return fail(403, 'suspended')

      const proof = payload.account
      if (!proof) return fail(400, 'bad_request')
      if (proof.accountId !== accountId) return fail(403, 'forbidden')
      const account = accounts.get(proof.accountId)
      if (!account) return fail(404, 'unknown_account')
      const linkSigned = ed25519Verify(
        fromB64u(proof.signature),
        utf8(
          `ww-account/v1\ninbox/link\n${proof.accountId}\n${payload.inboxId}\n${payload.ownerPub}`
        ),
        fromB64u(account.accountPub)
      )
      if (!linkSigned) return fail(401, 'bad_signature')
      const linked = inboxAccounts.get(payload.inboxId)
      if (linked && linked !== proof.accountId) return fail(409, 'conflict')
      if (account.status === 'suspended') return fail(403, 'suspended')
      const existing = inboxes.get(payload.inboxId)
      if (existing && existing.ownerPub !== payload.ownerPub)
        return fail(409, 'conflict')
      inboxAccounts.set(payload.inboxId, proof.accountId)
      inboxLinkKeys.set(payload.inboxId, account.accountPub)
      if (!existing)
        inboxes.set(payload.inboxId, {
          ownerPub: payload.ownerPub,
          seq: 0,
          slots: new Map(),
          cards: new Map(),
          events: [],
          devices: new Map(),
          roster: null,
          openInvites: new Set(),
        })
      return ok({ accountId: proof.accountId })
    }

    if (op === 'inbox/successor') {
      const payload = payloadFor<'inbox/successor'>()
      const recorded = successors.get(payload.inboxId)
      return ok({
        successor:
          recorded &&
          replaced(payload.inboxId) &&
          accounts.get(recorded.accountId)?.status !== 'suspended' &&
          currentLink(recorded.successor, recorded.accountId)
            ? recorded.successor
            : null,
      })
    }

    const { inboxId } = rawPayload as { inboxId: string }

    if (op === 'inbox/delete') {
      const payload = payloadFor<'inbox/delete'>()
      if (
        payload.successor !== undefined &&
        !inboxes.has(payload.inboxId) &&
        successors.get(payload.inboxId)?.successor === payload.successor
      )
        return ok()
    }

    const inbox = inboxes.get(inboxId)
    if (!inbox) return op === 'slot/leave' ? ok() : fail(404, 'not_found')

    if (
      op === 'card/put' ||
      op === 'event/put' ||
      op === 'slot/leave' ||
      op === 'slot/seal'
    ) {
      const { slotId } = payloadFor<'slot/leave'>()
      const slot = inbox.slots.get(slotId)
      if (!slot) return op === 'slot/leave' ? ok() : fail(410, 'gone')
      if (!signedBy(slot.writerPub)) return fail(401, 'bad_signature')
      if (op === 'slot/seal') {
        slot.sealed = true
        return ok()
      }
      if (op === 'slot/leave') {
        if (slot.sealed) {
          inbox.slots.delete(slotId)
          inbox.cards.delete(slotId)
        } else clearSlot(inbox, slotId)
        return ok()
      }

      if (slot.sealed) return fail(403, 'sealed')
      if (op === 'card/put') {
        const payload = payloadFor<'card/put'>()
        if (fromB64u(payload.blob).length > 16 * 1024)
          return fail(400, 'bad_request')
        if (!withinWriteLimit(payload.inboxId, payload.slotId))
          return fail(429, 'rate_limited')
        inbox.seq += 1
        inbox.cards.set(payload.slotId, {
          blob: payload.blob,
          seq: inbox.seq,
          updatedAt: now(),
        })
        return ok({ seq: inbox.seq })
      }
      const payload = payloadFor<'event/put'>()
      const duplicate = inbox.events.find((e) => e.eventId === payload.eventId)
      if (duplicate) return ok({ seq: duplicate.seq })
      if (fromB64u(payload.blob).length > 8 * 1024)
        return fail(400, 'bad_request')
      if (!withinWriteLimit(payload.inboxId, payload.slotId))
        return fail(429, 'rate_limited')
      inbox.seq += 1
      inbox.events.push({
        eventId: payload.eventId,
        slotId: payload.slotId,
        kind: payload.kind,
        blob: payload.blob,
        seq: inbox.seq,
        createdAt: now(),
      })
      if (payload.push) {
        pushes.push({ inboxId: payload.inboxId, kind: payload.kind })
        markers.push({
          inboxId: payload.inboxId,
          marker: {
            kind: payload.kind,
            seq: inbox.seq,
            eventId: payload.eventId,
            blob: payload.blob,
          },
        })
        for (const [deviceId, device] of inbox.devices) {
          if (device.templates[payload.kind])
            alerts.push({
              inboxId: payload.inboxId,
              deviceId,
              kind: payload.kind,
            })
        }
      }
      return ok({ seq: inbox.seq })
    }

    if (enveloped) return fail(400, 'bad_request')

    if (
      op === 'inbox/delete' &&
      payloadFor<'inbox/delete'>().successor !== undefined &&
      inboxAccounts.get(inboxId) === undefined
    )
      return fail(403, 'forbidden')
    const refused = notOwner(inboxId, accountId)
    if (refused) return refused
    if (suspended(inboxId) && op !== 'inbox/delete' && op !== 'slot/remove')
      return fail(403, 'suspended')
    switch (op) {
      case 'inbox/sync': {
        const { since } = payloadFor<'inbox/sync'>()
        return ok({
          seq: inbox.seq,
          slots: [...inbox.slots].map(([slotId, slot]) => ({
            slotId,
            createdAt: slot.createdAt,
            ...(slot.sealed ? { sealed: true } : {}),
          })),
          cards: [...inbox.cards]
            .filter(([, card]) => card.seq > since)
            .map(([slotId, card]) => ({ slotId, ...card })),
          events: inbox.events.filter((event) => event.seq > since),
          roster:
            inbox.roster && inbox.roster.seq > since ? inbox.roster : null,
          capabilities: { ...capabilities },
        })
      }
      case 'blob/delete': {
        const payload = payloadFor<'blob/delete'>()
        for (const blobId of payload.blobIds)
          blobs.delete(`${payload.inboxId}|${blobId}`)
        return ok()
      }
      case 'inbox/delete': {
        const payload = payloadFor<'inbox/delete'>()
        if (payload.successor !== undefined) {
          if (accounts.get(accountId)?.status === 'suspended')
            return fail(403, 'suspended')
          if (
            !currentLink(payload.successor, accountId) ||
            !inboxes.has(payload.successor) ||
            successors.has(payload.successor)
          )
            return fail(409, 'conflict')
          successors.set(payload.inboxId, {
            successor: payload.successor,
            at: now(),
            accountId,
          })
        }
        for (const inviteId of inbox.openInvites) invites.delete(inviteId)
        inboxes.delete(payload.inboxId)
        return ok()
      }
      case 'device/register': {
        const payload = payloadFor<'device/register'>()
        inbox.devices.set(payload.deviceId, payload)
        return ok()
      }
      case 'device/unregister': {
        const payload = payloadFor<'device/unregister'>()
        inbox.devices.delete(payload.deviceId)
        return ok()
      }
      case 'slot/add': {
        const payload = payloadFor<'slot/add'>()
        if (
          !inbox.slots.has(payload.slotId) &&
          inbox.slots.size + inbox.openInvites.size >=
            limits.slotsPlusOpenInvites
        )
          return fail(429, 'limit')
        inbox.slots.set(payload.slotId, {
          writerPub: payload.writerPub,
          createdAt: now(),
        })
        return ok()
      }
      case 'slot/remove': {
        const payload = payloadFor<'slot/remove'>()
        clearSlot(inbox, payload.slotId)
        return ok()
      }
      case 'roster/put': {
        const payload = payloadFor<'roster/put'>()
        inbox.seq += 1
        inbox.roster = { blob: payload.blob, seq: inbox.seq }
        return ok({ seq: inbox.seq })
      }
      case 'invite/create': {
        const payload = payloadFor<'invite/create'>()
        if (
          inbox.openInvites.size >= limits.openInvites ||
          inbox.slots.size + inbox.openInvites.size >=
            limits.slotsPlusOpenInvites
        )
          return fail(429, 'limit')
        invites.set(payload.inviteId, {
          inboxId: payload.inboxId,
          claimVerifier: payload.claimVerifier,
          blob: payload.blob,
          expiresAt: payload.expiresAt,
          status: 'open',
          badClaims: 0,
        })
        inbox.openInvites.add(payload.inviteId)
        return ok()
      }
      case 'invite/delete': {
        const payload = payloadFor<'invite/delete'>()
        if (invites.get(payload.inviteId)?.inboxId === payload.inboxId)
          deleteInvite(payload.inviteId)
        return ok()
      }
      default:
        return fail(400, 'bad_request')
    }
  }

  return {
    fetchImpl,
    inboxes,
    invites,
    pushes,
    markers,
    alerts,
    blobs,
    capabilities,
    accounts,
    inboxAccounts,
    successors,
    refusals,
    sessions,
    requests,

    expireAccessTokens: () => accessTokens.clear(),

    acceptsToken: (accessToken: string) => accessTokens.has(accessToken),
  }
}
