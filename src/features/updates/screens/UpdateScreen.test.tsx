import Module from 'node:module'
import path from 'node:path'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  downloadSelectedUpdate: vi.fn(),
  reload: vi.fn(),
  replace: vi.fn(),
  captureException: vi.fn(),
  isConnectivityError: vi.fn(() => false),
}))

vi.mock('react-native', () => ({
  View: 'View',
  ScrollView: 'ScrollView',
}))
vi.mock('lottie-react-native', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('LottieView', props),
}))
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ replace: mocks.replace }),
}))
vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))
vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ActionButton', props),
}))
vi.mock('@/components/ui/Button', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Button', props),
}))
vi.mock('@/components/ui/Loader', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Loader', props),
}))
vi.mock('@/components/ui/layout/Wrapper', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Wrapper', null, children),
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { text: '#ffffff', textAlt: '#999999' },
    fonts: { bold: 'Inter-Bold', semiBold: 'Inter-SemiBold' },
    fontSize: () => 16,
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/errorTracking', () => ({
  errorTracking: { captureException: mocks.captureException },
}))
vi.mock('@/lib/http/networkError', () => ({
  isConnectivityError: mocks.isConnectivityError,
}))
vi.mock('@/features/updates/lib/updates', () => ({
  downloadSelectedUpdate: mocks.downloadSelectedUpdate,
  hotUpdater: { reload: mocks.reload },
}))

import { ScrollView } from 'react-native'
import Button from '@/components/ui/Button'
import MyText from '@/components/ui/MyText'
import UpdateScreen, {
  formatUpdateError,
} from '@/features/updates/screens/UpdateScreen'

describe('formatUpdateError', () => {
  it('formats Error instances with name, message, and stack instead of "{}"', () => {
    const err = new Error('Could not prepare update')
    const output = formatUpdateError(err)
    expect(output).toContain('Error: Could not prepare update')
    expect(output).not.toBe('{}')
  })

  it('includes headline when stack omits it or is missing', () => {
    const withoutStack = new TypeError('Bad payload')
    withoutStack.stack = undefined
    expect(formatUpdateError(withoutStack)).toBe('TypeError: Bad payload')

    const jscStack = new TypeError('Bad payload')
    jscStack.stack = 'at download@app.js:12:4'
    expect(formatUpdateError(jscStack)).toBe(
      'TypeError: Bad payload\nat download@app.js:12:4'
    )
  })

  it('includes custom properties and nested causes without recursing infinitely', () => {
    const root = new Error('TLS handshake failed')
    root.stack = undefined
    const outer = Object.assign(new Error('Download failed', { cause: root }), {
      code: 'E_NET',
    })
    outer.stack = undefined
    const output = formatUpdateError(outer)
    expect(output).toContain('Error: Download failed')
    expect(output).toContain('"code": "E_NET"')
    expect(output).toContain('Caused by: Error: TLS handshake failed')

    const cyclic = new Error('Cycle')
    cyclic.stack = undefined
    ;(cyclic as Error & { cause?: unknown }).cause = cyclic
    expect(formatUpdateError(cyclic)).toBe(
      'Error: Cycle\nCaused by: [Circular]'
    )
  })

  it('safely formats circular plain objects and primitives', () => {
    const circular: Record<string, unknown> = { status: 500 }
    circular.self = circular
    const output = formatUpdateError(circular)
    expect(output).toContain('"status": 500')
    expect(output).toContain('"self": "[Circular]"')

    expect(formatUpdateError('plain message')).toBe('plain message')
    expect(formatUpdateError(null)).toBe('null')
    expect(formatUpdateError(undefined)).toBe('undefined')
  })
})

describe('UpdateScreen', () => {
  let renderer: ReactTestRenderer | null = null
  const moduleApi = Module as typeof Module & {
    _resolveFilename: (
      request: string,
      parent: unknown,
      isMain: boolean,
      options: unknown
    ) => string
  }
  const originalResolveFilename = moduleApi._resolveFilename

  beforeAll(() => {
    moduleApi._resolveFilename = function (request, parent, isMain, options) {
      if (request === '@/assets/lottie/error.json') {
        return path.resolve('src/assets/lottie/error.json')
      }
      return originalResolveFilename.call(
        this,
        request,
        parent,
        isMain,
        options
      )
    }
  })

  afterAll(() => {
    moduleApi._resolveFilename = originalResolveFilename
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isConnectivityError.mockReturnValue(false)
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('displays actual Error details when View error is tapped', async () => {
    mocks.downloadSelectedUpdate.mockRejectedValueOnce(
      new Error('Could not prepare update')
    )

    await act(async () => {
      renderer = create(<UpdateScreen />)
      await Promise.resolve()
    })

    const viewErrorButton = renderer!.root
      .findAllByType(Button)
      .find((button) =>
        button
          .findAllByType(MyText)
          .some((text) => text.props.children === 'viewError')
      )
    expect(viewErrorButton).toBeDefined()

    act(() => {
      viewErrorButton!.props.onPress()
    })

    const scrollView = renderer!.root.findByType(ScrollView)
    const errorText = scrollView.findByType(MyText).props.children as string
    expect(errorText).toContain('Error: Could not prepare update')
    expect(errorText).not.toBe('{}')
  })
})
