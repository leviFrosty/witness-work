import { emptySharedCar, withDerivedPeople } from '@/lib/mileage/sharedCar'
import { isSpaceError } from '@/lib/sharedSpaces/client'
import { deriveSpaceMember, SPACE_ID_PATTERN } from '@/lib/sharedSpaces/crypto'
import { memberRecordId } from '@/lib/sharedSpaces/records'
import { createEngineContext } from '@/app/sharedCars/engine/context'
import { createEndings } from '@/app/sharedCars/engine/endings'
import { createInvitations } from '@/app/sharedCars/engine/invites'
import { createKeyManagement } from '@/app/sharedCars/engine/keys'
import type { EngineParts } from '@/app/sharedCars/engine/parts'
import { createSharing } from '@/app/sharedCars/engine/sharing'
import { createCarSync } from '@/app/sharedCars/engine/syncing'
import {
  type CarSyncOptions,
  type CarSyncOutcome,
  SharedCarsError,
  type SharedCarsEngineDeps,
} from '@/app/sharedCars/engine/types'
import type { SharedCarProfile } from '@/app/sharedCars/profile'
import type { CarInvitePayload } from '@/types/sharedCars'

export * from '@/app/sharedCars/engine/types'

export function createSharedCarsEngine(given: SharedCarsEngineDeps) {
  const deps = { ...given, syncNow: () => Math.floor(given.syncNow()) }
  const ctx = createEngineContext(deps)
  const { store } = ctx

  const parts = {} as EngineParts
  parts.keys = createKeyManagement(ctx, parts)
  parts.sync = createCarSync(ctx, parts)
  parts.invites = createInvitations(ctx, parts)
  parts.endings = createEndings(ctx, parts)
  parts.sharing = createSharing(ctx, parts)
  const { sync: carSync, invites, endings, sharing } = parts

  const engine = {
    shareCar: sharing.shareCar,

    createInvite: invites.createInvite,

    cancelInvite: (spaceId: string, inviteId: string) =>
      invites.closeInvite(spaceId, inviteId),

    declineInvite: (spaceId: string, inviteId: string, tag: string) =>
      invites.closeInvite(spaceId, inviteId, tag, { automatic: true }),

    joinCar: (payload: CarInvitePayload, profile?: SharedCarProfile) =>
      invites.joinCar(payload, profile),

    confirmJoins: invites.confirmJoins,

    leaveCar: endings.leaveCar,

    removeMember: endings.removeMember,

    stopSharing: endings.stopSharing,

    leaveAll: endings.leaveAll,

    finishPendingEnds: () => endings.finishPendingEnds(),

    abandonShares: sharing.abandonShares,

    forgetAll() {
      ctx.reset()
      ctx.engineWrite(() => store.getState().reset())
      ctx.keyring.forgetAll()
      ctx.forgetMembers()
      parts.keys.forgetAll()
      carSync.forgetAll()
      deps.status?.setState({ cars: {}, live: {} })
    },

    syncCar: carSync.syncCar,

    async sync(
      options: Omit<CarSyncOptions, 'minSeq'> = {}
    ): Promise<Record<string, CarSyncOutcome | { error: string }>> {
      if (
        options.automatic &&
        (ctx.backPressure.coolingDown() || deps.canSync?.() === false)
      )
        return {}
      await endings.finishPendingEnds({ afterRoster: true })
      await invites.confirmJoins()
      await sharing.resumeShares()
      const outcomes: Record<string, CarSyncOutcome | { error: string }> = {}
      await Promise.all(
        Object.keys(ctx.cars()).map(async (spaceId) => {
          try {
            outcomes[spaceId] = await carSync.syncCar(spaceId, options)
          } catch (error) {
            outcomes[spaceId] = {
              error:
                isSpaceError(error) || error instanceof SharedCarsError
                  ? error.code
                  : 'unknown',
            }
          }
        })
      )
      return outcomes
    },

    carGone: (spaceId: string): Promise<CarSyncOutcome> =>
      carSync.syncCar(spaceId),

    addCarFromRoster(spaceId: string, at: number): Promise<CarSyncOutcome> {
      if (!SPACE_ID_PATTERN.test(spaceId)) return Promise.resolve('missing')
      const left = store.getState().memberships.leftCars[spaceId]
      if (left !== undefined && left >= at) return Promise.resolve('skipped')
      ctx.engineWrite(() => store.getState().noteJoined(spaceId, at))
      const state = store.getState()
      if (state.cars[spaceId] || state.seeding[spaceId])
        return Promise.resolve('skipped')
      return ctx
        .serial(spaceId, async () => {
          const member = await ctx.memberFor(spaceId)
          if (!ctx.cars()[spaceId])
            ctx.engineWrite(() =>
              store
                .getState()
                .saveSharedCar(
                  emptySharedCar(spaceId, { myMemberId: member.memberId })
                )
            )
        })
        .then(() => carSync.syncCar(spaceId))
    },

    dropCarFromRoster: endings.dropCarFromRoster,

    async migrateAccountKey(
      oldKey: Uint8Array,
      newKey: Uint8Array
    ): Promise<void> {
      for (const spaceId of Object.keys(ctx.cars())) {
        await ctx.serial(spaceId, async () => {
          if (!ctx.cars()[spaceId]) return
          const oldMember = deriveSpaceMember(oldKey, spaceId)
          const newMember = deriveSpaceMember(newKey, spaceId)

          let alreadyRotated = false
          try {
            await carSync.pull(spaceId, oldMember)
          } catch (error) {
            if (!isSpaceError(error, 'gone')) throw error
            try {
              await carSync.pull(spaceId, newMember)
              alreadyRotated = true
            } catch (verifyError) {
              if (isSpaceError(verifyError, 'gone')) {
                endings.endLocally(spaceId, 'gone')
                return
              }
              throw verifyError
            }
          }

          if (!alreadyRotated) {
            const pulled = ctx.cars()[spaceId]
            if (!pulled) return
            const spaceKey =
              parts.keys.sealingKey(pulled) ??
              ctx.keyring.key(spaceId, pulled.epoch)
            if (!spaceKey) return
            const newWrap = ctx.wrapTo(spaceKey, newMember.dhPub, {
              spaceId,
              epoch: pulled.epoch,
              memberId: newMember.memberId,
            })
            let rotated: { seq: number; epoch: number } | null = null
            try {
              rotated = await ctx.client.rotateMember(
                ctx.auth(oldMember),
                {
                  newMemberId: newMember.memberId,
                  newDhPub: newMember.dhPub,
                  newTokenHash: newMember.tokenHash,
                  newWrap,
                },
                ctx.call()
              )
            } catch (error) {
              if (!isSpaceError(error, 'gone')) throw error
              try {
                await carSync.pull(spaceId, newMember)
              } catch (verifyError) {
                if (isSpaceError(verifyError, 'gone')) {
                  endings.endLocally(spaceId, 'gone')
                  return
                }
                throw verifyError
              }
            }
            ctx.forgetMember(spaceId)
            parts.keys.forget(spaceId)
            if (rotated) {
              const oldOwnId = memberRecordId(oldMember.memberId)
              ctx.update(spaceId, (car) =>
                withDerivedPeople({
                  ...car,
                  myMemberId: newMember.memberId,
                  ownerId:
                    car.ownerId === oldMember.memberId
                      ? newMember.memberId
                      : car.ownerId,
                  spaceMembers: car.spaceMembers.map((m) =>
                    m.memberId === oldMember.memberId
                      ? {
                          ...m,
                          memberId: newMember.memberId,
                          dhPub: newMember.dhPub,
                        }
                      : m
                  ),
                  memberRecords: car.memberRecords.filter(
                    (m) => m.memberId !== oldMember.memberId
                  ),
                  spaceInvites: [],
                  rekeyNeeded: true,
                  ownRecordChecked: false,
                  sealedOwnRecord: undefined,
                  pendingPuts: car.pendingPuts.filter((id) => id !== oldOwnId),
                  seq: Math.max(car.seq, rotated.seq),
                })
              )
            }
          } else {
            ctx.forgetMember(spaceId)
          }

          if (!ctx.cars()[spaceId]) return
          await carSync.runSteps(spaceId, newMember, { strictRekey: true })
        })
      }
    },

    onAccountKeySwitched() {
      ctx.forgetMembers()
      parts.keys.forgetAll()
    },

    async openLive(spaceId: string) {
      return ctx.client.openLive(ctx.auth(await ctx.memberFor(spaceId)))
    },

    coolingDownUntil: () => ctx.backPressure.until(),

    isWriting: ctx.isWriting,

    cancel: ctx.cancel,
  }
  return engine
}

export type SharedCarsEngine = ReturnType<typeof createSharedCarsEngine>
