import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import useMediaQuery from '@/hooks/useMediaQuery'

type MockMediaQueryList = {
  media: string
  matches: boolean
  listeners: Set<() => void>
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
  setMatches: (next: boolean) => void
}

function createMediaQueryList(
  media: string,
  initial: boolean
): MockMediaQueryList {
  const listeners = new Set<() => void>()
  const list: MockMediaQueryList = {
    media,
    matches: initial,
    listeners,
    addEventListener(type, listener) {
      if (type === 'change') listeners.add(listener)
    },
    removeEventListener(type, listener) {
      if (type === 'change') listeners.delete(listener)
    },
    setMatches(next) {
      list.matches = next
      listeners.forEach((listener) => listener())
    },
  }
  return list
}

const originalWindow = globalThis.window
let root: ReactTestRenderer | undefined
const seen: boolean[] = []
const latest = () => seen[seen.length - 1]

function Probe({ query }: { query: string }) {
  seen.push(useMediaQuery(query))
  return null
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  seen.length = 0
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  if (originalWindow === undefined) {
    Reflect.deleteProperty(globalThis, 'window')
  } else {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    })
  }
})

describe('useMediaQuery', () => {
  it('returns false when matchMedia is unavailable', () => {
    Reflect.deleteProperty(globalThis, 'window')
    act(() => {
      root = create(<Probe query='(min-width: 600px)' />)
    })
    expect(latest()).toBe(false)
  })

  it('tracks the initial match and updates on change events', () => {
    const narrow = createMediaQueryList('(max-width: 600px)', true)
    Object.defineProperty(globalThis, 'window', {
      value: { matchMedia: () => narrow },
      configurable: true,
      writable: true,
    })

    act(() => {
      root = create(<Probe query='(max-width: 600px)' />)
    })
    expect(latest()).toBe(true)
    expect(narrow.listeners.size).toBe(1)

    act(() => narrow.setMatches(false))
    expect(latest()).toBe(false)

    act(() => root?.unmount())
    root = undefined
    expect(narrow.listeners.size).toBe(0)
  })

  it('updates state and swaps listeners when the query prop changes', () => {
    const lists = new Map<string, MockMediaQueryList>([
      ['(max-width: 600px)', createMediaQueryList('(max-width: 600px)', true)],
      [
        '(min-width: 1200px)',
        createMediaQueryList('(min-width: 1200px)', false),
      ],
    ])
    Object.defineProperty(globalThis, 'window', {
      value: { matchMedia: (query: string) => lists.get(query) },
      configurable: true,
      writable: true,
    })

    act(() => {
      root = create(<Probe query='(max-width: 600px)' />)
    })
    expect(latest()).toBe(true)
    expect(lists.get('(max-width: 600px)')?.listeners.size).toBe(1)

    act(() => {
      root?.update(<Probe query='(min-width: 1200px)' />)
    })
    expect(latest()).toBe(false)
    expect(lists.get('(max-width: 600px)')?.listeners.size).toBe(0)
    expect(lists.get('(min-width: 1200px)')?.listeners.size).toBe(1)

    act(() => lists.get('(min-width: 1200px)')?.setMatches(true))
    expect(latest()).toBe(true)
  })

  it('picks up changes that happen between initial read and listener attach', () => {
    const list = createMediaQueryList('(prefers-contrast: more)', false)
    const originalAdd = list.addEventListener
    list.addEventListener = (type, listener) => {
      list.matches = true
      originalAdd(type, listener)
    }
    Object.defineProperty(globalThis, 'window', {
      value: { matchMedia: () => list },
      configurable: true,
      writable: true,
    })

    act(() => {
      root = create(<Probe query='(prefers-contrast: more)' />)
    })
    expect(latest()).toBe(true)
  })
})
