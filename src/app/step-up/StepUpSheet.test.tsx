import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type {
  StepUpPrepared,
  StepUpReady,
  StepUpResult,
} from '@/lib/serverAccount/stepUp'

const mocks = vi.hoisted(() => ({
  clock: 1_000,
  prepare: vi.fn<() => Promise<StepUpPrepared>>(),
  isStale: vi.fn<(ready: StepUpReady) => boolean>(),
  complete: vi.fn<(ready: StepUpReady) => Promise<StepUpResult>>(),
  finishStepUp: vi.fn(),
  finishContinue: vi.fn(),
  startSignInAgain: vi.fn(),
}))

vi.mock('react-native', () => ({
  ActivityIndicator: (props: Record<string, unknown>) =>
    React.createElement('ActivityIndicator', props),
  View: (props: Record<string, unknown>) => React.createElement('View', props),
}))

vi.mock('lucide-react-native', () => ({
  CircleAlert: () => null,
  UserRoundKey: () => null,
  WifiOff: () => null,
}))

vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ActionButton', props),
}))

vi.mock('@/components/ui/Button', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Button', props),
}))

vi.mock('@/components/ui/LucideIcon', () => ({
  default: () => null,
}))

vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))

vi.mock('@/components/ui/Sheet', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Sheet', props),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      card: '#000',
      error: '#f00',
      accent: '#0af',
      textAlt: '#aaa',
    },
    fonts: { bold: 'Bold', semiBold: 'SemiBold' },
    fontSize: () => 16,
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn() },
}))

vi.mock('@/app/web-sign-in/signInAgain', () => ({
  startSignInAgain: (...args: unknown[]) => mocks.startSignInAgain(...args),
}))

vi.mock('@/lib/serverAccount/stepUpPrompt', async () => {
  const { create: createStore } = await import('zustand')
  const useStepUpPrompt = createStore<{ request: unknown }>(() => ({
    request: null,
  }))
  return {
    useStepUpPrompt,
    pageClock: () => mocks.clock,
    webStepUp: () => ({
      prepare: mocks.prepare,
      isStale: mocks.isStale,
      complete: mocks.complete,
    }),
    finishStepUp: (...args: unknown[]) => {
      mocks.finishStepUp(...args)
      useStepUpPrompt.setState({ request: null })
    },
    finishContinue: (...args: unknown[]) => {
      mocks.finishContinue(...args)
      useStepUpPrompt.setState({ request: null })
    },
  }
})

import StepUpSheet from '@/app/step-up/StepUpSheet'
import { useStepUpPrompt } from '@/lib/serverAccount/stepUpPrompt'

function makeReady(staleAt: number, token = 'tok-1'): StepUpReady {
  return {
    status: 'ready',
    challengeToken: token,
    options: { challenge: 'challenge-1' },
    rpId: 'app.witnesswork.app',
    credentialIds: ['cred-1'],
    staleAt,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

let renderer: ReactTestRenderer | null = null

const render = async () => {
  await act(async () => {
    renderer = create(<StepUpSheet />)
  })
}

const sheet = () => renderer!.root.findByProps({ testID: 'step-up-sheet' })

const advance = async (ms: number) => {
  mocks.clock += ms
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  mocks.clock = 1_000
  mocks.isStale.mockImplementation((ready) => mocks.clock >= ready.staleAt)
  useStepUpPrompt.setState({ request: null })
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

describe('StepUpSheet', () => {
  it('refreshes a stale challenge when idle on ready', async () => {
    mocks.prepare
      .mockResolvedValueOnce(makeReady(mocks.clock + 10_000, 'tok-1'))
      .mockResolvedValueOnce(makeReady(mocks.clock + 20_000, 'tok-2'))

    await render()
    await act(async () => {
      useStepUpPrompt.setState({
        request: {
          id: 1,
          kind: 'stepUp',
          action: 'recovery_key',
          resolve: vi.fn(),
        },
      })
    })

    expect(mocks.prepare).toHaveBeenCalledTimes(1)
    expect(sheet().props.dismissible).toBe(true)

    await advance(10_000)

    expect(mocks.prepare).toHaveBeenCalledTimes(2)
  })

  it('disarms the stale challenge timer while confirmation is in flight', async () => {
    const ready = makeReady(mocks.clock + 10_000, 'tok-1')
    const completion = deferred<StepUpResult>()
    mocks.prepare.mockResolvedValueOnce(ready)
    mocks.complete.mockReturnValueOnce(completion.promise)

    await render()
    await act(async () => {
      useStepUpPrompt.setState({
        request: {
          id: 1,
          kind: 'stepUp',
          action: 'recovery_key',
          resolve: vi.fn(),
        },
      })
    })

    await advance(5_000)

    const continueButton = renderer!.root.findByProps({
      testID: 'step-up-continue',
    })
    await act(async () => {
      continueButton.props.onPress()
    })

    expect(mocks.complete).toHaveBeenCalledTimes(1)
    expect(sheet().props.dismissible).toBe(false)
    expect(
      renderer!.root.findByProps({ testID: 'step-up-continue' }).props.loading
    ).toBe(true)

    await advance(15_000)

    expect(mocks.prepare).toHaveBeenCalledTimes(1)
    expect(sheet().props.dismissible).toBe(false)
    expect(
      renderer!.root.findByProps({ testID: 'step-up-continue' }).props.loading
    ).toBe(true)

    const confirmed: StepUpResult = {
      status: 'confirmed',
      via: 'passkey',
      rpId: 'app.witnesswork.app',
      credentialIds: ['cred-1'],
      credentialId: 'cred-1',
      assertion: {
        response: {
          id: 'cred-1',
          rawId: 'cred-1',
          type: 'public-key',
          response: {
            clientDataJSON: '',
            authenticatorData: '',
            signature: '',
          },
          clientExtensionResults: {},
        },
        prf: null,
      },
      challenge: 'challenge-1',
      until: mocks.clock + 270_000,
    }

    await act(async () => {
      completion.resolve(confirmed)
      await completion.promise
    })

    expect(sheet().props.open).toBe(false)
    expect(mocks.prepare).toHaveBeenCalledTimes(1)

    await act(async () => {
      sheet().props.onClosed()
    })

    expect(mocks.finishStepUp).toHaveBeenCalledExactlyOnceWith(1, confirmed)
  })

  it('transitions cleanly when confirmation cancels after staleAt and allows retry', async () => {
    const ready1 = makeReady(mocks.clock + 10_000, 'tok-1')
    const ready2 = makeReady(mocks.clock + 40_000, 'tok-2')
    const completion = deferred<StepUpResult>()
    mocks.prepare.mockResolvedValueOnce(ready1).mockResolvedValueOnce(ready2)
    mocks.complete.mockReturnValueOnce(completion.promise)

    await render()
    await act(async () => {
      useStepUpPrompt.setState({
        request: {
          id: 2,
          kind: 'stepUp',
          action: 'app_lock',
          resolve: vi.fn(),
        },
      })
    })

    await act(async () => {
      renderer!.root.findByProps({ testID: 'step-up-continue' }).props.onPress()
    })

    await advance(15_000)
    expect(mocks.prepare).toHaveBeenCalledTimes(1)

    await act(async () => {
      completion.resolve({ status: 'cancelled' })
      await completion.promise
    })

    expect(
      renderer!.root.findByProps({ testID: 'step-up-stopped' })
    ).toBeTruthy()
    expect(sheet().props.dismissible).toBe(true)

    await act(async () => {
      renderer!.root
        .findByProps({ testID: 'step-up-try-again' })
        .props.onPress()
    })

    expect(mocks.prepare).toHaveBeenCalledTimes(2)
    expect(renderer!.root.findByProps({ testID: 'step-up-ready' })).toBeTruthy()
  })

  it('cancels the stale refresh timer when the sheet is dismissed', async () => {
    mocks.prepare.mockResolvedValueOnce(makeReady(mocks.clock + 10_000))

    await render()
    await act(async () => {
      useStepUpPrompt.setState({
        request: {
          id: 3,
          kind: 'stepUp',
          action: 'delete_data',
          resolve: vi.fn(),
        },
      })
    })

    await act(async () => {
      sheet().props.onOpenChange(false)
    })

    expect(sheet().props.open).toBe(false)

    await advance(15_000)
    expect(mocks.prepare).toHaveBeenCalledTimes(1)
  })

  it('ignores duplicate confirm presses while confirmation is already in flight', async () => {
    const ready = makeReady(mocks.clock + 10_000, 'tok-1')
    const completion = deferred<StepUpResult>()
    mocks.prepare.mockResolvedValueOnce(ready)
    mocks.complete.mockReturnValueOnce(completion.promise)

    await render()
    await act(async () => {
      useStepUpPrompt.setState({
        request: {
          id: 4,
          kind: 'stepUp',
          action: 'recovery_key',
          resolve: vi.fn(),
        },
      })
    })

    const continueButton = renderer!.root.findByProps({
      testID: 'step-up-continue',
    })
    await act(async () => {
      continueButton.props.onPress()
      continueButton.props.onPress()
    })

    expect(mocks.complete).toHaveBeenCalledTimes(1)
  })
})
