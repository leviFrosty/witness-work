import {
  isAccountProofReference,
  type AccountProofReference,
} from '@shared/pq/accountEnvelope'
import { decodeStrictBase64Url, PQ_PROOF_SIZES } from '@shared/pq/proofs'
import {
  ACCOUNT_PROOF_KEY_LIMITS,
  ACCOUNT_PROOF_KEY_SIZES,
  encodeAccountProofKdfInfo,
} from '@/lib/serverAccount/accountProofKeys'
import { isPlainObject } from '@/lib/serverAccount/accountProofProviderShared'
import type { CommittedAccountSigner } from '@/lib/serverAccount/client'
import {
  CommittedAccountLifecycleError,
  type AccountCommitmentLifecycleGate,
  type AccountCommitmentTransitionHandle,
} from '@/lib/serverAccount/committedAccountLifecycleGate'
import {
  CommittedAccountSignerError,
  createCommittedAccountSigner,
  type AccountProofProviderResolver,
  type AccountRootReader,
  type CommittedAccountProof,
  type CurrentAccountCommitmentReader,
  type CurrentCommittedAccountState,
} from '@/lib/serverAccount/committedAccountSigner'

export {
  CommittedAccountLifecycleError,
  classifyCommittedAccountLifecycleError,
  type AccountCommitmentLifecycleGate,
  type AccountCommitmentTransitionHandle,
  type CommittedAccountLifecycleErrorCode,
} from '@/lib/serverAccount/committedAccountLifecycleGate'

export type AuthoritativeCommittedAccountSnapshot = AccountProofReference & {
  readonly publicKey: string
}

export type AuthoritativeCommitmentLoader = () => Promise<
  | AuthoritativeCommittedAccountSnapshot
  | CommittedAccountProof
  | null
  | undefined
>

export type AccountCommitmentLifecycleOptions = {
  readonly loadCommitment: AuthoritativeCommitmentLoader
}

export type CreateLifecycleCommittedSignerOptions = {
  readonly getAccountRoot: AccountRootReader
  readonly getProvider?: AccountProofProviderResolver
}

export type AccountCommitmentLifecycle = AccountCommitmentLifecycleGate & {
  readonly getCurrentCommitment: CurrentAccountCommitmentReader
  readonly load: () => Promise<Readonly<CurrentCommittedAccountState> | null>
  readonly createSigner: (
    options: CreateLifecycleCommittedSignerOptions
  ) => Promise<CommittedAccountSigner>
}

type ValidatedAuthoritativeSnapshot = {
  readonly accountId: string
  readonly keyEpoch: number
  readonly keyGeneration: number
  readonly publicKey: string
}

const INSTANCE_COUNTER_KEY = Symbol.for(
  'witnesswork.serverAccount.committedAccountLifecycle.instanceCounter'
)

const ALLOWED_LIFECYCLE_OPTION_KEYS: ReadonlySet<string> = new Set([
  'loadCommitment',
])

const ALLOWED_SIGNER_OPTION_KEYS: ReadonlySet<string> = new Set([
  'getAccountRoot',
  'getProvider',
])

const ALLOWED_SNAPSHOT_KEYS: ReadonlySet<string> = new Set([
  'accountId',
  'keyEpoch',
  'keyGeneration',
  'publicKey',
  'revision',
])

let fallbackInstanceId = 0n

function allocateInstanceId(): bigint {
  const scope = globalThis as Record<PropertyKey, unknown>
  let existing: unknown
  try {
    existing = scope[INSTANCE_COUNTER_KEY]
  } catch {
    existing = undefined
  }
  const base =
    typeof existing === 'bigint' && existing > fallbackInstanceId
      ? existing
      : fallbackInstanceId
  const next = base + 1n
  fallbackInstanceId = next
  try {
    scope[INSTANCE_COUNTER_KEY] = next
  } catch {}
  return next
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function freezeCommittedState(
  snapshot: ValidatedAuthoritativeSnapshot,
  revision: string
): Readonly<CurrentCommittedAccountState> {
  return Object.freeze({
    accountId: snapshot.accountId,
    keyEpoch: snapshot.keyEpoch,
    keyGeneration: snapshot.keyGeneration,
    publicKey: snapshot.publicKey,
    revision,
  })
}

function cloneFrozenState(
  state: Readonly<CurrentCommittedAccountState>
): Readonly<CurrentCommittedAccountState> {
  return Object.freeze({
    accountId: state.accountId,
    keyEpoch: state.keyEpoch,
    keyGeneration: state.keyGeneration,
    publicKey: state.publicKey,
    revision: state.revision,
  })
}

function validateAuthoritativeSnapshot(
  candidate: unknown
): ValidatedAuthoritativeSnapshot {
  let accountId: unknown
  let keyEpoch: unknown
  let keyGeneration: unknown
  let publicKey: unknown
  try {
    if (!isPlainObject(candidate)) {
      throw new CommittedAccountLifecycleError(
        'invalid_commitment',
        'Authoritative account commitment snapshot must be a plain object'
      )
    }
    for (const key of Object.keys(candidate)) {
      if (!ALLOWED_SNAPSHOT_KEYS.has(key)) {
        throw new CommittedAccountLifecycleError(
          'invalid_commitment',
          'Authoritative account commitment snapshot contains an unexpected field'
        )
      }
    }
    accountId = candidate.accountId
    keyEpoch = candidate.keyEpoch
    keyGeneration = candidate.keyGeneration
    publicKey = candidate.publicKey
  } catch (error) {
    if (error instanceof CommittedAccountLifecycleError) throw error
    throw new CommittedAccountLifecycleError(
      'invalid_commitment',
      'Authoritative account commitment snapshot could not be read'
    )
  }

  if (
    typeof accountId !== 'string' ||
    accountId.length !== ACCOUNT_PROOF_KEY_SIZES.accountIdB64uLength ||
    !decodeStrictBase64Url(accountId, ACCOUNT_PROOF_KEY_SIZES.accountIdBytes)
  ) {
    throw new CommittedAccountLifecycleError(
      'invalid_commitment',
      'Authoritative account commitment accountId is invalid'
    )
  }
  if (
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < ACCOUNT_PROOF_KEY_LIMITS.minKeyEpoch ||
    keyEpoch > ACCOUNT_PROOF_KEY_LIMITS.maxKeyEpoch
  ) {
    throw new CommittedAccountLifecycleError(
      'invalid_commitment',
      'Authoritative account commitment keyEpoch is invalid'
    )
  }
  if (
    typeof keyGeneration !== 'number' ||
    !Number.isSafeInteger(keyGeneration) ||
    keyGeneration < ACCOUNT_PROOF_KEY_LIMITS.minKeyGeneration ||
    keyGeneration > ACCOUNT_PROOF_KEY_LIMITS.maxKeyGeneration
  ) {
    throw new CommittedAccountLifecycleError(
      'invalid_commitment',
      'Authoritative account commitment keyGeneration is invalid'
    )
  }
  if (
    typeof publicKey !== 'string' ||
    publicKey.length !== PQ_PROOF_SIZES.publicKeyB64uLength ||
    !decodeStrictBase64Url(publicKey, PQ_PROOF_SIZES.publicKeyBytes)
  ) {
    throw new CommittedAccountLifecycleError(
      'invalid_commitment',
      'Authoritative account commitment publicKey is invalid'
    )
  }

  const normalizedEpoch = keyEpoch === 0 ? 0 : keyEpoch
  const reference: Readonly<AccountProofReference> = Object.freeze({
    accountId,
    keyEpoch: normalizedEpoch,
    keyGeneration,
  })
  if (!isAccountProofReference(reference)) {
    throw new CommittedAccountLifecycleError(
      'invalid_commitment',
      'Authoritative account commitment reference is invalid'
    )
  }
  try {
    const kdfInfo = encodeAccountProofKdfInfo(reference)
    kdfInfo.fill(0)
  } catch {
    throw new CommittedAccountLifecycleError(
      'invalid_commitment',
      'Authoritative account commitment scope failed validation'
    )
  }

  return {
    accountId,
    keyEpoch: normalizedEpoch,
    keyGeneration,
    publicKey,
  }
}

export function createAccountCommitmentLifecycle(
  options: AccountCommitmentLifecycleOptions
): AccountCommitmentLifecycle {
  let loadCommitmentCandidate: unknown
  try {
    if (!isPlainObject(options)) {
      throw new CommittedAccountLifecycleError(
        'invalid_input',
        'Account commitment lifecycle options must be a plain object'
      )
    }
    for (const key of Object.keys(options)) {
      if (!ALLOWED_LIFECYCLE_OPTION_KEYS.has(key)) {
        throw new CommittedAccountLifecycleError(
          'invalid_input',
          'Account commitment lifecycle options contain an unexpected field'
        )
      }
    }
    loadCommitmentCandidate = options.loadCommitment
  } catch (error) {
    if (error instanceof CommittedAccountLifecycleError) throw error
    throw new CommittedAccountLifecycleError(
      'invalid_input',
      'Account commitment lifecycle options could not be read'
    )
  }

  if (typeof loadCommitmentCandidate !== 'function') {
    throw new CommittedAccountLifecycleError(
      'invalid_input',
      'Authoritative commitment loader must be a function'
    )
  }

  const loadCommitment =
    loadCommitmentCandidate as AuthoritativeCommitmentLoader
  const instanceId = allocateInstanceId()

  let disposed = false
  let activeTransitions = 0
  let transitionSeq = 0n
  let loadSeq = 0n
  let current: Readonly<CurrentCommittedAccountState> | null = null

  const invalidate = (): void => {
    transitionSeq += 1n
    current = null
  }

  const beginTransition = (): AccountCommitmentTransitionHandle => {
    transitionSeq += 1n
    current = null
    activeTransitions += 1
    let finished = false
    const finish = (): void => {
      if (finished) return
      finished = true
      transitionSeq += 1n
      current = null
      if (activeTransitions > 0) activeTransitions -= 1
    }
    return Object.freeze({ finish })
  }

  const dispose = (): void => {
    disposed = true
    transitionSeq += 1n
    current = null
  }

  const getCurrentCommitment: CurrentAccountCommitmentReader = () => {
    if (disposed || activeTransitions > 0 || current === null) return null
    return cloneFrozenState(current)
  }

  const load =
    async (): Promise<Readonly<CurrentCommittedAccountState> | null> => {
      if (disposed) {
        throw new CommittedAccountLifecycleError(
          'disposed',
          'Account commitment lifecycle has been disposed'
        )
      }
      if (activeTransitions > 0) {
        throw new CommittedAccountLifecycleError(
          'transition_in_progress',
          'Account commitment cannot be loaded during an active identity transition'
        )
      }

      const myLoadSeq = (loadSeq += 1n)
      const startSeq = transitionSeq
      const isSuperseded = () =>
        disposed ||
        activeTransitions > 0 ||
        transitionSeq !== startSeq ||
        loadSeq !== myLoadSeq

      let loaded: unknown
      try {
        loaded = await loadCommitment()
      } catch {
        if (isSuperseded()) {
          throw new CommittedAccountLifecycleError(
            'stale_load',
            'Account commitment load was superseded by a later transition'
          )
        }
        transitionSeq += 1n
        current = null
        throw new CommittedAccountLifecycleError(
          'load_failed',
          'Authoritative account commitment load failed'
        )
      }

      if (isSuperseded()) {
        throw new CommittedAccountLifecycleError(
          'stale_load',
          'Account commitment load was superseded by a later transition'
        )
      }

      if (loaded === null || loaded === undefined) {
        transitionSeq += 1n
        current = null
        return null
      }

      let validated: ValidatedAuthoritativeSnapshot
      try {
        validated = validateAuthoritativeSnapshot(loaded)
      } catch (error) {
        if (isSuperseded()) {
          throw new CommittedAccountLifecycleError(
            'stale_load',
            'Account commitment load was superseded by a later transition'
          )
        }
        transitionSeq += 1n
        current = null
        if (error instanceof CommittedAccountLifecycleError) throw error
        throw new CommittedAccountLifecycleError(
          'invalid_commitment',
          'Authoritative account commitment snapshot is invalid'
        )
      }

      if (isSuperseded()) {
        throw new CommittedAccountLifecycleError(
          'stale_load',
          'Account commitment load was superseded by a later transition'
        )
      }

      transitionSeq += 1n
      const next = freezeCommittedState(
        validated,
        `${instanceId}:${transitionSeq}`
      )
      current = next
      return cloneFrozenState(next)
    }

  const createSigner = async (
    signerOptions: CreateLifecycleCommittedSignerOptions
  ): Promise<CommittedAccountSigner> => {
    let getAccountRoot: unknown
    let hasGetProvider = false
    let getProvider: unknown
    try {
      if (!isPlainObject(signerOptions)) {
        throw new CommittedAccountLifecycleError(
          'invalid_input',
          'Committed account signer lifecycle options must be a plain object'
        )
      }
      for (const key of Object.keys(signerOptions)) {
        if (!ALLOWED_SIGNER_OPTION_KEYS.has(key)) {
          throw new CommittedAccountLifecycleError(
            'invalid_input',
            'Committed account signer lifecycle options contain an unexpected field'
          )
        }
      }
      getAccountRoot = signerOptions.getAccountRoot
      hasGetProvider = hasOwn(signerOptions, 'getProvider')
      if (hasGetProvider) getProvider = signerOptions.getProvider
    } catch (error) {
      if (error instanceof CommittedAccountLifecycleError) throw error
      throw new CommittedAccountLifecycleError(
        'invalid_input',
        'Committed account signer lifecycle options could not be read'
      )
    }

    if (typeof getAccountRoot !== 'function') {
      throw new CommittedAccountLifecycleError(
        'invalid_input',
        'Account root reader must be a function'
      )
    }
    if (
      hasGetProvider &&
      getProvider !== undefined &&
      typeof getProvider !== 'function'
    ) {
      throw new CommittedAccountLifecycleError(
        'invalid_input',
        'Account proof provider resolver must be a function'
      )
    }

    if (disposed) {
      throw new CommittedAccountLifecycleError(
        'disposed',
        'Account commitment lifecycle has been disposed'
      )
    }
    if (activeTransitions > 0) {
      throw new CommittedAccountLifecycleError(
        'transition_in_progress',
        'Committed account signer cannot be created during an active identity transition'
      )
    }

    const pinned = current
    const pinnedSeq = transitionSeq
    if (pinned === null) {
      throw new CommittedAccountLifecycleError(
        'commitment_unavailable',
        'No current authoritative account commitment is active'
      )
    }

    const pinnedRevision = pinned.revision
    const pinnedReader: CurrentAccountCommitmentReader = () => {
      if (
        disposed ||
        activeTransitions > 0 ||
        transitionSeq !== pinnedSeq ||
        current === null ||
        current.revision !== pinnedRevision
      ) {
        return null
      }
      return cloneFrozenState(current)
    }

    const signer = await createCommittedAccountSigner({
      committed: cloneFrozenState(pinned),
      getAccountRoot: getAccountRoot as AccountRootReader,
      getCurrentCommitment: pinnedReader,
      ...(hasGetProvider && getProvider !== undefined
        ? { getProvider: getProvider as AccountProofProviderResolver }
        : {}),
    })

    if (
      disposed ||
      activeTransitions > 0 ||
      transitionSeq !== pinnedSeq ||
      current === null ||
      current.revision !== pinnedRevision
    ) {
      throw new CommittedAccountSignerError(
        'stale_commitment',
        'Committed account proof changed during signer creation'
      )
    }

    return signer
  }

  return Object.freeze({
    getCurrentCommitment,
    load,
    invalidate,
    beginTransition,
    dispose,
    createSigner,
  })
}
