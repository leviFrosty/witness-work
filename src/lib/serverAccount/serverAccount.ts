import { getOnline } from '@/lib/http/online'
import { HttpError } from '@/lib/http/request'
import type {
  AccountStatus,
  ServerAccountInfo,
} from '@/lib/serverAccount/client'
import {
  CommittedAccountLifecycleError,
  createCommitmentGateHelper,
  type AccountCommitmentLifecycleGate,
} from '@/lib/serverAccount/committedAccountLifecycleGate'
import {
  type AccountSigningKey,
  deriveAccountSigningKey,
  signInboxLink,
} from '@/lib/serverAccount/keys'
import {
  AccountSessionError,
  type AccountSessionInfo,
  type AttestationProblem,
  type RekeyedTokens,
  toAccountSessionError,
} from '@/lib/serverAccount/session'

export type CachedServerAccount = {
  accountPub: string
  accountId: string | null

  status?: AccountStatus

  unavailableUntil?: number
}

export type ServerAccountStorage = {
  get: () => CachedServerAccount | null
  set: (value: CachedServerAccount | null) => void
}

export type ServerAccountSession = {
  accountId: string

  signInboxLink: (inboxId: string, ownerPub: string) => string
}

export type ServerAccountDeps = {
  sessions: {
    ensure: (
      accountKey: Uint8Array,
      call?: { retry?: boolean; accountId?: string }
    ) => Promise<AccountSessionInfo>
    forget: () => void
    close: () => Promise<void>
    changeKey: <T>(
      swap: () => Promise<T>,
      keys?: { from?: Uint8Array | null; to?: Uint8Array | null }
    ) => Promise<T>
    noteStatus?: (accountPub: string, status: AccountStatus) => void

    repoint?: (
      fromPub: string,
      toPub: string,
      tokens?: RekeyedTokens
    ) => Promise<boolean>
  }

  info?: (accountKey: Uint8Array) => Promise<ServerAccountInfo>
  storage: ServerAccountStorage

  lastAccount?: { get: () => string | null; set: (accountId: string) => void }
  now: () => number

  onKeyChanged?: () => void

  commitmentLifecycle?: AccountCommitmentLifecycleGate
}

export type ServerAccountCheck =
  | { state: AccountStatus; accountId: string }
  | { state: 'unavailable'; accountId: null }
  | {
      state: 'unverified'
      problem: AttestationProblem
      accountId: string | null
    }
  | { state: 'updateRequired'; accountId: string | null }
  | {
      state: 'offline' | 'unreachable'
      accountId: string | null
      lastStatus: AccountStatus | null
    }

export const ACCOUNTS_UNAVAILABLE_RETRY_MS = 24 * 60 * 60 * 1000

const isDisabled = (error: unknown) =>
  error instanceof HttpError && error.serverCode === 'disabled'

export function createServerAccount(deps: ServerAccountDeps) {
  const commitmentGate = createCommitmentGateHelper(deps.commitmentLifecycle)

  const noteLastAccount = (accountId: string) => {
    if (deps.lastAccount && deps.lastAccount.get() !== accountId)
      deps.lastAccount.set(accountId)
  }

  const cachedAtLaunch = deps.storage.get()?.accountId
  if (cachedAtLaunch && deps.lastAccount?.get() == null)
    noteLastAccount(cachedAtLaunch)

  const session = (
    key: AccountSigningKey,
    accountId: string
  ): ServerAccountSession => ({
    accountId,
    signInboxLink: (inboxId, ownerPub) =>
      signInboxLink(key, accountId, inboxId, ownerPub),
  })

  const remember = (
    key: AccountSigningKey,
    account: { accountId: string; status: AccountStatus }
  ) => {
    deps.storage.set({
      accountPub: key.publicKey,
      accountId: account.accountId,
      status: account.status,
    })
    noteLastAccount(account.accountId)
  }

  const markUnavailable = (key: AccountSigningKey) =>
    deps.storage.set({
      accountPub: key.publicKey,
      accountId: null,
      unavailableUntil: deps.now() + ACCOUNTS_UNAVAILABLE_RETRY_MS,
    })

  function cached(accountKey: Uint8Array): CachedServerAccount | null {
    const cachedAccount = deps.storage.get()
    return cachedAccount?.accountPub ===
      deriveAccountSigningKey(accountKey).publicKey
      ? cachedAccount
      : null
  }

  async function connect(
    accountKey: Uint8Array,
    call: { retry?: boolean; accountId?: string } = {}
  ): Promise<ServerAccountSession> {
    const key = deriveAccountSigningKey(accountKey)
    const stored = deps.storage.get()
    const lastKnownAccountId =
      stored?.accountId ?? deps.lastAccount?.get() ?? null
    const known = stored?.accountPub === key.publicKey ? stored : null
    const needsTransition =
      !stored ||
      stored.accountPub !== key.publicKey ||
      stored.accountId === null ||
      (call.accountId !== undefined &&
        lastKnownAccountId !== null &&
        lastKnownAccountId !== call.accountId)
    const transition = needsTransition
      ? commitmentGate.beginForwardTransition()
      : null
    if (
      !call.retry &&
      known &&
      !known.accountId &&
      (known.unavailableUntil ?? 0) > deps.now()
    ) {
      commitmentGate.finishTransitionSafe(transition)
      throw new AccountSessionError('unavailable', {
        serverCode: 'disabled',
      })
    }
    try {
      const opened = await deps.sessions.ensure(accountKey, call)
      if (
        !transition &&
        ((known?.accountId && known.accountId !== opened.accountId) ||
          (lastKnownAccountId !== null &&
            lastKnownAccountId !== opened.accountId))
      ) {
        commitmentGate.invalidateForward()
      }
      if (
        known?.accountId !== opened.accountId ||
        known.status !== opened.status
      )
        remember(key, opened)
      else noteLastAccount(opened.accountId)
      commitmentGate.finishTransitionForward(transition)
      return session(key, opened.accountId)
    } catch (error) {
      commitmentGate.finishTransitionSafe(transition)
      if (error instanceof CommittedAccountLifecycleError) throw error
      if (isDisabled(error)) markUnavailable(key)
      const sessionError = toAccountSessionError(error)
      if (
        sessionError.failure === 'keyRetired' ||
        sessionError.failure === 'signedOut'
      ) {
        commitmentGate.invalidateTeardown()
      }
      throw sessionError
    }
  }

  async function ensure(
    accountKey: Uint8Array
  ): Promise<ServerAccountSession | null> {
    try {
      return await connect(accountKey)
    } catch {
      return null
    }
  }

  function noteStatus(accountPub: string, status: AccountStatus) {
    const known = deps.storage.get()
    if (
      known?.accountPub !== accountPub ||
      !known.accountId ||
      known.status === status
    )
      return
    deps.storage.set({ ...known, status })
  }

  function forget() {
    commitmentGate.invalidateTeardown()
    deps.storage.set(null)
    deps.sessions.forget()
  }

  async function close(): Promise<void> {
    const transition = commitmentGate.beginTeardownTransition()
    try {
      await deps.sessions.close().catch(() => undefined)
      deps.storage.set(null)
    } finally {
      commitmentGate.finishTransitionSafe(transition)
    }
  }

  async function changeKey<T>(
    swap: () => Promise<T>,
    keys?: { from?: Uint8Array | null; to?: Uint8Array | null }
  ): Promise<T> {
    const transition = commitmentGate.beginForwardTransition()
    try {
      const result = await deps.sessions.changeKey(async () => {
        deps.storage.set(null)
        return swap()
      }, keys)
      commitmentGate.finishTransitionForward(transition)
      deps.onKeyChanged?.()
      return result
    } catch (error) {
      commitmentGate.finishTransitionSafe(transition)
      throw error
    }
  }

  async function rekeyed(
    fromKey: Uint8Array,
    toKey: Uint8Array,
    {
      accountId,
      tokens,
    }: {
      accountId: string
      tokens?: RekeyedTokens
    }
  ): Promise<void> {
    const transition = commitmentGate.beginForwardTransition()
    try {
      const from = deriveAccountSigningKey(fromKey).publicKey
      const to = deriveAccountSigningKey(toKey).publicKey
      await deps.sessions.repoint?.(from, to, tokens)
      const known = deps.storage.get()
      deps.storage.set({
        accountPub: to,
        accountId,
        ...(known?.accountId === accountId &&
          known.status && { status: known.status }),
      })
      noteLastAccount(accountId)
      commitmentGate.finishTransitionForward(transition)
    } catch (error) {
      commitmentGate.finishTransitionSafe(transition)
      throw error
    }
  }

  const lastAccountId = (): string | null => deps.lastAccount?.get() ?? null

  function failedCheck(
    accountKey: Uint8Array,
    error: unknown
  ): ServerAccountCheck {
    const failure = toAccountSessionError(error)
    const known = cached(accountKey)
    if (failure.failure === 'unavailable')
      return { state: 'unavailable', accountId: null }
    if (failure.failure === 'attestation')
      return {
        state: 'unverified',
        problem: failure.attestation ?? 'failed',
        accountId: known?.accountId ?? null,
      }
    if (failure.failure === 'upgrade')
      return { state: 'updateRequired', accountId: known?.accountId ?? null }
    const noConnection =
      (failure.failure === 'offline' || failure.failure === 'cancelled') &&
      getOnline() !== true
    return {
      state: noConnection ? 'offline' : 'unreachable',
      accountId: known?.accountId ?? null,
      lastStatus: known?.status ?? null,
    }
  }

  async function check(
    accountKey: Uint8Array,
    call: { retry?: boolean } = {}
  ): Promise<ServerAccountCheck> {
    let account: ServerAccountSession
    try {
      account = await connect(accountKey, call)
    } catch (error) {
      if (error instanceof CommittedAccountLifecycleError) throw error
      return failedCheck(accountKey, error)
    }
    if (!deps.info) {
      const status = cached(accountKey)?.status ?? 'active'
      return { state: status, accountId: account.accountId }
    }
    const key = deriveAccountSigningKey(accountKey)
    try {
      const info = await deps.info(accountKey)
      if (
        info.accountId !== account.accountId ||
        info.accountPub !== key.publicKey
      ) {
        commitmentGate.invalidateForward()
      }
      remember(key, info)
      deps.sessions.noteStatus?.(key.publicKey, info.status)
      return { state: info.status, accountId: info.accountId }
    } catch (error) {
      if (error instanceof CommittedAccountLifecycleError) throw error
      if (isDisabled(error)) markUnavailable(key)
      const failure = toAccountSessionError(error).failure
      if (failure === 'keyRetired' || failure === 'signedOut')
        commitmentGate.invalidateTeardown()
      return failedCheck(accountKey, error)
    }
  }

  return {
    connect,
    ensure,
    forget,
    close,
    changeKey,
    rekeyed,
    lastAccountId,
    cached,
    check,
    noteStatus,
  }
}
