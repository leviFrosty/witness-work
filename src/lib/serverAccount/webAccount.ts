import { sameBytes } from '@/lib/bytes'
import type { SignedRequest } from '@/lib/serverAccount/client'
import {
  createCommitmentGateHelper,
  type AccountCommitmentLifecycleGate,
  type AccountCommitmentTransitionHandle,
} from '@/lib/serverAccount/committedAccountLifecycleGate'
import { accountPubOf } from '@/lib/serverAccount/keys'
import type { OpenedSession } from '@/lib/serverAccount/sessionClient'
import {
  type AccountSessions,
  type SessionEndReason,
  sessionEndWipes,
} from '@/lib/serverAccount/session'
import type { WebAccountKey } from '@/lib/accountKey/webAccountKey'
import type { SessionTabs, WebTabMessage } from '@/lib/serverAccount/webTabs'
import { SIGNED_OUT_DATA } from '@/lib/webStorage/boot'

export const WEB_TICKET_LIFETIME_MS = 2 * 60 * 1000

export const WEB_CLOSE_WAIT_MS = 2_000

export const WEB_SIGN_OUT_FLUSH_MS = 5_000

export type WebAccountState =
  | { status: 'loading' }
  | { status: 'signedIn'; accountId: string }
  | {
      status: 'signedOut'
      ended: SessionEndReason | null
      changedAt?: number | null
      keptData: boolean
    }

export class WebSignInError extends Error {
  constructor(
    readonly reason:
      | 'cancelled'
      | 'wrongAccount'
      | 'otherAccount'
      | 'storage'
      | 'signUpPending'
      | 'keyHeld',
    options?: { cause?: unknown }
  ) {
    super(`web sign-in: ${reason}`, options)
    this.name = 'WebSignInError'
  }
}

export type WebSignIn = {
  accountId: string
  sessionId: string

  reload: boolean
}

export type KeyRetiredPending = { accountPub: string; changedAt: number | null }

export type WebAccountDeps = {
  sessions: Pick<
    AccountSessions,
    'adopt' | 'close' | 'forget' | 'receive' | 'ready'
  > & {
    snapshot: () => { accountId: string; sessionId?: string } | null
  }
  accountKey: Pick<
    WebAccountKey,
    'load' | 'peek' | 'save' | 'seal' | 'forget' | 'retire'
  >
  tabs: Pick<SessionTabs, 'publish' | 'subscribe'>

  owner: {
    read: () => Promise<string | null>

    write: (accountId: string | null) => Promise<void>
  }

  signUpKeyHeld?: (
    accountKey: Uint8Array
  ) => Promise<'signUpPending' | 'keyHeld' | null>

  hasLocalData: () => boolean | Promise<boolean>

  open: (
    ticket: string,
    accountKey: Uint8Array,
    signed: {
      signed?: SignedRequest
      onSigned: (signed: SignedRequest) => void
    }
  ) => Promise<OpenedSession>

  closeOpened: (accessToken: string) => Promise<void>

  markWipePending: () => Promise<void>

  wipe: () => Promise<void>

  afterSignInWipe?: () => Promise<void>
  reload: () => void

  onEnded?: (
    reason: SessionEndReason,
    outcome: 'wiped' | 'signIn' | 'keyChanged',
    from: { fromTab: boolean }
  ) => void

  keyRetiredPending: {
    read: () => Promise<KeyRetiredPending | null>
    write: (value: KeyRetiredPending | null) => Promise<void>
  }

  onKeyRetired?: (accountPub: string, changedAt: number | null) => Promise<void>

  onSignedIn?: (accountKey: Uint8Array, accountId: string) => void

  commitmentLifecycle?: AccountCommitmentLifecycleGate
  now?: () => number

  closeWaitMs?: number

  flushWaitMs?: number
}

export const WEB_SIGNED_IN_HINT_KEY = 'ww-web-signed-in'

function writeSignedInHint(signedIn: boolean) {
  try {
    if (typeof globalThis.localStorage === 'undefined') return
    if (signedIn) globalThis.localStorage.setItem(WEB_SIGNED_IN_HINT_KEY, '1')
    else globalThis.localStorage.removeItem(WEB_SIGNED_IN_HINT_KEY)
  } catch {}
}

function snapshotOpened(opened: OpenedSession): OpenedSession {
  return {
    accountId: opened.accountId,
    status: opened.status,
    sessionId: opened.sessionId,
    accessToken: opened.accessToken,
    accessExpiresAt: opened.accessExpiresAt,
    refreshToken: opened.refreshToken,
    sessionExpiresAt: opened.sessionExpiresAt,
  }
}

function tryAccountPubOf(key: Uint8Array): string | null {
  try {
    return accountPubOf(key)
  } catch {
    return null
  }
}

export function createWebAccount(deps: WebAccountDeps) {
  let state: WebAccountState = { status: 'loading' }
  const listeners = new Set<() => void>()
  let wiping: Promise<void> | null = null
  let signingOut: Promise<void> | null = null
  let terminalTeardown = false
  let localWipePending = false
  let wipeStarted = false
  let dirtyWipe = false
  let started: Promise<WebAccountState> | null = null
  const now = deps.now ?? Date.now
  const closeWaitMs = deps.closeWaitMs ?? WEB_CLOSE_WAIT_MS
  const flushWaitMs = deps.flushWaitMs ?? WEB_SIGN_OUT_FLUSH_MS
  const signOutHooks = new Set<() => Promise<unknown>>()
  const commitmentGate = createCommitmentGateHelper(deps.commitmentLifecycle)

  type TeardownKind =
    | 'localWipe'
    | 'tabReload'
    | 'ended'
    | 'rekeyed'
    | 'tabSignedIn'
  type ManagedTransition = {
    handle: AccountCommitmentTransitionHandle | null
    releaseSafe: () => void
    finishForward: () => void
    setReleasable: (releasable: boolean) => void
  }

  let lastOpen: {
    ticket: string
    accountKey: Uint8Array
    signed: SignedRequest
    until: number
  } | null = null
  let openGeneration = 0
  let openSeq = 0
  let authorizedSeq = 0
  let teardownEpoch = 0
  let lastTabSignInEpoch = 0
  let activeSessionId: string | null = null
  let authorizedSessionId: string | null = null
  let lastEndedEpoch = 0
  let lastTabReloadEpoch = 0
  let provisional:
    | (Pick<OpenedSession, 'sessionId' | 'accessToken'> & {
        attemptSeq: number
      })
    | null = null
  const releasableTransitions = new Set<ManagedTransition>()
  const pendingPreflights = new Map<number, Promise<void>>()
  const pendingPersistedKeeps = new Map<number, Promise<void>>()
  const epochWaiters = new Set<() => void>()
  const inFlightRetries = new Map<string, Set<number>>()
  const closedSessionIds = new Set<string>()
  let persistenceTail: Promise<void> = Promise.resolve()

  const notifyStateChange = () => {
    for (const wake of [...epochWaiters]) wake()
  }

  const runPersisted = <T>(work: () => Promise<T>): Promise<T> => {
    const run = persistenceTail.then(work, work)
    persistenceTail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  const settleWithin = (promise: Promise<unknown>, ms: number) =>
    new Promise<boolean>((resolve) => {
      let settled = false
      const done = (completed: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(completed)
      }
      const timer = setTimeout(() => done(false), ms)
      promise.then(
        () => done(true),
        () => done(true)
      )
    })

  const runSignOutHook = (hook: () => Promise<unknown>): Promise<unknown> => {
    try {
      return Promise.resolve(hook())
    } catch (error) {
      return Promise.reject(error)
    }
  }

  const clearLastOpen = () => {
    openGeneration += 1
    if (lastOpen) {
      lastOpen.accountKey.fill(0)
      lastOpen = null
    }
  }

  const wrapTransition = (
    handle: AccountCommitmentTransitionHandle | null,
    initiallyReleasable: boolean
  ): ManagedTransition => {
    const entry: ManagedTransition = {
      handle,
      releaseSafe: () => {
        if (entry.handle === null) return
        const current = entry.handle
        entry.handle = null
        releasableTransitions.delete(entry)
        commitmentGate.finishTransitionSafe(current)
      },
      finishForward: () => {
        if (entry.handle === null) return
        const current = entry.handle
        entry.handle = null
        releasableTransitions.delete(entry)
        commitmentGate.finishTransitionForward(current)
      },
      setReleasable: (releasable: boolean) => {
        if (entry.handle === null) return
        if (releasable) releasableTransitions.add(entry)
        else releasableTransitions.delete(entry)
      },
    }
    if (handle !== null && initiallyReleasable) {
      releasableTransitions.add(entry)
    }
    return entry
  }

  const beginManagedForwardTransition = (
    initiallyReleasable = false
  ): ManagedTransition =>
    wrapTransition(commitmentGate.beginForwardTransition(), initiallyReleasable)

  const beginManagedReadTeardownTransition = (): ManagedTransition =>
    wrapTransition(commitmentGate.beginTeardownTransition(), true)

  const releaseSupersededTransitions = (except?: ManagedTransition | null) => {
    for (const entry of [...releasableTransitions]) {
      if (entry === except) continue
      entry.releaseSafe()
    }
  }

  const cancelPendingOpens = (
    kind: TeardownKind,
    except?: ManagedTransition
  ) => {
    teardownEpoch += 1
    if (kind === 'tabReload') lastTabReloadEpoch = teardownEpoch
    if (!terminalTeardown) {
      if (kind === 'ended') lastEndedEpoch = teardownEpoch
      if (kind === 'tabSignedIn') lastTabSignInEpoch = teardownEpoch
    }
    authorizedSessionId = null
    if (kind === 'localWipe' || kind === 'tabReload' || kind === 'ended') {
      activeSessionId = null
    }
    if (kind === 'tabSignedIn' || kind === 'tabReload') provisional = null
    if (kind === 'ended' && !terminalTeardown) discardProvisional()
    clearLastOpen()
    releaseSupersededTransitions(except)
    notifyStateChange()
  }

  const isAttemptCurrent = (attemptSeq: number, startEpoch: number) =>
    !terminalTeardown &&
    wiping === null &&
    teardownEpoch === startEpoch &&
    attemptSeq >= authorizedSeq

  const waitForNewer = async (
    pending: Map<number, Promise<void>>,
    attemptSeq: number,
    startEpoch: number
  ): Promise<void> => {
    while (isAttemptCurrent(attemptSeq, startEpoch)) {
      const newer: Promise<void>[] = []
      for (const [seq, done] of pending) {
        if (seq > attemptSeq) newer.push(done)
      }
      if (newer.length === 0) return
      let wake!: () => void
      const interrupted = new Promise<void>((resolve) => {
        wake = resolve
      })
      epochWaiters.add(wake)
      try {
        await Promise.race([Promise.all(newer), interrupted])
      } finally {
        epochWaiters.delete(wake)
      }
    }
  }

  const isCurrentLiveSession = (
    opened: OpenedSession,
    adoptedHere = false
  ): boolean => {
    if (terminalTeardown || wiping !== null) return false
    if (
      activeSessionId === opened.sessionId ||
      authorizedSessionId === opened.sessionId
    )
      return true
    const snap = deps.sessions.snapshot()
    if (!snap) return false
    if (typeof snap.sessionId === 'string') {
      return snap.sessionId === opened.sessionId
    }
    return adoptedHere && snap.accountId === opened.accountId
  }

  const closeOnceIfNotLive = (opened: OpenedSession, adoptedHere = false) => {
    if (closedSessionIds.has(opened.sessionId)) return
    if (isCurrentLiveSession(opened, adoptedHere)) return
    revoke(opened)
  }

  function revoke(opened: Pick<OpenedSession, 'sessionId' | 'accessToken'>) {
    if (closedSessionIds.has(opened.sessionId)) return
    closedSessionIds.add(opened.sessionId)
    void deps.closeOpened(opened.accessToken).catch(() => undefined)
  }

  function discardProvisional() {
    const pending = provisional
    if (!pending) return
    provisional = null
    if (deps.sessions.snapshot()?.sessionId === pending.sessionId) {
      deps.sessions.forget()
    }
    revoke(pending)
  }

  async function closeCurrentSession() {
    const closingId = provisional?.sessionId ?? activeSessionId
    const wasLive =
      closingId && deps.sessions.snapshot()?.sessionId === closingId
    await deps.sessions.close({ waitMs: closeWaitMs })
    if (wasLive) {
      closedSessionIds.add(closingId)
      if (provisional?.sessionId === closingId) provisional = null
    }
    activeSessionId = null
  }

  const requireCurrentOpen = (
    attemptSeq: number,
    startEpoch: number,
    opened: OpenedSession
  ) => {
    if (isAttemptCurrent(attemptSeq, startEpoch)) return
    closeOnceIfNotLive(opened)
    throw new WebSignInError('cancelled')
  }

  const set = (next: WebAccountState) => {
    state = next
    if (next.status === 'signedIn') writeSignedInHint(true)
    else if (next.status === 'signedOut') writeSignedInHint(false)
    for (const listener of [...listeners]) listener()
  }

  function wipeAndReload(): Promise<void> {
    terminalTeardown = true
    localWipePending = true
    dirtyWipe = false
    cancelPendingOpens('localWipe')
    discardProvisional()
    commitmentGate.disposeTeardown()
    wiping ??= (async () => {
      writeSignedInHint(false)
      deps.accountKey.forget()
      try {
        await deps.markWipePending().catch(() => undefined)
        await settleWithin(persistenceTail, closeWaitMs)
        wipeStarted = true
        deps.tabs.publish({ type: 'wiped' })
        await deps.wipe()
      } finally {
        deps.reload()
      }
    })()
    return wiping
  }

  const signedOut = async (
    ended: SessionEndReason | null,
    changedAt?: number | null,
    guard?: { epoch: number; authSeq: number }
  ) => {
    const keptData = ![null, SIGNED_OUT_DATA].includes(
      await deps.owner.read().catch(() => null)
    )
    if (
      guard &&
      (terminalTeardown ||
        wiping !== null ||
        teardownEpoch !== guard.epoch ||
        authorizedSeq !== guard.authSeq)
    )
      return
    set({
      status: 'signedOut',
      ended,
      ...(ended === 'key_changed' && { changedAt: changedAt ?? null }),
      keptData: !dirtyWipe && keptData,
    })
  }

  async function decide(
    reason: SessionEndReason,
    ending: { accountPub: string; changedAt: number | null }
  ): Promise<void> {
    if (sessionEndWipes(reason)) {
      terminalTeardown = true
      localWipePending = true
    }
    const transition = commitmentGate.beginTeardownTransition()
    cancelPendingOpens(sessionEndWipes(reason) ? 'localWipe' : 'ended')
    try {
      if (reason === 'key_changed') await deps.keyRetiredPending.write(ending)
      else if (sessionEndWipes(reason)) await deps.markWipePending()
    } finally {
      commitmentGate.finishTransitionSafe(transition)
    }
  }

  async function forgetRetiredKey(
    pending: KeyRetiredPending,
    {
      atLaunch = false,
      isCurrent = () => !terminalTeardown && wiping === null,
      onBeforeRetire,
    }: {
      atLaunch?: boolean
      isCurrent?: () => boolean
      onBeforeRetire?: () => void
    } = {}
  ): Promise<'kept' | 'wipe' | 'stale' | 'superseded'> {
    const clear = () =>
      deps.keyRetiredPending.write(null).catch(() => undefined)
    const owner = await deps.owner.read().catch(() => null)
    if (!isCurrent()) return 'superseded'
    if (terminalTeardown || wiping || [null, SIGNED_OUT_DATA].includes(owner))
      return 'wipe'
    onBeforeRetire?.()
    const retired = await deps.accountKey.retire(pending.accountPub)
    if (!isCurrent()) return 'superseded'
    if (!retired && (await deps.accountKey.peek()) !== null) return 'stale'
    if (!isCurrent()) return 'superseded'
    const handled = Promise.resolve(
      deps.onKeyRetired?.(pending.accountPub, pending.changedAt)
    )
    if (atLaunch) {
      void handled.then(
        () => {
          if (isCurrent()) return clear()
          return undefined
        },
        () => undefined
      )
      return 'kept'
    }

    await handled
    if (!isCurrent()) return 'superseded'
    await clear()
    if (!isCurrent()) return 'superseded'
    return 'kept'
  }

  async function keyChanged(
    epoch: number,
    authSeq: number,
    transition: ManagedTransition
  ): Promise<void> {
    const isStillCurrent = () =>
      !terminalTeardown &&
      wiping === null &&
      teardownEpoch === epoch &&
      authorizedSeq === authSeq
    const pending = await deps.keyRetiredPending.read()
    if (!isStillCurrent()) return
    const outcome = pending
      ? await forgetRetiredKey(pending, {
          isCurrent: isStillCurrent,
          onBeforeRetire: () => transition.setReleasable(false),
        })
      : 'wipe'
    if (outcome === 'superseded' || !isStillCurrent()) return
    if (outcome !== 'kept') {
      if (wiping) return wiping
      if (!isStillCurrent()) return
      deps.onEnded?.('key_changed', 'wiped', { fromTab: false })
      return wipeAndReload()
    }
    if (!isStillCurrent()) return
    deps.tabs.publish({ type: 'keyRetired' })
    await signedOut('key_changed', pending?.changedAt, { epoch, authSeq })
    if (!isStillCurrent()) return
    deps.onEnded?.('key_changed', 'keyChanged', { fromTab: false })
  }

  function ended(reason: SessionEndReason, { fromTab }: { fromTab: boolean }) {
    if (reason === 'key_changed') {
      if (fromTab) {
        const transition = beginManagedReadTeardownTransition()
        cancelPendingOpens('ended', transition)
        const epoch = teardownEpoch
        const authSeq = authorizedSeq
        void signedOut(reason, undefined, { epoch, authSeq }).finally(() => {
          transition.releaseSafe()
        })
      } else {
        const transition = beginManagedReadTeardownTransition()
        cancelPendingOpens('ended', transition)
        const epoch = teardownEpoch
        const authSeq = authorizedSeq
        void keyChanged(epoch, authSeq, transition)
          .catch(() => {
            if (
              wiping !== null ||
              terminalTeardown ||
              teardownEpoch !== epoch ||
              authorizedSeq !== authSeq
            )
              return
            deps.onEnded?.('key_changed', 'wiped', { fromTab: false })
            return wipeAndReload()
          })
          .finally(() => {
            transition.releaseSafe()
          })
      }
      return
    }
    if (sessionEndWipes(reason)) {
      terminalTeardown = true
      localWipePending = true
      cancelPendingOpens('localWipe')
      commitmentGate.disposeTeardown()
      deps.onEnded?.(reason, 'wiped', { fromTab })

      void wipeAndReload()
      return
    }
    const transition = beginManagedReadTeardownTransition()
    cancelPendingOpens('ended', transition)
    const epoch = teardownEpoch
    const authSeq = authorizedSeq
    deps.onEnded?.(reason, 'signIn', { fromTab })
    void signedOut(reason, undefined, { epoch, authSeq }).finally(() => {
      transition.releaseSafe()
    })
  }

  function receive(message: WebTabMessage) {
    switch (message.type) {
      case 'tokens':
        deps.sessions.receive(message)
        return
      case 'ended':
        clearLastOpen()
        if (activeSessionId === message.sessionId) activeSessionId = null
        commitmentGate.invalidateTeardown()
        deps.sessions.receive(message)
        return
      case 'wiped':
        terminalTeardown = true
        dirtyWipe = false
        cancelPendingOpens('tabReload')
        commitmentGate.disposeTeardown()
        deps.accountKey.forget()
        deps.reload()
        return
      case 'signedIn': {
        const snapshot = deps.sessions.snapshot()
        const shouldReload =
          dirtyWipe ||
          state.status !== 'signedIn' ||
          snapshot === null ||
          snapshot.accountId !== state.accountId
        if (shouldReload) {
          const hadDirtyWipe = dirtyWipe
          dirtyWipe = false
          terminalTeardown = true
          cancelPendingOpens('tabReload')
          commitmentGate.disposeTeardown()
          if (hadDirtyWipe) {
            set({ status: 'loading' })
            deps.tabs.publish({ type: 'wiped' })
          }
          deps.reload()
        } else {
          cancelPendingOpens('tabSignedIn')
          commitmentGate.invalidateTeardown()
        }
        return
      }
      case 'keyRetired':
        terminalTeardown = true
        dirtyWipe = false
        cancelPendingOpens('tabReload')
        commitmentGate.disposeTeardown()
        deps.accountKey.forget()
        deps.reload()
        return
      case 'rekeyed':
        terminalTeardown = true
        dirtyWipe = false
        cancelPendingOpens('tabReload')
        commitmentGate.disposeTeardown()
        deps.reload()
    }
  }

  async function othersData(accountId: string): Promise<boolean> {
    try {
      const owner = await deps.owner.read()
      if (owner !== null)
        return owner !== SIGNED_OUT_DATA && owner !== accountId
      return await deps.hasLocalData()
    } catch {
      return true
    }
  }

  async function keep(
    keyCopy: Uint8Array,
    opened: OpenedSession,
    onStored: (() => Promise<void>) | undefined,
    keepData: boolean,
    attemptSeq: number,
    startEpoch: number
  ): Promise<WebSignIn> {
    const isKeepCurrent = () =>
      isAttemptCurrent(attemptSeq, startEpoch) &&
      !closedSessionIds.has(opened.sessionId)
    const keyPub = tryAccountPubOf(keyCopy)

    if (!isKeepCurrent()) {
      keyCopy.fill(0)
      closeOnceIfNotLive(opened)
      throw new WebSignInError('cancelled')
    }

    let resolvePreflight!: () => void
    const preflightPromise = new Promise<void>((resolve) => {
      resolvePreflight = resolve
    })
    let preflightFinished = false
    pendingPreflights.set(attemptSeq, preflightPromise)
    const finishPreflight = () => {
      if (preflightFinished) return
      preflightFinished = true
      pendingPreflights.delete(attemptSeq)
      resolvePreflight()
    }

    let adoptedSession = false
    let ownerWritten = false
    let keyWritten = false
    let wiped = false
    let switching = false
    const transitionState: { current: ManagedTransition | null } = {
      current: null,
    }

    const cleanupLateWriteAfterLocalWipe = async () => {
      if (!localWipePending || !wipeStarted) return
      await settleWithin(
        deps.markWipePending().catch(() => undefined),
        closeWaitMs
      )
      if (ownerWritten) {
        await settleWithin(
          deps.owner.write(null).catch(() => undefined),
          closeWaitMs
        )
      }
      if (keyWritten) {
        if (keyPub !== null) {
          await settleWithin(
            deps.accountKey.retire(keyPub).catch(() => undefined),
            closeWaitMs
          )
        }
        deps.accountKey.forget()
      }
      if (adoptedSession) {
        deps.sessions.forget()
      }
    }

    const interruptedByEnd = () =>
      lastEndedEpoch > startEpoch &&
      lastEndedEpoch > lastTabSignInEpoch &&
      lastEndedEpoch > lastTabReloadEpoch

    const canRollBack = () =>
      !terminalTeardown &&
      !localWipePending &&
      wiping === null &&
      lastTabSignInEpoch <= startEpoch

    const ownsInterruptedSwitch = () =>
      dirtyWipe && authorizedSeq === attemptSeq && canRollBack()

    const abortStaleKeep = (): never => {
      finishPreflight()
      const supersededByNewerSignIn = authorizedSeq > attemptSeq
      const signOutWillClose =
        adoptedSession && signingOut !== null && wiping === null && !wipeStarted

      if (
        adoptedSession &&
        provisional?.attemptSeq === attemptSeq &&
        !signOutWillClose &&
        (localWipePending || interruptedByEnd())
      ) {
        discardProvisional()
      }
      if (
        (keyWritten || adoptedSession) &&
        !supersededByNewerSignIn &&
        ((localWipePending && (signingOut === null || wipeStarted)) ||
          wiping !== null ||
          lastTabReloadEpoch > startEpoch)
      ) {
        deps.accountKey.forget()
      }
      let reloadingIntoAdopted = false
      if (ownsInterruptedSwitch()) {
        if (wiped && adoptedSession && !interruptedByEnd()) {
          dirtyWipe = false
          terminalTeardown = true
          commitmentGate.disposeTeardown()
          reloadingIntoAdopted = true
          provisional = null
          activeSessionId = opened.sessionId
          deps.tabs.publish({ type: 'wiped' })
          deps.reload()
        } else {
          void wipeAndReload().catch(() => undefined)
        }
      }
      if (
        provisional?.attemptSeq === attemptSeq &&
        !supersededByNewerSignIn &&
        !signOutWillClose
      ) {
        provisional = null
      }
      if (
        !reloadingIntoAdopted &&
        !signOutWillClose &&
        !(
          adoptedSession &&
          lastTabSignInEpoch > startEpoch &&
          !interruptedByEnd() &&
          !terminalTeardown &&
          wiping === null
        )
      ) {
        closeOnceIfNotLive(opened, adoptedSession)
      }
      throw new WebSignInError('cancelled')
    }

    try {
      let held: 'signUpPending' | 'keyHeld' | null
      try {
        held = (await deps.signUpKeyHeld?.(new Uint8Array(keyCopy))) ?? null
      } catch (error) {
        finishPreflight()
        if (!isKeepCurrent()) abortStaleKeep()
        closeOnceIfNotLive(opened)
        throw new WebSignInError('storage', { cause: error })
      }
      if (!isKeepCurrent()) abortStaleKeep()
      if (held) {
        finishPreflight()
        closeOnceIfNotLive(opened)
        throw new WebSignInError(held)
      }

      if (keepData) {
        const initialOtherData = await othersData(opened.accountId)
        if (!isKeepCurrent()) abortStaleKeep()
        if (initialOtherData) {
          finishPreflight()
          closeOnceIfNotLive(opened)
          throw new WebSignInError('otherAccount')
        }
      }

      await waitForNewer(pendingPreflights, attemptSeq, startEpoch)
      if (!isKeepCurrent()) abortStaleKeep()

      if (!keepData) {
        try {
          transitionState.current = beginManagedForwardTransition(true)
        } catch (error) {
          finishPreflight()
          closeOnceIfNotLive(opened)
          throw error
        }
        authorizedSeq = attemptSeq
        authorizedSessionId = opened.sessionId
        clearLastOpen()
        releaseSupersededTransitions(transitionState.current)
        notifyStateChange()
      }

      let resolvePersisted!: () => void
      const persistedDone = new Promise<void>((resolve) => {
        resolvePersisted = resolve
      })
      pendingPersistedKeeps.set(attemptSeq, persistedDone)

      const persistRun = runPersisted(async () => {
        try {
          if (!isKeepCurrent()) abortStaleKeep()

          const hasOtherAccountData = await othersData(opened.accountId)
          if (!isKeepCurrent()) abortStaleKeep()
          if (keepData && hasOtherAccountData) {
            closeOnceIfNotLive(opened)
            throw new WebSignInError('otherAccount')
          }

          if (keepData) {
            try {
              transitionState.current = beginManagedForwardTransition(false)
            } catch (error) {
              closeOnceIfNotLive(opened)
              throw error
            }
            authorizedSeq = attemptSeq
            authorizedSessionId = opened.sessionId
            clearLastOpen()
            releaseSupersededTransitions(transitionState.current)
            notifyStateChange()
          } else {
            transitionState.current?.setReleasable(false)
            releaseSupersededTransitions(transitionState.current)
          }

          switching = hasOtherAccountData || dirtyWipe
          const replacing =
            !switching &&
            deps.sessions.snapshot()?.accountId === opened.accountId

          let before: { owner: string | null } | null = null
          let hadSameKeyBefore = false
          const assertPersistenceCurrent = () => {
            if (!isKeepCurrent()) throw new WebSignInError('cancelled')
          }
          try {
            if (switching) {
              await closeCurrentSession()
              assertPersistenceCurrent()
              deps.accountKey.forget()
              await deps.markWipePending()
              dirtyWipe = true
              assertPersistenceCurrent()
              await deps.wipe()
              wiped = true
              assertPersistenceCurrent()
              await deps.afterSignInWipe?.()
              assertPersistenceCurrent()
            }

            const owner = wiped ? null : await deps.owner.read()
            assertPersistenceCurrent()
            const existingKey = switching
              ? null
              : await deps.accountKey.peek().catch(() => null)
            hadSameKeyBefore =
              existingKey !== null && sameBytes(existingKey, keyCopy)
            assertPersistenceCurrent()

            ownerWritten = true
            await deps.owner.write(opened.accountId)
            before = { owner }
            assertPersistenceCurrent()

            keyWritten = true
            if (switching) await deps.accountKey.seal(new Uint8Array(keyCopy))
            else await deps.accountKey.save(new Uint8Array(keyCopy))
            assertPersistenceCurrent()

            const adopted = await deps.sessions.adopt(
              new Uint8Array(keyCopy),
              opened,
              replacing ? { replace: { waitMs: closeWaitMs } } : undefined
            )
            if (adopted === 'saved') {
              adoptedSession = true
              provisional = {
                attemptSeq,
                sessionId: opened.sessionId,
                accessToken: opened.accessToken,
              }
            }
            assertPersistenceCurrent()
            if (adopted === 'failed')
              throw new Error('The session could not be saved')
            if (adopted !== 'saved') {
              throw new WebSignInError('cancelled')
            }

            await deps.keyRetiredPending.write(null).catch(() => undefined)
            assertPersistenceCurrent()
          } catch (error) {
            const cancelled = !isKeepCurrent()
            if (!cancelled) {
              if (authorizedSessionId === opened.sessionId)
                authorizedSessionId = null
              closeOnceIfNotLive(opened, adoptedSession)
            }

            if (canRollBack() && !adoptedSession) {
              if (keyWritten && !hadSameKeyBefore && keyPub !== null) {
                await deps.accountKey.retire(keyPub).catch(() => undefined)
              }
              if (
                before &&
                canRollBack() &&
                (isAttemptCurrent(attemptSeq, startEpoch) ||
                  before.owner === null ||
                  before.owner === SIGNED_OUT_DATA)
              ) {
                await deps.owner.write(before.owner).catch(() => undefined)
              }
            }
            if (localWipePending && wipeStarted) {
              await cleanupLateWriteAfterLocalWipe()
            }
            if (cancelled || terminalTeardown || teardownEpoch !== startEpoch) {
              abortStaleKeep()
            }
            if (ownsInterruptedSwitch()) {
              void wipeAndReload().catch(() => undefined)
            }
            if (error instanceof WebSignInError) throw error
            throw new WebSignInError('storage', { cause: error })
          }
        } finally {
          pendingPersistedKeeps.delete(attemptSeq)
          resolvePersisted()
        }
      })
      finishPreflight()
      await persistRun

      transitionState.current?.setReleasable(true)
      await waitForNewer(pendingPersistedKeeps, attemptSeq, startEpoch)
      if (!isKeepCurrent()) abortStaleKeep()

      if (onStored) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            Promise.resolve()
              .then(() => onStored())
              .catch(() => undefined),
            new Promise(
              (resolve) => (timer = setTimeout(resolve, closeWaitMs))
            ),
          ])
        } finally {
          clearTimeout(timer)
        }
        if (!isKeepCurrent()) abortStaleKeep()
      }
      const signedIn = {
        accountId: opened.accountId,
        sessionId: opened.sessionId,
        reload: switching,
      }
      if (switching) {
        terminalTeardown = true
        dirtyWipe = false
        provisional = null
        activeSessionId = opened.sessionId
        commitmentGate.disposeTeardown()
        set({ status: 'loading' })
        deps.tabs.publish({ type: 'wiped' })
        deps.reload()
        return signedIn
      }
      transitionState.current?.finishForward()
      if (!isKeepCurrent()) abortStaleKeep()
      activeSessionId = opened.sessionId
      deps.tabs.publish({ type: 'signedIn', sessionId: opened.sessionId })
      if (!isKeepCurrent()) abortStaleKeep()
      set({ status: 'signedIn', accountId: opened.accountId })
      if (!isKeepCurrent()) abortStaleKeep()
      provisional = null
      deps.onSignedIn?.(new Uint8Array(keyCopy), opened.accountId)
      return signedIn
    } finally {
      finishPreflight()
      transitionState.current?.releaseSafe()
      keyCopy.fill(0)
    }
  }

  return {
    async start(): Promise<WebAccountState> {
      if (started) return started
      clearLastOpen()
      const startEpoch = teardownEpoch
      const startAuthSeq = authorizedSeq
      const isStartCurrent = () =>
        !terminalTeardown &&
        !dirtyWipe &&
        wiping === null &&
        teardownEpoch === startEpoch &&
        authorizedSeq === startAuthSeq
      const transition = beginManagedReadTeardownTransition()
      started = (async () => {
        try {
          deps.tabs.subscribe(receive)
          const persisting = pendingPersistedKeeps.get(startAuthSeq)
          if (persisting) await persisting
          if (!isStartCurrent()) return state
          const [, , pendingResult] = await Promise.all([
            deps.accountKey.load(),
            deps.sessions.ready(),
            deps.keyRetiredPending.read().then(
              (value) => ({ ok: true as const, value }),
              () => ({ ok: false as const })
            ),
          ])
          if (!isStartCurrent()) return state

          if (!pendingResult.ok) {
            clearLastOpen()
            commitmentGate.invalidateTeardown()
            await signedOut(null, undefined, {
              epoch: startEpoch,
              authSeq: startAuthSeq,
            })
            return state
          }
          const pending = pendingResult.value
          if (pending) {
            clearLastOpen()
            commitmentGate.invalidateTeardown()
            const outcome = await forgetRetiredKey(pending, {
              atLaunch: true,
              isCurrent: isStartCurrent,
              onBeforeRetire: () => transition.setReleasable(false),
            }).catch(() => 'wipe' as const)
            if (outcome === 'superseded' || !isStartCurrent()) return state
            if (outcome === 'wipe') {
              if (!wiping)
                deps.onEnded?.('key_changed', 'wiped', { fromTab: false })
              void wipeAndReload()
              return state
            }
            if (outcome === 'stale')
              await deps.keyRetiredPending.write(null).catch(() => undefined)
            if (!isStartCurrent()) return state
            if (outcome === 'kept') {
              deps.sessions.forget()
              await signedOut('key_changed', pending.changedAt, {
                epoch: startEpoch,
                authSeq: startAuthSeq,
              })
              return state
            }
          }
          const session = deps.sessions.snapshot()
          const key = session ? await deps.accountKey.peek() : null
          if (!isStartCurrent()) return state
          if (session && key) {
            if (typeof session.sessionId === 'string') {
              activeSessionId = session.sessionId
            }
            set({ status: 'signedIn', accountId: session.accountId })
          } else {
            clearLastOpen()
            commitmentGate.invalidateTeardown()
            await signedOut(null, undefined, {
              epoch: startEpoch,
              authSeq: startAuthSeq,
            })
          }
          return state
        } finally {
          transition.releaseSafe()
        }
      })()
      return started
    },

    async openWebSessionWithTicket(
      ticket: string,
      accountKey: Uint8Array,
      {
        expectAccountId,
        onStored,
        keepData = false,
      }: {
        expectAccountId?: string
        onStored?: () => Promise<void>
        keepData?: boolean
      } = {}
    ): Promise<WebSignIn> {
      if (terminalTeardown || wiping !== null) {
        throw new WebSignInError('cancelled')
      }
      const keyCopy = new Uint8Array(accountKey)
      let handedToKeep = false
      const startEpoch = teardownEpoch
      const attemptSeq = ++openSeq
      try {
        const retry =
          lastOpen?.ticket === ticket &&
          sameBytes(lastOpen.accountKey, keyCopy) &&
          now() < lastOpen.until
            ? lastOpen.signed
            : undefined
        const attemptGeneration = ++openGeneration
        if (lastOpen && retry === undefined) {
          lastOpen.accountKey.fill(0)
          lastOpen = null
        }
        if (retry !== undefined) {
          const retries = inFlightRetries.get(ticket) ?? new Set<number>()
          retries.add(attemptSeq)
          inFlightRetries.set(ticket, retries)
        }
        let rawOpened: OpenedSession
        try {
          rawOpened = await deps.open(ticket, new Uint8Array(keyCopy), {
            signed: retry,
            onSigned: (signed) => {
              if (
                terminalTeardown ||
                wiping !== null ||
                teardownEpoch !== startEpoch ||
                openGeneration !== attemptGeneration ||
                attemptSeq < authorizedSeq
              )
                return
              if (lastOpen) lastOpen.accountKey.fill(0)
              lastOpen = {
                ticket,
                accountKey: new Uint8Array(keyCopy),
                signed,
                until: now() + WEB_TICKET_LIFETIME_MS,
              }
            },
          })
        } finally {
          const retries = inFlightRetries.get(ticket)
          retries?.delete(attemptSeq)
          if (retries?.size === 0) inFlightRetries.delete(ticket)
        }
        const opened = snapshotOpened(rawOpened)
        for (const seq of inFlightRetries.get(ticket) ?? []) {
          if (seq > attemptSeq) throw new WebSignInError('cancelled')
        }
        if (closedSessionIds.has(opened.sessionId)) {
          throw new WebSignInError('cancelled')
        }
        requireCurrentOpen(attemptSeq, startEpoch, opened)
        if (openGeneration === attemptGeneration) {
          clearLastOpen()
        }
        if (expectAccountId && opened.accountId !== expectAccountId) {
          closeOnceIfNotLive(opened)
          throw new WebSignInError('wrongAccount')
        }
        handedToKeep = true
        return await keep(
          keyCopy,
          opened,
          onStored,
          keepData,
          attemptSeq,
          startEpoch
        )
      } finally {
        if (!handedToKeep) keyCopy.fill(0)
      }
    },

    adoptSignupSession: (
      accountKey: Uint8Array,
      rawOpened: OpenedSession
    ): Promise<WebSignIn> => {
      const opened = snapshotOpened(rawOpened)
      const attemptSeq = ++openSeq
      const startEpoch = teardownEpoch
      if (closedSessionIds.has(opened.sessionId)) {
        return Promise.reject(new WebSignInError('cancelled'))
      }
      if (!isAttemptCurrent(attemptSeq, startEpoch)) {
        closeOnceIfNotLive(opened)
        return Promise.reject(new WebSignInError('cancelled'))
      }
      const keyCopy = new Uint8Array(accountKey)
      return keep(keyCopy, opened, undefined, false, attemptSeq, startEpoch)
    },

    signOut(): Promise<void> {
      signingOut ??= (async () => {
        terminalTeardown = true
        localWipePending = true
        const transition = commitmentGate.beginTeardownTransition()
        cancelPendingOpens('localWipe')
        writeSignedInHint(false)
        try {
          await deps.markWipePending().catch(() => undefined)
          let timer: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              Promise.allSettled(
                [...signOutHooks].map((hook) => runSignOutHook(hook))
              ),
              new Promise(
                (resolve) => (timer = setTimeout(resolve, flushWaitMs))
              ),
            ])
          } finally {
            clearTimeout(timer)
          }
          await settleWithin(persistenceTail, closeWaitMs)
          await closeCurrentSession().catch(() => undefined)
        } finally {
          try {
            await wipeAndReload()
          } finally {
            commitmentGate.finishTransitionSafe(transition)
          }
        }
      })()
      return signingOut
    },

    async wipeAfterDeletion(): Promise<void> {
      terminalTeardown = true
      localWipePending = true
      const transition = commitmentGate.beginTeardownTransition()
      cancelPendingOpens('localWipe')
      writeSignedInHint(false)
      try {
        await deps.markWipePending().catch(() => undefined)
      } finally {
        try {
          await wipeAndReload()
        } finally {
          commitmentGate.finishTransitionSafe(transition)
        }
      }
    },
    decide,

    beforeSignOut(hook: () => Promise<unknown>): () => void {
      signOutHooks.add(hook)
      return () => {
        signOutHooks.delete(hook)
      }
    },
    ended,

    rekeyed(): void {
      cancelPendingOpens('rekeyed')
      try {
        commitmentGate.invalidateForward()
      } finally {
        deps.tabs.publish({ type: 'rekeyed' })
      }
    },
    state: (): WebAccountState => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export type WebAccount = ReturnType<typeof createWebAccount>
