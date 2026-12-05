import { randomBytes as nodeRandomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { sha256 } from '@noble/hashes/sha2.js'
import { fromB64u, toB64u } from '@/lib/bytes'
import {
  createGuestSpacesClient,
  createSpacesClient,
  isSpaceError,
  SpaceError,
  type SpacesClient,
} from '@/lib/sharedSpaces/client'
import {
  deriveSpaceMember,
  memberOwnsKey,
  memberTag,
  unwrapSpaceKey,
} from '@/lib/sharedSpaces/crypto'
import {
  deriveLinkCredentials,
  deriveLinkSecret,
  deriveScopeKey,
  scopeIdForStreet,
} from '@/lib/sharedSpaces/scopes'
import { sealRecordWithKey } from '@/lib/sharedSpaces/records'
import { memoryKeyChangeRecordStore } from '@/lib/accountKey/keyChangeRecord'
import { accountPubOf } from '@/lib/serverAccount/keys'
import { createKeyChangeEngine } from '@/app/account/keyChange/engine'
import { createSpacesMigrateStep } from '@/app/account/keyChange/spacesMigrate'
import { createHeadlessMember } from '@/app/sharedCars/testing/headlessMember'
import {
  doorId,
  OAK,
  sampleTerritory,
  territoryPerson,
} from '@/app/territories/testing/territoryPeople'
import { createFakeSpacesServer } from '@/lib/sharedSpaces/testing/fakeSpacesServer'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)

const random = (length: number) => new Uint8Array(nodeRandomBytes(length))
const hashB64u = (b64u: string) => toB64u(sha256(fromB64u(b64u)))
const TEST_URL = 'https://spaces-rotate.test'

type RotatableSpace = {
  spaceId: string
  mode: 'scoped' | null
  ownerId: string
  epoch: number
  seq: number
  rekeyNeeded: boolean
  members: Map<
    string,
    {
      memberId: string
      dhPub: string
      tokenHash: string
      wrap: string
      joinedAt: number
      scopes: string[] | null
      invitedBy: string | null
    }
  >
  invites: Map<
    string,
    {
      inviteId: string
      invitedBy: string
      joinVerifier: string
      expiresAt: number
      scopes: string[] | null
      handoff: boolean
      joinedMemberId: string | null
    }
  >
  holders: Map<
    string,
    {
      scopeId: string
      memberId: string | null
      inviteId: string | null
      since: number
    }
  >
  links: Map<
    string,
    {
      linkId: string
      createdBy: string
      verifier: string
      scopes: string[]
      createdAt: number
      expiresAt: number
      endedAt: number | null
    }
  >
  records: Map<
    string,
    {
      recordId: string
      epoch: number
      stamp: number
      deleted: boolean
      blob: string
      seq: number
    }
  >
}

function createRotatableSpacesServer(now: () => number) {
  const spaces = new Map<string, RotatableSpace>()
  const deleted = new Set<string>()
  let dropNextRotateResponse = false

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })

  const fail = (
    status: number,
    code: string,
    extras: Record<string, unknown> = {}
  ) => json(status, { ok: false, error: code, code, ...extras })

  const authMember = (body: Record<string, unknown>) => {
    const spaceId = String(body.spaceId ?? '')
    if (deleted.has(spaceId))
      return { error: fail(410, 'gone', { reason: 'deleted' }) }
    const space = spaces.get(spaceId)
    if (!space) return { error: fail(410, 'gone') }
    const member = space.members.get(String(body.memberId ?? ''))
    if (!member) return { error: fail(410, 'gone') }
    if (hashB64u(String(body.token ?? '')) !== member.tokenHash)
      return { error: fail(403, 'forbidden') }
    return { space, member }
  }

  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit
  ) => {
    const url = new URL(String(input))
    const op = url.pathname.replace(/^\/spaces\/v1\//, '')
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >

    if (op === 'create') {
      const spaceId = String(body.spaceId)
      const memberId = String(body.memberId)
      const dhPub = String(body.dhPub)
      if (!memberOwnsKey(spaceId, memberId, dhPub))
        return fail(400, 'bad_request')
      if (spaces.has(spaceId)) return fail(409, 'conflict')
      const joinedAt = now()
      const space: RotatableSpace = {
        spaceId,
        mode: body.mode === 'scoped' ? 'scoped' : null,
        ownerId: memberId,
        epoch: 1,
        seq: 1,
        rekeyNeeded: false,
        members: new Map([
          [
            memberId,
            {
              memberId,
              dhPub,
              tokenHash: String(body.tokenHash),
              wrap: String(body.wrap),
              joinedAt,
              scopes: null,
              invitedBy: null,
            },
          ],
        ]),
        invites: new Map(),
        holders: new Map(),
        links: new Map(),
        records: new Map(),
      }
      spaces.set(spaceId, space)
      return json(200, { ok: true, seq: 1, joinedAt })
    }

    if (op === 'join') {
      const space = spaces.get(String(body.spaceId))
      if (!space) return fail(404, 'not_found')
      const invite = space.invites.get(String(body.inviteId))
      if (!invite || invite.joinedMemberId !== null)
        return fail(404, 'not_found')
      if (hashB64u(String(body.joinSecret)) !== invite.joinVerifier)
        return fail(403, 'forbidden')
      const memberId = String(body.memberId)
      const dhPub = String(body.dhPub)
      if (!memberOwnsKey(space.spaceId, memberId, dhPub))
        return fail(400, 'bad_request')
      const joinedAt = now()
      space.members.set(memberId, {
        memberId,
        dhPub,
        tokenHash: String(body.tokenHash),
        wrap: String(body.wrap),
        joinedAt,
        scopes: invite.scopes,
        invitedBy: space.mode === 'scoped' ? invite.invitedBy : null,
      })
      invite.joinedMemberId = memberId
      space.seq += 1
      return json(200, {
        ok: true,
        seq: space.seq,
        epoch: space.epoch,
        joinedAt,
      })
    }

    if (op === 'guest/sync' || op === 'guest/put') {
      const spaceId = String(body.spaceId)
      if (deleted.has(spaceId)) return fail(410, 'gone', { reason: 'ended' })
      const space = spaces.get(spaceId)
      const link = space?.links.get(String(body.linkId))
      if (
        !space ||
        space.mode !== 'scoped' ||
        !link ||
        hashB64u(String(body.linkToken)) !== link.verifier
      )
        return fail(404, 'not_found')
      if (link.endedAt !== null) return fail(410, 'gone', { reason: 'ended' })
      if (link.expiresAt <= now())
        return fail(410, 'gone', { reason: 'expired' })
      if (op === 'guest/sync') {
        const since = Number(body.since ?? 0)
        const records = [...space.records.values()]
          .filter(
            (r) =>
              r.seq > since &&
              (r.recordId === `g.${link.linkId}` ||
                link.scopes.some((s) => r.recordId.startsWith(`s.${s}`)))
          )
          .sort((a, b) => a.seq - b.seq)
        return json(200, {
          ok: true,
          seq: space.seq,
          epoch: space.epoch,
          expiresAt: link.expiresAt,
          records,
          more: false,
        })
      }
      const incoming = body.records as {
        recordId: string
        epoch: number
        stamp: number
        deleted?: boolean
        blob: string
      }[]
      if (incoming.some((r) => r.epoch !== space.epoch))
        return fail(409, 'stale_key')
      const results = incoming.map((r) => {
        space.seq += 1
        space.records.set(r.recordId, {
          recordId: r.recordId,
          epoch: r.epoch,
          stamp: r.stamp,
          deleted: r.deleted === true,
          blob: r.blob,
          seq: space.seq,
        })
        return { recordId: r.recordId, stored: true }
      })
      return json(200, { ok: true, seq: space.seq, results })
    }

    const auth = authMember(body)
    if ('error' in auth) return auth.error
    const { space, member } = auth

    if (op === 'sync') {
      const since = Number(body.since ?? 0)
      const records = [...space.records.values()]
        .filter((r) => r.seq > since)
        .sort((a, b) => a.seq - b.seq)
      const openInvites = [...space.invites.values()].filter(
        (i) => i.joinedMemberId === null && i.expiresAt > now()
      )
      const base = {
        ok: true,
        seq: space.seq,
        epoch: space.epoch,
        wrap: member.wrap,
        ownerId: space.ownerId,
        members: [...space.members.values()].map((m) => ({
          memberId: m.memberId,
          dhPub: m.dhPub,
          joinedAt: m.joinedAt,
          ...(space.mode === 'scoped' && {
            scopes: m.scopes,
            invitedBy: m.invitedBy,
          }),
        })),
        invites: openInvites.map((i) => ({
          inviteId: i.inviteId,
          invitedBy: i.invitedBy,
          expiresAt: i.expiresAt,
          ...(space.mode === 'scoped' && {
            scopes: i.scopes,
            handoff: i.handoff,
          }),
        })),
        rekeyNeeded: space.rekeyNeeded,
        records,
        more: false,
      }
      return json(
        200,
        space.mode === 'scoped'
          ? {
              ...base,
              mode: 'scoped',
              holders: [...space.holders.values()],
              links: [...space.links.values()].map((l) => ({
                linkId: l.linkId,
                createdBy: l.createdBy,
                scopes: l.scopes,
                createdAt: l.createdAt,
                expiresAt: l.expiresAt,
                endedAt: l.endedAt,
              })),
            }
          : base
      )
    }

    if (op === 'put') {
      const incoming = body.records as {
        recordId: string
        epoch: number
        stamp: number
        deleted?: boolean
        blob: string
      }[]
      if (incoming.some((r) => r.epoch !== space.epoch))
        return fail(409, 'stale_key')
      const results = incoming.map((r) => {
        space.seq += 1
        space.records.set(r.recordId, {
          recordId: r.recordId,
          epoch: r.epoch,
          stamp: r.stamp,
          deleted: r.deleted === true,
          blob: r.blob,
          seq: space.seq,
        })
        return { recordId: r.recordId, stored: true }
      })
      return json(200, { ok: true, seq: space.seq, results })
    }

    if (op === 'invite/create') {
      if (Number(body.epoch) !== space.epoch) return fail(409, 'stale_key')
      space.invites.set(String(body.inviteId), {
        inviteId: String(body.inviteId),
        invitedBy: member.memberId,
        joinVerifier: String(body.joinVerifier),
        expiresAt: Number(body.expiresAt),
        scopes: (body.scopes as string[] | undefined) ?? null,
        handoff: body.handoff === true,
        joinedMemberId: null,
      })
      space.seq += 1
      return json(200, { ok: true })
    }

    if (op === 'invite/delete') {
      space.invites.delete(String(body.inviteId))
      space.seq += 1
      return json(200, { ok: true })
    }

    if (op === 'link/create') {
      if (Number(body.epoch) !== space.epoch) return fail(409, 'stale_key')
      space.links.set(String(body.linkId), {
        linkId: String(body.linkId),
        createdBy: member.memberId,
        verifier: String(body.verifier),
        scopes: body.scopes as string[],
        createdAt: now(),
        expiresAt: Number(body.expiresAt),
        endedAt: null,
      })
      space.seq += 1
      return json(200, { ok: true, seq: space.seq })
    }

    if (op === 'member/rotate') {
      const newMemberId = String(body.newMemberId)
      const newDhPub = String(body.newDhPub)
      const newTokenHash = String(body.newTokenHash)
      const newWrap = String(body.newWrap)
      if (
        newMemberId === member.memberId ||
        !memberOwnsKey(space.spaceId, newMemberId, newDhPub)
      )
        return fail(400, 'bad_request')
      if (space.members.has(newMemberId)) return fail(409, 'conflict')

      const oldId = member.memberId
      space.members.delete(oldId)
      space.members.set(newMemberId, {
        ...member,
        memberId: newMemberId,
        dhPub: newDhPub,
        tokenHash: newTokenHash,
        wrap: newWrap,
      })
      if (space.ownerId === oldId) space.ownerId = newMemberId
      for (const other of space.members.values())
        if (other.invitedBy === oldId) other.invitedBy = newMemberId
      for (const [id, invite] of space.invites) {
        if (invite.joinedMemberId === null) space.invites.delete(id)
        else {
          if (invite.invitedBy === oldId) invite.invitedBy = newMemberId
          if (invite.joinedMemberId === oldId)
            invite.joinedMemberId = newMemberId
        }
      }
      for (const holder of space.holders.values())
        if (holder.memberId === oldId) holder.memberId = newMemberId
      for (const link of space.links.values()) {
        if (link.createdBy === oldId) {
          if (link.endedAt === null) link.endedAt = now()
          link.createdBy = newMemberId
        }
      }
      space.rekeyNeeded = true
      space.seq += 1
      if (dropNextRotateResponse) {
        dropNextRotateResponse = false
        throw new TypeError('network dropped after server rotate')
      }
      return json(200, { ok: true, seq: space.seq, epoch: space.epoch })
    }

    if (op === 'rekey') {
      if (space.ownerId !== member.memberId) return fail(403, 'forbidden')
      const epoch = Number(body.epoch)
      if (epoch !== space.epoch + 1) return fail(409, 'stale_key')
      const wraps = body.wraps as { memberId: string; wrap: string }[]
      if (
        wraps.length !== space.members.size ||
        wraps.some((w) => !space.members.has(w.memberId))
      )
        return fail(409, 'conflict')
      for (const w of wraps) {
        const target = space.members.get(w.memberId)!
        target.wrap = w.wrap
      }
      space.epoch = epoch
      space.rekeyNeeded = false
      for (const [id, invite] of space.invites)
        if (invite.joinedMemberId === null) space.invites.delete(id)
      const link = body.link as { stamp: number; blob: string }
      space.seq += 2
      space.records.set(`k.${epoch}`, {
        recordId: `k.${epoch}`,
        epoch,
        stamp: link.stamp,
        deleted: false,
        blob: link.blob,
        seq: space.seq,
      })
      return json(200, { ok: true, seq: space.seq })
    }

    if (op === 'member/remove') {
      if (space.ownerId !== member.memberId) return fail(403, 'forbidden')
      space.members.delete(String(body.removeId))
      space.rekeyNeeded = true
      space.seq += 1
      return json(200, { ok: true })
    }

    if (op === 'delete') {
      if (space.ownerId !== member.memberId) return fail(403, 'forbidden')
      spaces.delete(space.spaceId)
      deleted.add(space.spaceId)
      return json(200, { ok: true })
    }

    return fail(404, 'not_found')
  }) as typeof fetch

  const clientFor = (bearerToken: string): SpacesClient =>
    createSpacesClient({
      baseUrl: TEST_URL,
      authorize: (run) => run(`Bearer ${bearerToken}`),
      fetchImpl,
    })

  return {
    fetchImpl,
    clientFor,
    spaces,
    deleteSpaceDirect(spaceId: string) {
      spaces.delete(spaceId)
      deleted.add(spaceId)
    },
    dropNextRotateResponse() {
      dropNextRotateResponse = true
    },
  }
}

function ownCar(member: ReturnType<typeof createHeadlessMember>) {
  member.savePersonal('vehicles', {
    id: 'car-1',
    name: 'Mazda',
    createdAt: 1,
  })
  member.savePersonal('fuels', {
    id: 'fuel-1',
    name: 'Gasoline',
    createdAt: 1,
  })
  member.savePersonal('fuelPrices', {
    id: 'price-1',
    fuelId: 'fuel-1',
    effectiveFrom: '2026-01-01',
    pricePerGallon: 3.2,
  })
  member.savePersonal('vehicleSetups', {
    id: 'setup-1',
    vehicleId: 'car-1',
    effectiveFrom: '2026-01-01',
    fuelId: 'fuel-1',
    milesPerGallon: 30,
  })
  member.savePersonal('trips', {
    id: 'trip-1',
    vehicleId: 'car-1',
    date: '2026-03-01',
    distanceMiles: 12,
    createdAt: 10,
  })
}

async function expectGone(run: () => Promise<unknown>, reason?: string) {
  let caught: unknown
  try {
    await run()
  } catch (error) {
    caught = error
  }
  expect(isSpaceError(caught, 'gone')).toBe(true)
  if (reason) expect((caught as SpaceError).reason).toBe(reason)
}

describe('Finding #1 AFTER fix: Account Key Change (K1 -> K2) migrates Shared Spaces', () => {
  it('migrates owner Shared Car and Shared Territory, rekeys to epoch 2, evicts K1 across unrelated accounts, and ends K1 guest links', async () => {
    let now = Date.UTC(2026, 11, 1, 12, 0, 0)
    const tick = () => (now += 1000)
    const server = createRotatableSpacesServer(() => now)
    const dummyServer = createFakeSpacesServer({ now: () => now })

    const k1: Uint8Array = random(32)
    const k2: Uint8Array = random(32)
    let activeKey: Uint8Array = k1
    let activeInboxId = toB64u(random(16))

    const victimCar = createHeadlessMember({
      name: 'Victim',
      client: server.clientFor('victim-session'),
      randomBytes: random,
      seed: k1,
      inboxId: activeInboxId,
      now: () => now,
      syncNow: () => now,
      overrides: {
        rootSeed: async () => activeKey,
        profile: () => ({ name: 'Victim', inboxId: activeInboxId }),
      },
    })
    const buddySeed = random(32)
    const buddyCar = createHeadlessMember({
      name: 'Buddy',
      client: server.clientFor('buddy-session'),
      randomBytes: random,
      seed: buddySeed,
      now: () => now,
      syncNow: () => now,
    })

    ownCar(victimCar)
    const { spaceId: carSpaceId } = await victimCar.engine.shareCar('car-1')
    const carInvite = await victimCar.engine.createInvite(carSpaceId, {
      name: 'Buddy',
      tag: memberTag(carSpaceId, buddyCar.inboxId),
    })
    await buddyCar.engine.joinCar(carInvite)
    await victimCar.engine.syncCar(carSpaceId)

    const victimTerritory = territoryPerson(
      dummyServer,
      'Victim',
      random,
      {
        client: server.clientFor('victim-session'),
        rootSeed: async () => activeKey,
        profile: () => ({ name: 'Victim', inboxId: activeInboxId }),
        now: () => now,
        syncNow: () => now,
        stamp: (previous = 0) => Math.max(now, previous + 1),
      },
      { seed: k1, inboxId: activeInboxId }
    )
    const buddyTerritory = territoryPerson(
      dummyServer,
      'Buddy',
      random,
      {
        client: server.clientFor('buddy-session'),
        now: () => now,
        syncNow: () => now,
        stamp: (previous = 0) => Math.max(now, previous + 1),
      },
      { seed: buddySeed, inboxId: buddyCar.inboxId }
    )

    victimTerritory.store.getState().save(sampleTerritory())
    const shared = await victimTerritory.engine.shareWithBuddies(
      'territory-1',
      [buddyTerritory.buddy]
    )
    await buddyTerritory.engine.joinTerritory(shared.invites[0]!.invite)
    const territorySpaceId = victimTerritory.territory().shared!.spaceId
    const createdLink = await victimTerritory.engine.createLink('territory-1')
    await victimTerritory.engine.syncSpace(territorySpaceId)

    const epoch1TerritoryKey = victimTerritory.keyring.key(territorySpaceId, 1)!
    const spacesMigrateStep = createSpacesMigrateStep({
      migrateSharedCars: (oldKey, newKey) =>
        victimCar.engine.migrateAccountKey(oldKey, newKey),
      migrateTerritories: (oldKey, newKey) =>
        victimTerritory.engine.migrateAccountKey(oldKey, newKey),
    })

    let accountPub = accountPubOf(k1)
    const keyChange = createKeyChangeEngine({
      records: memoryKeyChangeRecordStore(),
      now: () => tick(),
      randomBytes: (len) => (len === 32 ? k2 : random(len)),
      platform: 'ios',
      deviceKey: async () => activeKey,
      heldKey: async () => activeKey,
      isOnline: () => true,
      server: {
        readAccount: async () => ({
          accountId: 'acc-victim',
          accountPub,
          keyEpoch: 1,
        }),
        readHistory: async () => ({ keyEpoch: 1, history: null }),
        rekey: async () => {
          accountPub = accountPubOf(k2)
          return {
            outcome: 'committed',
            keyEpoch: 2,
            accessToken: 'victim-session-2',
            accessExpiresAt: now + 3600_000,
          }
        },
        deviceAccount: async () => ({
          accountId: 'acc-victim',
          session: true,
          accountPub,
        }),
        openInto: async () => 'opened',
      },
      prepare: async () => undefined,
      adopt: async (_oldKey, newKey) => {
        activeKey = newKey
      },
      saveHistory: async () => undefined,
      step: (name) => async (context) => {
        if (name === 'buddies-reset') activeInboxId = toB64u(random(16))
        if (name === 'spaces-migrate') await spacesMigrateStep(context)
      },
      track: () => undefined,
    })

    await keyChange.start()
    await keyChange.confirm()
    expect(await keyChange.commit()).toEqual({ outcome: 'done' })

    const k1Car = deriveSpaceMember(k1, carSpaceId)
    const k2Car = deriveSpaceMember(k2, carSpaceId)
    const k1Territory = deriveSpaceMember(k1, territorySpaceId)
    const k2Territory = deriveSpaceMember(k2, territorySpaceId)

    const carOutcome = await victimCar.engine.syncCar(carSpaceId)
    const territoryOutcome =
      await victimTerritory.engine.syncSpace(territorySpaceId)
    expect(carOutcome).toBe('synced')
    expect(territoryOutcome).toBe('synced')

    expect(victimCar.car(carSpaceId)).toMatchObject({
      myMemberId: k2Car.memberId,
      ownerId: k2Car.memberId,
      epoch: 2,
      rekeyNeeded: false,
    })
    expect(
      victimTerritory.store.getState().spaces[territorySpaceId]
    ).toMatchObject({
      myMemberId: k2Territory.memberId,
      ownerId: k2Territory.memberId,
      epoch: 2,
      rekeyNeeded: false,
    })

    const carWrapForK2 = server.spaces
      .get(carSpaceId)!
      .members.get(k2Car.memberId)!.wrap
    expect(() =>
      unwrapSpaceKey(carWrapForK2, k1Car, {
        spaceId: carSpaceId,
        epoch: 2,
        memberId: k2Car.memberId,
      })
    ).toThrow()
    expect(() =>
      unwrapSpaceKey(carWrapForK2, k1Car, {
        spaceId: carSpaceId,
        epoch: 2,
        memberId: k1Car.memberId,
      })
    ).toThrow()

    expect(await buddyCar.engine.syncCar(carSpaceId)).toBe('synced')
    expect(buddyCar.car(carSpaceId).epoch).toBe(2)
    expect(buddyCar.car(carSpaceId).ownerId).toBe(k2Car.memberId)
    expect(await buddyTerritory.engine.syncSpace(territorySpaceId)).toBe(
      'synced'
    )
    expect(
      buddyTerritory.store.getState().spaces[territorySpaceId]?.epoch
    ).toBe(2)
    expect(
      buddyTerritory.store.getState().spaces[territorySpaceId]?.ownerId
    ).toBe(k2Territory.memberId)

    const attackerClient = server.clientFor('unrelated-attacker-session')
    for (const [spaceId, k1Member] of [
      [carSpaceId, k1Car],
      [territorySpaceId, k1Territory],
    ] as const) {
      const k1Auth = {
        spaceId,
        memberId: k1Member.memberId,
        token: k1Member.token,
      }
      await expectGone(() => attackerClient.sync(k1Auth, { since: 0 }))
      await expectGone(() =>
        attackerClient.put(k1Auth, [
          {
            recordId: 'r-attack',
            epoch: 2,
            stamp: tick(),
            blob: toB64u(random(64)),
          },
        ])
      )
      await expectGone(() =>
        attackerClient.rekey(k1Auth, {
          epoch: 3,
          wraps: [{ memberId: k1Member.memberId, wrap: toB64u(random(105)) }],
          link: { stamp: tick(), blob: toB64u(random(90)) },
        })
      )
      await expectGone(() =>
        attackerClient.removeMember(k1Auth, buddyCar.car(carSpaceId).myMemberId)
      )
      await expectGone(() => attackerClient.deleteSpace(k1Auth))
    }

    const attackerGuest = createGuestSpacesClient({
      baseUrl: TEST_URL,
      fetchImpl: server.fetchImpl,
    })
    const { linkToken } = deriveLinkCredentials(
      deriveLinkSecret(k1, territorySpaceId, createdLink.linkId)
    )
    const guestAuth = {
      spaceId: territorySpaceId,
      linkId: createdLink.linkId,
      linkToken,
    }
    await expectGone(
      () => attackerGuest.guestSync(guestAuth, { since: 0 }),
      'ended'
    )
    const oakScope = scopeIdForStreet(OAK)
    await expectGone(
      () =>
        attackerGuest.guestPut(guestAuth, [
          {
            recordId: `s.${oakScope}.${doorId(99)}`,
            epoch: 2,
            stamp: tick(),
            blob: sealRecordWithKey(
              deriveScopeKey(epoch1TerritoryKey, oakScope),
              {
                spaceId: territorySpaceId,
                epoch: 2,
                recordId: `s.${oakScope}.${doorId(99)}`,
                deleted: false,
                stamp: now,
              },
              {
                kind: 'door',
                data: { label: '99', outcome: 'spoke', at: now },
              },
              random(24)
            ),
          },
        ]),
      'ended'
    )

    const freshLink = await victimTerritory.engine.createLink('territory-1')
    const freshCreds = deriveLinkCredentials(
      deriveLinkSecret(k2, territorySpaceId, freshLink.linkId)
    )
    const freshGuestSync = await attackerGuest.guestSync(
      {
        spaceId: territorySpaceId,
        linkId: freshLink.linkId,
        linkToken: freshCreds.linkToken,
      },
      { since: 0 }
    )
    expect(freshGuestSync.epoch).toBe(2)
    expect(freshGuestSync.records.length).toBeGreaterThan(0)
  })

  it('migrates a non-owner member (K1 -> K2) so owner immediately rekeys excluding K1', async () => {
    const now = Date.UTC(2026, 11, 2, 12, 0, 0)
    const server = createRotatableSpacesServer(() => now)

    const owner = createHeadlessMember({
      name: 'Owner',
      client: server.clientFor('owner-session'),
      randomBytes: random,
      now: () => now,
      syncNow: () => now,
    })
    const buddyK1 = random(32)
    const buddyK2 = random(32)
    let buddyKey = buddyK1
    let buddyInbox = toB64u(random(16))

    const buddy = createHeadlessMember({
      name: 'Buddy',
      client: server.clientFor('buddy-session'),
      randomBytes: random,
      seed: buddyK1,
      inboxId: buddyInbox,
      now: () => now,
      syncNow: () => now,
      overrides: {
        rootSeed: async () => buddyKey,
        profile: () => ({ name: 'Buddy', inboxId: buddyInbox }),
      },
    })

    ownCar(owner)
    const { spaceId } = await owner.engine.shareCar('car-1')
    const invite = await owner.engine.createInvite(spaceId, {
      name: 'Buddy',
      tag: memberTag(spaceId, buddyInbox),
    })
    await buddy.engine.joinCar(invite)
    await owner.engine.syncCar(spaceId)

    buddyKey = buddyK2
    buddyInbox = toB64u(random(16))
    await buddy.engine.migrateAccountKey(buddyK1, buddyK2)

    const bK1 = deriveSpaceMember(buddyK1, spaceId)
    const bK2 = deriveSpaceMember(buddyK2, spaceId)
    expect(buddy.car(spaceId).myMemberId).toBe(bK2.memberId)

    expect(await owner.engine.syncCar(spaceId)).toBe('synced')
    expect(owner.car(spaceId).epoch).toBe(2)
    expect(owner.car(spaceId).rekeyNeeded).toBe(false)

    expect(await buddy.engine.syncCar(spaceId)).toBe('synced')
    expect(buddy.car(spaceId).epoch).toBe(2)

    await expectGone(() =>
      server
        .clientFor('attacker')
        .sync(
          { spaceId, memberId: bK1.memberId, token: bK1.token },
          { since: 0 }
        )
    )
  })

  it('recovers cleanly after a crash right after server member/rotate succeeds, and skips spaces deleted elsewhere', async () => {
    let now = Date.UTC(2026, 11, 3, 12, 0, 0)
    const tick = () => (now += 1000)
    const server = createRotatableSpacesServer(() => now)

    const k1: Uint8Array = random(32)
    const k2: Uint8Array = random(32)
    let activeKey: Uint8Array = k1
    const inboxId = toB64u(random(16))

    const victim = createHeadlessMember({
      name: 'Victim',
      client: server.clientFor('victim-session'),
      randomBytes: random,
      seed: k1,
      inboxId,
      now: () => now,
      syncNow: () => now,
      overrides: {
        rootSeed: async () => activeKey,
        profile: () => ({ name: 'Victim', inboxId }),
      },
    })
    ownCar(victim)
    const { spaceId: liveSpaceId } = await victim.engine.shareCar('car-1')

    victim.savePersonal('vehicles', {
      id: 'car-2',
      name: 'Honda',
      createdAt: 2,
    })
    const { spaceId: deletedSpaceId } = await victim.engine.shareCar('car-2')
    server.deleteSpaceDirect(deletedSpaceId)

    const records = memoryKeyChangeRecordStore()
    const spacesMigrateStep = createSpacesMigrateStep({
      migrateSharedCars: (oldKey, newKey) =>
        victim.engine.migrateAccountKey(oldKey, newKey),
      migrateTerritories: async () => undefined,
    })

    let accountPub = accountPubOf(k1)
    const keyChange = createKeyChangeEngine({
      records,
      now: () => tick(),
      randomBytes: (len) => (len === 32 ? k2 : random(len)),
      platform: 'ios',
      deviceKey: async () => activeKey,
      heldKey: async () => activeKey,
      isOnline: () => true,
      server: {
        readAccount: async () => ({
          accountId: 'acc-victim',
          accountPub,
          keyEpoch: 1,
        }),
        readHistory: async () => ({ keyEpoch: 1, history: null }),
        rekey: async () => {
          accountPub = accountPubOf(k2)
          return {
            outcome: 'committed',
            keyEpoch: 2,
            accessToken: 'tok-2',
            accessExpiresAt: now + 3600_000,
          }
        },
        deviceAccount: async () => ({
          accountId: 'acc-victim',
          session: true,
          accountPub,
        }),
        openInto: async () => 'opened',
      },
      prepare: async () => undefined,
      adopt: async (_oldKey, newKey) => {
        activeKey = newKey
      },
      saveHistory: async () => undefined,
      step: (name) => async (context) => {
        if (name === 'spaces-migrate') await spacesMigrateStep(context)
      },
      track: () => undefined,
    })

    server.dropNextRotateResponse()
    await keyChange.start()
    await keyChange.confirm()
    await expect(keyChange.commit()).rejects.toThrow()

    expect((await records.read())?.stage).toBe('buddies-reset')

    expect(await keyChange.resume()).toEqual({ state: 'done' })
    expect(await records.read()).toBeNull()

    const k2Member = deriveSpaceMember(k2, liveSpaceId)
    expect(victim.car(liveSpaceId)).toMatchObject({
      myMemberId: k2Member.memberId,
      ownerId: k2Member.memberId,
      epoch: 2,
      rekeyNeeded: false,
    })
    expect(victim.car(deletedSpaceId)).toBeUndefined()
  })

  it('lets a second device adopt K2 via onAccountKeySwitched without ending spaces locally', async () => {
    const now = Date.UTC(2026, 11, 4, 12, 0, 0)
    const server = createRotatableSpacesServer(() => now)
    const dummyServer = createFakeSpacesServer({ now: () => now })

    const k1 = random(32)
    const k2 = random(32)
    let phoneKey = k1
    let tabletKey = k1
    const inboxId = toB64u(random(16))

    const phoneCar = createHeadlessMember({
      name: 'Victim',
      client: server.clientFor('phone-session'),
      randomBytes: random,
      seed: k1,
      inboxId,
      now: () => now,
      syncNow: () => now,
      overrides: {
        rootSeed: async () => phoneKey,
        profile: () => ({ name: 'Victim', inboxId }),
      },
    })
    const tabletCar = createHeadlessMember({
      name: 'Victim',
      client: server.clientFor('tablet-session'),
      randomBytes: random,
      seed: k1,
      inboxId,
      now: () => now,
      syncNow: () => now,
      overrides: {
        rootSeed: async () => tabletKey,
        profile: () => ({ name: 'Victim', inboxId }),
      },
    })

    ownCar(phoneCar)
    const { spaceId: carSpaceId } = await phoneCar.engine.shareCar('car-1')
    expect(await tabletCar.engine.addCarFromRoster(carSpaceId, now)).toBe(
      'synced'
    )

    const phoneTerritory = territoryPerson(
      dummyServer,
      'Victim',
      random,
      {
        client: server.clientFor('phone-session'),
        rootSeed: async () => phoneKey,
        profile: () => ({ name: 'Victim', inboxId }),
        now: () => now,
        syncNow: () => now,
        stamp: (previous = 0) => Math.max(now, previous + 1),
      },
      { seed: k1, inboxId }
    )
    const tabletTerritory = territoryPerson(
      dummyServer,
      'Victim',
      random,
      {
        client: server.clientFor('tablet-session'),
        rootSeed: async () => tabletKey,
        profile: () => ({ name: 'Victim', inboxId }),
        now: () => now,
        syncNow: () => now,
        stamp: (previous = 0) => Math.max(now, previous + 1),
      },
      { seed: k1, inboxId }
    )

    phoneTerritory.store.getState().save(sampleTerritory())
    const territorySpaceId =
      await phoneTerritory.engine.ensureSpace('territory-1')
    expect(
      await tabletTerritory.engine.addFromRoster(territorySpaceId, now)
    ).toBe('synced')

    phoneKey = k2
    await phoneCar.engine.migrateAccountKey(k1, k2)
    await phoneTerritory.engine.migrateAccountKey(k1, k2)

    tabletKey = k2
    tabletCar.engine.onAccountKeySwitched()
    tabletTerritory.engine.onAccountKeySwitched()

    expect(await tabletCar.engine.syncCar(carSpaceId)).toBe('synced')
    expect(await tabletTerritory.engine.syncSpace(territorySpaceId)).toBe(
      'synced'
    )

    const k2Car = deriveSpaceMember(k2, carSpaceId)
    const k2Territory = deriveSpaceMember(k2, territorySpaceId)
    expect(tabletCar.car(carSpaceId)).toMatchObject({
      myMemberId: k2Car.memberId,
      ownerId: k2Car.memberId,
      epoch: 2,
    })
    expect(tabletCar.ended).toEqual([])
    expect(
      tabletTerritory.store.getState().spaces[territorySpaceId]
    ).toMatchObject({
      myMemberId: k2Territory.memberId,
      ownerId: k2Territory.memberId,
      epoch: 2,
    })
  })
})
