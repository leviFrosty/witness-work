import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import * as Crypto from 'expo-crypto'
import apis from '@/constants/apis'
import { fromB64u } from '@/lib/bytes'
import { createGuestSpacesClient } from '@/lib/sharedSpaces/client'
import {
  GUEST_LINK_PATH,
  type GuestLink,
  guestLinkFragment,
  parseGuestLinkFragment,
} from '@/lib/sharedSpaces/scopes'
import {
  guestLaunch,
  guestPageAddress,
  showGuestLink,
} from '@/features/territories/guest/launch'
import {
  createGuestSession,
  type GuestSession,
  type GuestSessionState,
} from '@/features/territories/guest/session'
import {
  createGuestLinkStore,
  type GuestLinkStore,
  type GuestStorage,
} from '@/features/territories/guest/store'
import { pollDelay } from '@/features/territories/guest/timing'

const randomBytes = (length: number) =>
  globalThis.crypto.getRandomValues(new Uint8Array(length))

function browserStorage(): GuestStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function linkToOpen(store: GuestLinkStore): GuestLink | null {
  const fragment = guestLaunch.take()
  if (fragment) return parseGuestLinkFragment(fragment)
  const current = store.current()
  const saved = current ? store.load(current) : null
  if (!saved) return null
  try {
    const linkSecret = fromB64u(saved.secret)
    return linkSecret.length === 32
      ? { spaceId: saved.spaceId, linkId: saved.linkId, linkSecret }
      : null
  } catch {
    return null
  }
}

type Opened = { session: GuestSession; fragment: string; url: string }

function openSession(): Opened | null {
  const store = createGuestLinkStore(browserStorage())
  const link = linkToOpen(store)
  if (!link) {
    showGuestLink(null)
    return null
  }
  const fragment = guestLinkFragment(link)
  showGuestLink(fragment)
  return {
    fragment,
    url: `${window.location.origin}${GUEST_LINK_PATH}#${fragment}`,
    session: createGuestSession({
      link,
      client: createGuestSpacesClient({ baseUrl: apis.spaces }),
      store,
      now: Date.now,
      randomBytes,
      randomUUID: () => Crypto.randomUUID(),
    }),
  }
}

const CLOSED: readonly GuestSessionState['status'][] = [
  'ended',
  'expired',
  'forgotten',
]

const NO_LINK: GuestSessionState = {
  status: 'invalid',
  offline: false,
  queued: 0,
  lost: 0,
  refused: 0,
  keys: null,
  records: new Map(),
  guest: null,
  next: {},
  streetId: null,
  from: null,
  title: null,
  joined: false,
  firstRecordSent: false,
}

const LOADING_LINK: GuestSessionState = {
  ...NO_LINK,
  status: 'loading',
}

const getLoadingState = () => LOADING_LINK
const getNoLinkState = () => NO_LINK

const noSubscription = () => () => {}

const isVisible = () =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden'

export default function useGuestSession(): {
  session: GuestSession | null
  state: GuestSessionState

  linkUrl: string | null
} {
  const initialized = useRef(false)
  const [opened, setOpened] = useState<Opened | null | undefined>(undefined)

  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    setOpened(openSession())
  }, [])

  const session = opened?.session ?? null
  const activity = useRef(0)
  const state = useSyncExternalStore(
    session ? session.subscribe : noSubscription,
    session
      ? session.getState
      : opened === undefined
        ? getLoadingState
        : getNoLinkState
  )

  useEffect(() => {
    if (!session) return
    activity.current = Date.now()
    void session.start()
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      clearTimeout(timer)
      const delay = pollDelay({
        visible: isVisible(),
        idleMs: Date.now() - activity.current,
      })
      if (delay === null) return
      timer = setTimeout(() => {
        session.checkExpiry()
        void session.sync().finally(schedule)
      }, delay)
    }
    const wake = () => {
      if (!isVisible()) return clearTimeout(timer)
      session.checkExpiry()
      void session.sync().finally(schedule)
    }
    const active = () => {
      const wasIdle = pollDelay({
        visible: true,
        idleMs: Date.now() - activity.current,
      })
      activity.current = Date.now()
      if (wasIdle !== pollDelay({ visible: true, idleMs: 0 })) schedule()
    }
    schedule()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    window.addEventListener('pointerdown', active, true)
    window.addEventListener('keydown', active, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
      window.removeEventListener('pointerdown', active, true)
      window.removeEventListener('keydown', active, true)
    }
  }, [session])

  const closed = CLOSED.includes(state.status)
  useEffect(() => {
    if (!opened) return
    if (closed) return showGuestLink(null)
    const another = () => {
      const shown = guestPageAddress(window.location.href)?.fragment
      if (shown && shown !== opened.fragment) window.location.reload()
    }
    window.addEventListener('hashchange', another)
    return () => window.removeEventListener('hashchange', another)
  }, [opened, closed])

  const expiresAt = session?.expiresAt()
  useEffect(() => {
    if (!session || expiresAt === undefined) return
    const left = expiresAt - session.corrected()
    if (left > 2 ** 31 - 1) return
    const timer = setTimeout(() => session.checkExpiry(), Math.max(0, left))
    return () => clearTimeout(timer)
  }, [session, expiresAt])

  return {
    session,
    state,
    linkUrl:
      opened && !closed && state.status !== 'invalid' ? opened.url : null,
  }
}
