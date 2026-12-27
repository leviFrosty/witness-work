import {
  isSpaceError,
  SpaceError,
  type SpaceMemberAuth,
  type SpacePutRecord,
} from '@/lib/sharedSpaces/client'
import {
  type SpaceMemberKeys,
  type WrapAddress,
  wrapSpaceKey,
} from '@/lib/sharedSpaces/crypto'

export class EngineReset extends SpaceError {
  constructor() {
    super('cancelled')
    this.name = 'EngineReset'
  }
}

export function createGenerationGuard() {
  let generation = 0

  function stillCurrent(since: number) {
    if (since !== generation) throw new EngineReset()
  }

  function guard<T>(run: () => Promise<T>): Promise<T> {
    const since = generation
    return run().then(
      (value) => {
        stillCurrent(since)
        return value
      },
      (error: unknown) => {
        stillCurrent(since)
        throw error
      }
    )
  }

  function rethrowReset(error: unknown) {
    if (error instanceof EngineReset) throw error
  }

  return {
    current: () => generation,
    advance: () => {
      generation += 1
    },
    stillCurrent,
    guard,
    rethrowReset,
  }
}

export const spaceMemberAuth = (member: SpaceMemberKeys): SpaceMemberAuth => ({
  spaceId: member.spaceId,
  memberId: member.memberId,
  token: member.token,
})

export const createKeyWrapper =
  (randomBytes: (length: number) => Uint8Array) =>
  (key: Uint8Array, memberPub: string, address: WrapAddress): string =>
    wrapSpaceKey(key, memberPub, address, {
      ephemeral: randomBytes(32),
      nonce: randomBytes(24),
    })

export async function pushSpaceBatches<
  B extends { records: SpacePutRecord[] },
  R,
>(options: {
  maxRounds: number
  isHeld: () => boolean
  nextBatches: () => B[] | null
  put: (batch: B) => Promise<R>
  onStored: (batch: B, result: R) => void
  onStaleKey: () => Promise<void>
  onBadRequest: () => Promise<void>
  onForbidden: (batch: B, error: unknown) => Promise<void>
  onSuspended: () => void
}): Promise<void> {
  const run = async (tried: {
    resealed: boolean
    restamped: boolean
    refused: boolean
  }): Promise<void> => {
    if (options.isHeld()) return
    for (let round = 0; round < options.maxRounds; round++) {
      const batches = options.nextBatches()
      if (!batches || batches.length === 0) return
      for (const batch of batches) {
        let result: R
        try {
          result = await options.put(batch)
        } catch (error) {
          if (isSpaceError(error, 'stale_key') && !tried.resealed) {
            await options.onStaleKey()
            return run({ ...tried, resealed: true })
          }
          if (isSpaceError(error, 'bad_request') && !tried.restamped) {
            await options.onBadRequest()
            return run({ ...tried, restamped: true })
          }
          if (isSpaceError(error, 'forbidden') && !tried.refused) {
            await options.onForbidden(batch, error)
            return run({ ...tried, refused: true })
          }
          if (isSpaceError(error, 'suspended')) {
            options.onSuspended()
            return
          }
          throw error
        }
        options.onStored(batch, result)
      }
    }
  }
  return run({ resealed: false, restamped: false, refused: false })
}
