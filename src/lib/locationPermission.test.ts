import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  services: vi.fn(),
}))

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: {
    OS: 'ios',
    select: (choices: Record<string, unknown>) =>
      'ios' in choices ? choices.ios : choices.default,
  },
}))
vi.mock('expo-location', () => ({
  PermissionStatus: {
    GRANTED: 'granted',
    UNDETERMINED: 'undetermined',
    DENIED: 'denied',
  },
  requestForegroundPermissionsAsync: mocks.request,
  hasServicesEnabledAsync: mocks.services,
}))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))

import { askLocationAccess, readLocationAccess } from '@/lib/locationPermission'

beforeEach(() => {
  vi.clearAllMocks()
})

const permission = (
  status: 'granted' | 'undetermined' | 'denied',
  canAskAgain = true,
  extra: object = {}
) =>
  ({
    status,
    granted: status === 'granted',
    canAskAgain,
    expires: 'never',
    ...extra,
  }) as Parameters<typeof readLocationAccess>[0]['permission']

const read = (
  given: ReturnType<typeof permission>,
  options: Partial<{
    servicesOn: boolean
    promptsAfterDenial: boolean
    precise: boolean
  }> = {}
) =>
  readLocationAccess({
    permission: given,
    servicesOn: true,
    promptsAfterDenial: true,
    precise: false,
    ...options,
  })

describe('readLocationAccess', () => {
  it('is granted when the app may use location', () => {
    expect(read(permission('granted'))).toBe('granted')
  })

  it('can ask when nobody has answered the system prompt yet', () => {
    expect(read(permission('undetermined'))).toBe('ask')
  })

  it('can ask again after one Android refusal', () => {
    expect(read(permission('denied', true))).toBe('askAgain')
  })

  it('is denied once the system stops prompting', () => {
    expect(read(permission('denied', false))).toBe('denied')
  })

  it('is denied in a browser, which never prompts again after a refusal', () => {
    expect(
      read(permission('denied', true), { promptsAfterDenial: false })
    ).toBe('denied')
  })

  it('is off when location is turned off for the whole device', () => {
    expect(read(permission('granted'), { servicesOn: false })).toBe('off')
    expect(read(permission('undetermined'), { servicesOn: false })).toBe('off')
  })

  it('accepts approximate location unless the feature needs precise', () => {
    const iosReduced = permission('granted', true, {
      ios: { scope: 'whenInUse', accuracy: 'reduced' },
    })
    const androidCoarse = permission('granted', true, {
      android: { accuracy: 'coarse' },
    })
    expect(read(iosReduced)).toBe('granted')
    expect(read(androidCoarse)).toBe('granted')
    expect(read(iosReduced, { precise: true })).toBe('approximate')
    expect(read(androidCoarse, { precise: true })).toBe('approximate')
    expect(
      read(permission('granted', true, { android: { accuracy: 'fine' } }), {
        precise: true,
      })
    ).toBe('granted')
  })
})

describe('askLocationAccess', () => {
  it('shows one system prompt for overlapping requests', async () => {
    let answer: (value: unknown) => void = () => undefined
    mocks.request.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    mocks.services.mockResolvedValue(true)
    const first = askLocationAccess()
    const second = askLocationAccess({ precise: true })
    answer(
      permission('granted', true, {
        ios: { scope: 'whenInUse', accuracy: 'reduced' },
      })
    )
    await expect(first).resolves.toBe('granted')
    await expect(second).resolves.toBe('approximate')
    expect(mocks.request).toHaveBeenCalledOnce()
  })
})
