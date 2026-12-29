import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  hapticsCapable: true,
  prefs: {
    hapticsEnabled: true,
    hapticFeatures: {
      controls: true,
      celebrations: true,
      rewards: true,
      scribe: true,
    },
  },
}))

const impactAsync = vi.hoisted(() => vi.fn(async () => {}))
const selectionAsync = vi.hoisted(() => vi.fn(async () => {}))
const notificationAsync = vi.hoisted(() => vi.fn(async () => {}))
const performAndroidHapticsAsync = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
    Soft: 'soft',
    Rigid: 'rigid',
  },
  NotificationFeedbackType: {
    Success: 'success',
    Error: 'error',
  },
  AndroidHaptics: {
    Long_Press: 'long_press',
  },
  impactAsync,
  selectionAsync,
  notificationAsync,
  performAndroidHapticsAsync,
}))

vi.mock('@/lib/platformCapabilities', () => ({
  hasCapability: (cap: string) =>
    cap === 'haptics' ? mockState.hapticsCapable : false,
}))

vi.mock('@/stores/preferences', () => ({
  usePreferences: {
    getState: () => mockState.prefs,
  },
}))

import Haptics from '@/lib/haptics'

describe('Haptics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState.hapticsCapable = true
    mockState.prefs = {
      hapticsEnabled: true,
      hapticFeatures: {
        controls: true,
        celebrations: true,
        rewards: true,
        scribe: true,
      },
    }
  })

  it('plays enabled feature haptics and suppresses disabled features', async () => {
    mockState.prefs.hapticFeatures.rewards = false

    await Haptics.for('rewards').heavy()
    expect(impactAsync).not.toHaveBeenCalled()

    await Haptics.for('celebrations').success()
    expect(notificationAsync).toHaveBeenCalledWith('success')
  })

  it('uses controls feature for default Haptics methods', async () => {
    mockState.prefs.hapticFeatures.controls = false

    await Haptics.light()
    expect(impactAsync).not.toHaveBeenCalled()

    mockState.prefs.hapticFeatures.controls = true
    await Haptics.light()
    expect(impactAsync).toHaveBeenCalledWith('light')
  })

  it('suppresses all haptics when master switch is off or capability is absent', async () => {
    mockState.prefs.hapticsEnabled = false
    await Haptics.for('scribe').rigid()
    expect(impactAsync).not.toHaveBeenCalled()

    mockState.prefs.hapticsEnabled = true
    mockState.hapticsCapable = false
    await Haptics.medium()
    expect(impactAsync).not.toHaveBeenCalled()
  })

  it('previews each feature with its representative haptic', async () => {
    await Haptics.preview('controls')
    expect(impactAsync).toHaveBeenCalledWith('medium')

    await Haptics.preview('rewards')
    expect(impactAsync).toHaveBeenCalledWith('heavy')

    await Haptics.preview('scribe')
    expect(impactAsync).toHaveBeenCalledWith('rigid')

    await Haptics.preview('celebrations')
    expect(notificationAsync).toHaveBeenCalledWith('success')
  })
})
