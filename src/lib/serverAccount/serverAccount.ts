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
  type AccountCommitmentTransitionHandle,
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

  const initialStored = deps.storage.get()
  let observedStorage = initialStored
  function storeIdentity(value: CachedServerAccount | null) {
    deps.storage.set(value)
    observedStorage = value
  }
  const matchesObservedIdentity = (value: CachedServerAccount | null) =>
    value?.accountPub === observedStorage?.accountPub &&
    value?.accountId === observedStorage?.accountId &&
    value?.unavailableUntil === observedStorage?.unavailableUntil

  const cachedAtLaunch = initialStored?.accountId
  if (cachedAtLaunch && deps.lastAccount?.get() == null)
    noteLastAccount(cachedAtLaunch)

  let lifecycleGeneration = 0
  let operationSeq = 0
  let lastIdentityCommitSeq = 0
  let lastStatusWriteSeq = 0
  let lastSessionRefusalSeq = 0
  let liveAccountPub: string | null = initialStored?.accountPub ?? null
  let liveAccountId: string | null = initialStored?.accountId ?? null
  let activeConnects = 0
  const activeMutationGenerations = new Set<number>()
  type ActiveTransitionEntry = {
    readonly release: () => void
    readonly kind: 'connect' | 'mutation'
    readonly opSeq: number | null
  }
  const activeTransitionEntries = new Set<ActiveTransitionEntry>()

  const isMutationActive = () =>
    activeMutationGenerations.has(lifecycleGeneration)

  type ManagedTransition = {
    readonly isActive: () => boolean
    readonly finishForward: () => void
    readonly finishSafe: () => void
  }

  const trackTransition = (
    handle: AccountCommitmentTransitionHandle | null,
    kind: 'connect' | 'mutation',
    opSeq: number | null = null
  ): ManagedTransition => {
    if (handle === null) {
      return {
        isActive: () => false,
        finishForward: () => undefined,
        finishSafe: () => undefined,
      }
    }
    let finished = false
    const finishSafe = () => {
      if (finished) return
      finished = true
      activeTransitionEntries.delete(entry)
      commitmentGate.finishTransitionSafe(handle)
    }
    const finishForward = () => {
      if (finished) return
      finished = true
      activeTransitionEntries.delete(entry)
      commitmentGate.finishTransitionForward(handle)
    }
    const entry: ActiveTransitionEntry = { release: finishSafe, kind, opSeq }
    activeTransitionEntries.add(entry)
    return { isActive: () => !finished, finishForward, finishSafe }
  }

  const releaseConnectTransitions = (except?: () => void) => {
    for (const entry of [...activeTransitionEntries]) {
      if (entry.kind === 'connect' && entry.release !== except) entry.release()
    }
  }

  const releaseOlderConnectTransitions = (
    beforeOpSeq: number,
    except?: () => void
  ) => {
    for (const entry of [...activeTransitionEntries]) {
      if (
        entry.kind === 'connect' &&
        entry.release !== except &&
        entry.opSeq !== null &&
        entry.opSeq < beforeOpSeq
      ) {
        entry.release()
      }
    }
  }

  const advanceLifecycle = (
    nextPub: string | null,
    nextAccountId: string | null,
    keepTransition?: () => void
  ): number => {
    lifecycleGeneration += 1
    liveAccountPub = nextPub
    liveAccountId = nextAccountId
    lastIdentityCommitSeq = 0
    lastStatusWriteSeq = 0
    activeConnects = 0
    releaseConnectTransitions(keepTransition)
    return lifecycleGeneration
  }

  const isPostConnectStale = (
    outcome: Extract<ConnectOutcome, { ok: true }>
  ): boolean => {
    if (
      isMutationActive() ||
      lifecycleGeneration !== outcome.generation ||
      outcome.opSeq < lastSessionRefusalSeq
    )
      return true
    const current = deps.storage.get()
    return (
      !current ||
      current.accountPub !== outcome.keyPub ||
      current.accountId !== outcome.session.accountId
    )
  }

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
    liveAccountPub = key.publicKey
    liveAccountId = account.accountId
    storeIdentity({
      accountPub: key.publicKey,
      accountId: account.accountId,
      status: account.status,
    })
    noteLastAccount(account.accountId)
  }

  const markUnavailable = (key: AccountSigningKey) => {
    let now: number
    try {
      now = deps.now()
    } catch {
      return
    }
    liveAccountPub = key.publicKey
    liveAccountId = null
    storeIdentity({
      accountPub: key.publicKey,
      accountId: null,
      unavailableUntil: now + ACCOUNTS_UNAVAILABLE_RETRY_MS,
    })
  }

  function cached(accountKey: Uint8Array): CachedServerAccount | null {
    const cachedAccount = deps.storage.get()
    return cachedAccount?.accountPub ===
      deriveAccountSigningKey(accountKey).publicKey
      ? cachedAccount
      : null
  }

  type ConnectOutcome =
    | {
        ok: true
        session: ServerAccountSession
        generation: number
        opSeq: number
        keyPub: string
      }
    | { ok: false; stale: true }
    | { ok: false; stale: false; error: unknown }

  function recordSessionFailure(
    key: AccountSigningKey,
    opSeq: number,
    error: unknown
  ) {
    const sessionError = toAccountSessionError(error)
    const ended =
      sessionError.failure === 'keyRetired' ||
      sessionError.failure === 'signedOut'
    const disabled = isDisabled(error)
    if (ended || disabled) {
      lastSessionRefusalSeq = opSeq
      releaseOlderConnectTransitions(opSeq)
      if (ended) commitmentGate.invalidateTeardown()
      if (disabled) markUnavailable(key)
    }
    return sessionError
  }

  async function connectInternal(
    accountKey: Uint8Array,
    call: { retry?: boolean; accountId?: string } = {}
  ): Promise<ConnectOutcome> {
    const key = deriveAccountSigningKey(accountKey)
    if (isMutationActive()) {
      return { ok: false, stale: true }
    }
    const stored = deps.storage.get()
    if (!matchesObservedIdentity(stored)) {
      advanceLifecycle(stored?.accountPub ?? null, stored?.accountId ?? null)
      try {
        commitmentGate.invalidateForward()
        observedStorage = stored
      } catch (error) {
        return { ok: false, stale: false, error }
      }
    }
    const lastKnownAccountId =
      stored?.accountId ?? deps.lastAccount?.get() ?? null
    const known = stored?.accountPub === key.publicKey ? stored : null
    const effectiveLivePub =
      activeConnects > 0 ? liveAccountPub : stored?.accountPub
    const targetAccountId =
      activeConnects > 0 ? liveAccountId : stored?.accountId
    const isIdentitySwitch =
      effectiveLivePub !== key.publicKey ||
      (call.accountId !== undefined && targetAccountId !== call.accountId)
    const needsTransition =
      !stored ||
      stored.accountPub !== key.publicKey ||
      stored.accountId === null ||
      (call.accountId !== undefined &&
        lastKnownAccountId !== null &&
        lastKnownAccountId !== call.accountId) ||
      isIdentitySwitch
    const opSeq = ++operationSeq
    let managed: ManagedTransition
    try {
      managed = trackTransition(
        needsTransition ? commitmentGate.beginForwardTransition() : null,
        'connect',
        opSeq
      )
    } catch (error) {
      return { ok: false, stale: false, error }
    }
    if (!call.retry && known && !known.accountId) {
      let now: number
      try {
        now = deps.now()
      } catch (error) {
        managed.finishSafe()
        return { ok: false, stale: false, error }
      }
      if ((known.unavailableUntil ?? 0) > now) {
        managed.finishSafe()
        return {
          ok: false,
          stale: false,
          error: new AccountSessionError('unavailable', {
            serverCode: 'disabled',
          }),
        }
      }
    }
    const startGeneration = isIdentitySwitch
      ? advanceLifecycle(
          key.publicKey,
          call.accountId ?? null,
          managed.finishSafe
        )
      : lifecycleGeneration
    if (!isIdentitySwitch) {
      liveAccountPub = key.publicKey
      if (call.accountId !== undefined && liveAccountId === null) {
        liveAccountId = call.accountId
      }
    }
    const identitySeqAtStart = lastIdentityCommitSeq
    activeConnects += 1

    const isStorageCompatibleWithStart = (
      currentStored: CachedServerAccount | null
    ): boolean => {
      if (!matchesObservedIdentity(currentStored)) return false
      if (currentStored === null) return stored === null
      if (currentStored.accountPub === key.publicKey) {
        if (currentStored.accountId === null) return true
        if (known?.accountId != null)
          return currentStored.accountId === known.accountId
        return (
          lastIdentityCommitSeq > identitySeqAtStart &&
          currentStored.accountId === liveAccountId
        )
      }
      return (
        stored !== null &&
        currentStored.accountPub === stored.accountPub &&
        currentStored.accountId === stored.accountId
      )
    }

    const isConnectStale = () =>
      isMutationActive() ||
      lifecycleGeneration !== startGeneration ||
      opSeq < lastSessionRefusalSeq ||
      !isStorageCompatibleWithStart(deps.storage.get())

    try {
      const opened = await deps.sessions.ensure(accountKey, call)
      if (isConnectStale()) {
        managed.finishSafe()
        return { ok: false, stale: true }
      }
      if (
        liveAccountId !== null &&
        liveAccountId !== opened.accountId &&
        opSeq < lastIdentityCommitSeq
      ) {
        managed.finishSafe()
        return { ok: false, stale: true }
      }
      const latestStored = deps.storage.get()
      const latestKnown =
        latestStored?.accountPub === key.publicKey ? latestStored : null
      const liveAccountIdDrift =
        (known?.accountId != null && known.accountId !== opened.accountId) ||
        (liveAccountId !== null && liveAccountId !== opened.accountId)
      const driftedAccountId =
        liveAccountIdDrift ||
        (latestKnown?.accountId == null &&
          lastKnownAccountId !== null &&
          lastKnownAccountId !== opened.accountId)
      if (!managed.isActive() && driftedAccountId) {
        commitmentGate.invalidateForward()
      }
      const establishing =
        liveAccountId === null || latestKnown?.accountId == null || call.retry
      let resultGeneration = startGeneration
      if (liveAccountIdDrift) {
        resultGeneration = advanceLifecycle(
          key.publicKey,
          opened.accountId,
          managed.finishSafe
        )
      }
      liveAccountPub = key.publicKey
      liveAccountId = opened.accountId
      if (opSeq > lastIdentityCommitSeq) {
        lastIdentityCommitSeq = opSeq
      }
      const wroteStatus =
        latestKnown?.accountId !== opened.accountId ||
        (latestKnown.status !== opened.status &&
          opSeq >= lastIdentityCommitSeq &&
          opSeq >= lastStatusWriteSeq)
      if (wroteStatus) {
        remember(key, opened)
        if (opSeq > lastStatusWriteSeq) lastStatusWriteSeq = opSeq
      } else {
        noteLastAccount(opened.accountId)
        if (establishing && opSeq > lastStatusWriteSeq) {
          lastStatusWriteSeq = opSeq
        }
      }
      if (establishing) {
        releaseOlderConnectTransitions(opSeq, managed.finishSafe)
      }
      managed.finishForward()
      return {
        ok: true,
        session: session(key, opened.accountId),
        generation: resultGeneration,
        opSeq,
        keyPub: key.publicKey,
      }
    } catch (error) {
      managed.finishSafe()
      if (error instanceof CommittedAccountLifecycleError) {
        return { ok: false, stale: false, error }
      }
      if (isConnectStale() || opSeq < lastIdentityCommitSeq) {
        return { ok: false, stale: true }
      }
      const sessionError = recordSessionFailure(key, opSeq, error)
      if (lifecycleGeneration === startGeneration && activeConnects <= 1) {
        const currentStored = deps.storage.get()
        liveAccountPub = currentStored?.accountPub ?? null
        liveAccountId = currentStored?.accountId ?? null
      }
      return { ok: false, stale: false, error: sessionError }
    } finally {
      if (lifecycleGeneration === startGeneration && activeConnects > 0) {
        activeConnects -= 1
      }
    }
  }

  async function connect(
    accountKey: Uint8Array,
    call: { retry?: boolean; accountId?: string } = {}
  ): Promise<ServerAccountSession> {
    const outcome = await connectInternal(accountKey, call)
    if (!outcome.ok) {
      if (outcome.stale) throw new AccountSessionError('cancelled')
      throw outcome.error
    }
    if (isPostConnectStale(outcome)) {
      throw new AccountSessionError('cancelled')
    }
    return outcome.session
  }

  async function ensure(
    accountKey: Uint8Array
  ): Promise<ServerAccountSession | null> {
    try {
      const outcome = await connectInternal(accountKey)
      if (!outcome.ok) return null
      if (isPostConnectStale(outcome)) {
        return null
      }
      return outcome.session
    } catch {
      return null
    }
  }

  function noteStatus(accountPub: string, status: AccountStatus) {
    if (
      isMutationActive() ||
      (activeConnects > 0 && liveAccountPub !== accountPub)
    )
      return
    const known = deps.storage.get()
    if (
      known?.accountPub !== accountPub ||
      !known.accountId ||
      known.status === status
    )
      return
    lastStatusWriteSeq = ++operationSeq
    deps.storage.set({ ...known, status })
  }

  function forget() {
    commitmentGate.invalidateTeardown()
    advanceLifecycle(null, null)
    storeIdentity(null)
    deps.sessions.forget()
  }

  async function close(): Promise<void> {
    const managed = trackTransition(
      commitmentGate.beginTeardownTransition(),
      'mutation'
    )
    const closeGeneration = advanceLifecycle(null, null, managed.finishSafe)
    activeMutationGenerations.add(closeGeneration)
    try {
      await deps.sessions.close().catch(() => undefined)
      if (lifecycleGeneration === closeGeneration) {
        activeMutationGenerations.delete(closeGeneration)
        advanceLifecycle(null, null, managed.finishSafe)
        storeIdentity(null)
      }
    } finally {
      activeMutationGenerations.delete(closeGeneration)
      managed.finishSafe()
    }
  }

  async function changeKey<T>(
    swap: () => Promise<T>,
    keys?: { from?: Uint8Array | null; to?: Uint8Array | null }
  ): Promise<T> {
    const managed = trackTransition(
      commitmentGate.beginForwardTransition(),
      'mutation'
    )
    let activeGen = advanceLifecycle(null, null, managed.finishSafe)
    activeMutationGenerations.add(activeGen)
    try {
      const result = await deps.sessions.changeKey(async () => {
        if (lifecycleGeneration !== activeGen) {
          throw new AccountSessionError('cancelled')
        }
        activeMutationGenerations.delete(activeGen)
        activeGen = advanceLifecycle(null, null, managed.finishSafe)
        activeMutationGenerations.add(activeGen)
        storeIdentity(null)
        return swap()
      }, keys)
      if (lifecycleGeneration !== activeGen) {
        activeMutationGenerations.delete(activeGen)
        managed.finishSafe()
        throw new AccountSessionError('cancelled')
      }
      activeMutationGenerations.delete(activeGen)
      activeGen = advanceLifecycle(null, null, managed.finishSafe)
      managed.finishForward()
      deps.onKeyChanged?.()
      return result
    } catch (error) {
      activeMutationGenerations.delete(activeGen)
      if (lifecycleGeneration === activeGen) {
        const currentStored = deps.storage.get()
        advanceLifecycle(
          currentStored?.accountPub ?? null,
          currentStored?.accountId ?? null
        )
      }
      managed.finishSafe()
      throw error
    } finally {
      activeMutationGenerations.delete(activeGen)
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
    const managed = trackTransition(
      commitmentGate.beginForwardTransition(),
      'mutation'
    )
    const myGeneration = advanceLifecycle(null, null, managed.finishSafe)
    activeMutationGenerations.add(myGeneration)
    try {
      const from = deriveAccountSigningKey(fromKey).publicKey
      const to = deriveAccountSigningKey(toKey).publicKey
      if (lifecycleGeneration === myGeneration) {
        liveAccountPub = to
        liveAccountId = accountId
      }
      await deps.sessions.repoint?.(from, to, tokens)
      if (lifecycleGeneration !== myGeneration) {
        throw new AccountSessionError('cancelled')
      }
      const known = deps.storage.get()
      storeIdentity({
        accountPub: to,
        accountId,
        ...(known?.accountId === accountId &&
          known.status && { status: known.status }),
      })
      noteLastAccount(accountId)
      activeMutationGenerations.delete(myGeneration)
      managed.finishForward()
    } catch (error) {
      activeMutationGenerations.delete(myGeneration)
      if (lifecycleGeneration === myGeneration) {
        const currentStored = deps.storage.get()
        advanceLifecycle(
          currentStored?.accountPub ?? null,
          currentStored?.accountId ?? null
        )
      }
      managed.finishSafe()
      throw error
    } finally {
      activeMutationGenerations.delete(myGeneration)
    }
  }

  const lastAccountId = (): string | null => deps.lastAccount?.get() ?? null

  const staleCheck = (): ServerAccountCheck => ({
    state: getOnline() !== true ? 'offline' : 'unreachable',
    accountId: null,
    lastStatus: null,
  })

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
    if (isMutationActive()) return staleCheck()
    const key = deriveAccountSigningKey(accountKey)
    const outcome = await connectInternal(accountKey, call)
    if (!outcome.ok) {
      if (outcome.stale) return staleCheck()
      if (outcome.error instanceof CommittedAccountLifecycleError) {
        throw outcome.error
      }
      return failedCheck(accountKey, outcome.error)
    }
    const account = outcome.session
    const genAfterConnect = outcome.generation
    if (isPostConnectStale(outcome)) {
      return staleCheck()
    }
    if (!deps.info) {
      const status = deps.storage.get()?.status ?? 'active'
      return { state: status, accountId: account.accountId }
    }
    const infoSeq = ++operationSeq
    const isInfoSessionStale = () => {
      if (
        isMutationActive() ||
        lifecycleGeneration !== genAfterConnect ||
        infoSeq < lastSessionRefusalSeq
      ) {
        return true
      }
      const current = deps.storage.get()
      return (
        !current ||
        current.accountPub !== key.publicKey ||
        current.accountId !== account.accountId
      )
    }
    try {
      const info = await deps.info(accountKey)
      if (isInfoSessionStale() || infoSeq < lastStatusWriteSeq)
        return staleCheck()
      const driftedAccountId = info.accountId !== account.accountId
      const driftedPub = info.accountPub !== key.publicKey
      const opposingDrift =
        driftedAccountId || (info.accountPub !== '' && driftedPub)
      if (driftedAccountId || driftedPub) {
        if (infoSeq < lastIdentityCommitSeq) return staleCheck()
        commitmentGate.invalidateForward()
      }
      if (opposingDrift) {
        advanceLifecycle(key.publicKey, info.accountId)
      }
      if (infoSeq > lastIdentityCommitSeq) lastIdentityCommitSeq = infoSeq
      if (infoSeq > lastStatusWriteSeq) lastStatusWriteSeq = infoSeq
      remember(key, info)
      deps.sessions.noteStatus?.(key.publicKey, info.status)
      return { state: info.status, accountId: info.accountId }
    } catch (error) {
      if (error instanceof CommittedAccountLifecycleError) throw error
      if (isInfoSessionStale() || infoSeq < lastIdentityCommitSeq)
        return staleCheck()
      recordSessionFailure(key, infoSeq, error)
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
