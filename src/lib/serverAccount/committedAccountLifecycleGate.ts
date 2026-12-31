export type AccountCommitmentTransitionHandle = {
  readonly finish: () => void
}

export type AccountCommitmentLifecycleGate = {
  readonly invalidate: () => void
  readonly beginTransition: () => AccountCommitmentTransitionHandle
  readonly dispose: () => void
}

export type CommittedAccountLifecycleErrorCode =
  | 'invalid_input'
  | 'invalid_commitment'
  | 'load_failed'
  | 'stale_load'
  | 'transition_in_progress'
  | 'invalidation_failed'
  | 'commitment_unavailable'
  | 'disposed'

export class CommittedAccountLifecycleError extends Error {
  readonly code: CommittedAccountLifecycleErrorCode

  constructor(code: CommittedAccountLifecycleErrorCode, message: string) {
    super(message)
    this.name = 'CommittedAccountLifecycleError'
    this.code = code
  }
}

export function classifyCommittedAccountLifecycleError(
  error: unknown
): CommittedAccountLifecycleErrorCode | null {
  return error instanceof CommittedAccountLifecycleError ? error.code : null
}

function suppressRejection(value: unknown): void {
  try {
    if (value instanceof Promise) {
      value.catch(() => undefined)
      return
    }
    if (
      value !== null &&
      (typeof value === 'object' || typeof value === 'function')
    ) {
      const then = (value as { then?: unknown }).then
      if (typeof then === 'function') {
        then.call(
          value,
          () => undefined,
          () => undefined
        )
      }
    }
  } catch {}
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invokeVoidSync(target: unknown, methodName: string): boolean {
  try {
    if (!isObjectLike(target)) return false
    const fn = target[methodName]
    if (typeof fn !== 'function') return false
    const result: unknown = fn.call(target)
    if (result !== undefined) {
      suppressRejection(result)
      return false
    }
    return true
  } catch {
    return false
  }
}

function invokeTransitionStart(
  target: unknown
): AccountCommitmentTransitionHandle | null {
  try {
    if (!isObjectLike(target)) return null
    const fn = target.beginTransition
    if (typeof fn !== 'function') return null
    const result: unknown = fn.call(target)
    if (result instanceof Promise) {
      result.catch(() => undefined)
      return null
    }
    if (!isObjectLike(result)) {
      suppressRejection(result)
      return null
    }
    const maybeThen = result.then
    if (typeof maybeThen === 'function') {
      suppressRejection(result)
      return null
    }
    const finish = result.finish
    if (typeof finish !== 'function') return null
    return {
      finish: () => {
        const res: unknown = finish.call(result)
        if (res !== undefined) {
          suppressRejection(res)
          throw new CommittedAccountLifecycleError(
            'invalidation_failed',
            'Account commitment transition completion must be synchronous'
          )
        }
      },
    }
  } catch {
    return null
  }
}

export function createCommitmentGateHelper(
  gate: AccountCommitmentLifecycleGate | undefined
) {
  const invalidateTeardown = (): void => {
    if (gate === undefined) return
    invokeVoidSync(gate, 'invalidate')
  }

  const disposeTeardown = (): void => {
    if (gate === undefined) return
    if (!invokeVoidSync(gate, 'dispose')) {
      invalidateTeardown()
    }
  }

  const invalidateForward = (): void => {
    if (gate === undefined) return
    if (!invokeVoidSync(gate, 'invalidate')) {
      throw new CommittedAccountLifecycleError(
        'invalidation_failed',
        'Account commitment invalidation failed'
      )
    }
  }

  const beginForwardTransition =
    (): AccountCommitmentTransitionHandle | null => {
      if (gate === undefined) return null
      const handle = invokeTransitionStart(gate)
      if (!handle) {
        invalidateTeardown()
        throw new CommittedAccountLifecycleError(
          'invalidation_failed',
          'Account commitment transition could not be started'
        )
      }
      return handle
    }

  const beginTeardownTransition =
    (): AccountCommitmentTransitionHandle | null => {
      if (gate === undefined) return null
      const handle = invokeTransitionStart(gate)
      if (!handle) {
        invalidateTeardown()
        return null
      }
      return handle
    }

  const finishTransitionSafe = (
    handle: AccountCommitmentTransitionHandle | null
  ): void => {
    if (handle === null) return
    try {
      handle.finish()
    } catch {
      invalidateTeardown()
    }
  }

  const finishTransitionForward = (
    handle: AccountCommitmentTransitionHandle | null
  ): void => {
    if (handle === null) return
    try {
      handle.finish()
    } catch {
      invalidateTeardown()
      throw new CommittedAccountLifecycleError(
        'invalidation_failed',
        'Account commitment transition completion failed'
      )
    }
  }

  return {
    invalidateTeardown,
    disposeTeardown,
    invalidateForward,
    beginForwardTransition,
    beginTeardownTransition,
    finishTransitionSafe,
    finishTransitionForward,
  }
}
