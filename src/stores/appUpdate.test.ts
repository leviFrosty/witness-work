import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  appUpdateMenuPresentation,
  effectiveAppUpdateStatus,
  registerAppUpdateAction,
  resetAppUpdateState,
  runAppUpdateAction,
  useAppUpdate,
} from './appUpdate'

beforeEach(() => {
  resetAppUpdateState()
  registerAppUpdateAction(null)
})

describe('effectiveAppUpdateStatus', () => {
  it('returns idle by default', () => {
    expect(effectiveAppUpdateStatus(useAppUpdate.getState())).toBe('idle')
  })

  it('treats a staged bundleId as ready when not actively checking or downloading', () => {
    useAppUpdate.setState({ status: 'idle', bundleId: 'staged-1' })
    expect(effectiveAppUpdateStatus(useAppUpdate.getState())).toBe('ready')
  })

  it('keeps checking and downloading active even if a bundleId is set', () => {
    expect(
      effectiveAppUpdateStatus({ status: 'checking', bundleId: 'staged-1' })
    ).toBe('checking')
    expect(
      effectiveAppUpdateStatus({ status: 'downloading', bundleId: 'staged-1' })
    ).toBe('downloading')
  })
})

describe('appUpdateMenuPresentation', () => {
  it('maps each update state to a single button label, icon, and disabled state', () => {
    expect(appUpdateMenuPresentation('idle')).toEqual({
      titleKey: 'checkForUpdate',
      systemImage: 'arrow.clockwise',
      disabled: false,
    })
    expect(appUpdateMenuPresentation('checking')).toEqual({
      titleKey: 'update_checking',
      systemImage: 'arrow.clockwise',
      disabled: true,
    })
    expect(appUpdateMenuPresentation('downloading')).toEqual({
      titleKey: 'update_downloading',
      systemImage: 'square.and.arrow.down',
      disabled: true,
    })
    expect(appUpdateMenuPresentation('ready')).toEqual({
      titleKey: 'pendingUpdateCard_cta',
      systemImage: 'checkmark.circle',
      disabled: false,
    })
  })
})

describe('appUpdate action registry', () => {
  it('invokes the registered platform action and resolves cleanly when unset', async () => {
    await expect(runAppUpdateAction()).resolves.toBeUndefined()
    const action = vi.fn().mockResolvedValue('up_to_date')
    registerAppUpdateAction(action)
    await expect(runAppUpdateAction()).resolves.toBe('up_to_date')
    expect(action).toHaveBeenCalledOnce()
  })
})
