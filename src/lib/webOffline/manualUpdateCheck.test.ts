import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  knownOffline: false,
}))

vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/lib/http/online', () => ({
  isKnownOffline: () => runtime.knownOffline,
}))

import { resetAppUpdateState, useAppUpdate } from '@/stores/appUpdate'
import { resetToasts, useToasts } from '@/stores/toasts'
import {
  createWebUpdateAction,
  WEB_UPDATE_TOAST_KEY,
  type WebUpdateRunner,
} from './manualUpdateCheck'

const latestToast = () =>
  useToasts.getState().toasts.find((item) => item.key === WEB_UPDATE_TOAST_KEY)

beforeEach(() => {
  runtime.knownOffline = false
  resetAppUpdateState()
  resetToasts()
})

describe('createWebUpdateAction', () => {
  it('shows a web-specific unavailable toast when no service worker is registered', async () => {
    const run = createWebUpdateAction(() => null)
    expect(await run()).toBe('unavailable')
    expect(latestToast()).toMatchObject({
      intent: 'info',
      title: 'updatesUnavailableWeb',
    })
  })

  it('marks ready and offers the waiting worker when an update is found', async () => {
    const runner: WebUpdateRunner = {
      accept: vi.fn(),
      checkForWaiting: vi.fn().mockResolvedValue(true),
      offerWaiting: vi.fn(),
    }
    const run = createWebUpdateAction(() => runner)

    expect(await run()).toBe('available')
    expect(useAppUpdate.getState()).toEqual({
      status: 'ready',
      bundleId: 'web',
    })
    expect(runner.offerWaiting).toHaveBeenCalledOnce()
    expect(latestToast()).toBeUndefined()
  })

  it('applies immediately when pressed in ready state', async () => {
    const runner: WebUpdateRunner = {
      accept: vi.fn(),
      checkForWaiting: vi.fn(),
      offerWaiting: vi.fn(),
    }
    useAppUpdate.setState({ status: 'ready', bundleId: 'web' })
    const run = createWebUpdateAction(() => runner)

    expect(await run()).toBe('applied')
    expect(runner.accept).toHaveBeenCalledOnce()
    expect(runner.checkForWaiting).not.toHaveBeenCalled()
  })

  it('reports up-to-date when no waiting worker is found', async () => {
    const runner: WebUpdateRunner = {
      accept: vi.fn(),
      checkForWaiting: vi.fn().mockResolvedValue(false),
      offerWaiting: vi.fn(),
    }
    const run = createWebUpdateAction(() => runner)

    expect(await run()).toBe('up_to_date')
    expect(useAppUpdate.getState().status).toBe('idle')
    expect(latestToast()).toMatchObject({
      intent: 'info',
      title: 'noUpdateAvailable',
    })
  })

  it('reports offline without calling the worker', async () => {
    runtime.knownOffline = true
    const runner: WebUpdateRunner = {
      accept: vi.fn(),
      checkForWaiting: vi.fn(),
      offerWaiting: vi.fn(),
    }
    const run = createWebUpdateAction(() => runner)

    expect(await run()).toBe('offline')
    expect(runner.checkForWaiting).not.toHaveBeenCalled()
    expect(latestToast()).toMatchObject({
      intent: 'info',
      title: 'common_offlineTitle',
      message: 'update_offline',
    })
  })

  it('prevents overlapping checks and resets on failure', async () => {
    let rejectCheck: (error: Error) => void = () => {}
    const runner: WebUpdateRunner = {
      accept: vi.fn(),
      checkForWaiting: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            rejectCheck = reject
          })
      ),
      offerWaiting: vi.fn(),
    }
    const run = createWebUpdateAction(() => runner)

    const pending = run()
    expect(useAppUpdate.getState().status).toBe('checking')
    expect(await run()).toBe('busy')
    rejectCheck(new Error('server error'))
    expect(await pending).toBe('failed')
    expect(useAppUpdate.getState().status).toBe('idle')
    expect(latestToast()).toMatchObject({
      intent: 'error',
      title: 'update_error',
    })
  })
})
