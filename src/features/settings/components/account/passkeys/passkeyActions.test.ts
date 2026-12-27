import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AlertButton } from 'react-native'
import type { Passkey } from '@/lib/serverAccount/passkeyClient'
import type { PasskeyRemoveResult } from '@/lib/serverAccount/passkeyFlow'

const {
  alertNoop,
  removeAccountPasskey,
  toastSuccess,
  toastError,
  loggerWarn,
  webConfirm,
  webAlert,
} = vi.hoisted(() => ({
  alertNoop: vi.fn(),
  removeAccountPasskey:
    vi.fn<
      (passkey: Passkey, lastUnlocking: boolean) => Promise<PasskeyRemoveResult>
    >(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  loggerWarn: vi.fn(),
  webConfirm: vi.fn<(text: string) => boolean>(),
  webAlert: vi.fn<(text: string) => void>(),
}))

vi.mock('react-native', () => ({
  Alert: { alert: alertNoop },
  Platform: {
    OS: 'web',
    select: <T>(options: { web?: T; default?: T }) =>
      options.web ?? options.default,
  },
}))

vi.mock('@/lib/alert', async () => {
  const web = await import('@/lib/alert.web')
  return {
    showAlert: (title: string, message?: string, buttons?: AlertButton[]) =>
      web.showAlert(title, message, buttons),
  }
})

vi.mock('@/app/account/passkeys', () => ({
  addAccountPasskey: vi.fn(),
  letAnyPhonePasskeyUnlock: vi.fn(),
  letPhonePasskeyUnlock: vi.fn(),
  removeAccountPasskey,
}))

vi.mock('@/app/account/keyChange/passkeyNoticeStore', () => ({
  clearKeyChangePasskeyNotice: vi.fn(),
}))

vi.mock('@/app/account/passkeyPrompt', () => ({
  stopPasskeyPrompt: vi.fn(),
}))

vi.mock('@/lib/locales', () => ({
  default: {
    t: (key: string) => key,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: loggerWarn,
  },
}))

vi.mock('@/stores/toasts', () => ({
  toast: {
    success: toastSuccess,
    error: toastError,
    info: vi.fn(),
  },
}))

import { removeWithConfirm } from '@/features/settings/components/account/passkeys/passkeyActions'

vi.stubGlobal('window', { confirm: webConfirm, alert: webAlert })

const makePasskey = (credentialId: string, canUnlock = true): Passkey => ({
  credentialId,
  canUnlock,
  createdAt: 1_700_000_000_000,
  createdPlatform: 'web',
  backedUp: true,
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('removeWithConfirm', () => {
  it('confirms via showAlert on web and resolves true when removed', async () => {
    const first = makePasskey('cred-1', true)
    const second = makePasskey('cred-2', true)
    webConfirm.mockReturnValue(true)
    removeAccountPasskey.mockResolvedValue({ status: 'removed' })

    const removed = await removeWithConfirm(first, [first, second])

    expect(removed).toBe(true)
    expect(alertNoop).not.toHaveBeenCalled()
    expect(webConfirm).toHaveBeenCalledWith(
      'passkeys_removeTitle\n\npasskeys_removeBody'
    )
    expect(removeAccountPasskey).toHaveBeenCalledWith(first, false)
    expect(toastSuccess).toHaveBeenCalledWith('passkeys_removed', {
      message: 'passkeys_removedMessage',
    })
  })

  it('uses the last-unlocking body and resolves false when cancelled on web', async () => {
    const only = makePasskey('cred-only', true)
    const signInOnly = makePasskey('cred-signin', false)
    webConfirm.mockReturnValue(false)

    const removed = await removeWithConfirm(only, [only, signInOnly])

    expect(removed).toBe(false)
    expect(alertNoop).not.toHaveBeenCalled()
    expect(webConfirm).toHaveBeenCalledWith(
      'passkeys_removeTitle\n\npasskeys_removeLastUnlockingBody'
    )
    expect(removeAccountPasskey).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('toasts an error and resolves false when removal fails', async () => {
    const only = makePasskey('cred-only', true)
    webConfirm.mockReturnValue(true)
    removeAccountPasskey.mockResolvedValue({
      status: 'failed',
      reason: 'offline',
    })

    const removed = await removeWithConfirm(only, [only])

    expect(removed).toBe(false)
    expect(removeAccountPasskey).toHaveBeenCalledWith(only, true)
    expect(toastError).toHaveBeenCalledWith('passkeys_removeFailed', {
      message: 'passkeys_failedOffline',
    })
  })

  it('resolves false without toasting when owner confirmation is cancelled', async () => {
    const passkey = makePasskey('cred-1', true)
    webConfirm.mockReturnValue(true)
    removeAccountPasskey.mockResolvedValue({ status: 'cancelled' })

    const removed = await removeWithConfirm(passkey, [passkey])

    expect(removed).toBe(false)
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('logs and resolves false if removeAccountPasskey throws', async () => {
    const passkey = makePasskey('cred-1', true)
    const error = new Error('boom')
    webConfirm.mockReturnValue(true)
    removeAccountPasskey.mockRejectedValue(error)

    const removed = await removeWithConfirm(passkey, [passkey])

    expect(removed).toBe(false)
    expect(loggerWarn).toHaveBeenCalledWith('[passkeys] action threw', error)
    expect(toastError).toHaveBeenCalledWith('passkeys_removeFailed', {
      message: 'passkeys_failed',
    })
  })
})
