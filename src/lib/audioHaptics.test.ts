import { describe, expect, it } from 'vitest'
import {
  clampVolume,
  DEFAULT_HAPTIC_FEATURES,
  DEFAULT_SOUND_VOLUMES,
  effectiveSoundVolume,
  isHapticFeatureEnabled,
  isReminderSoundAudible,
  isSoundFeatureAudible,
  normalizeHapticFeatures,
  normalizeSoundVolumes,
  snapVolume,
  volumePercent,
} from '@/lib/audioHaptics'

describe('audioHaptics', () => {
  it('clamps, snaps, and formats volumes safely', () => {
    expect(clampVolume(-0.2)).toBe(0)
    expect(clampVolume(1.5)).toBe(1)
    expect(clampVolume(Number.NaN, 0.7)).toBe(0.7)
    expect(clampVolume(undefined, 0.4)).toBe(0.4)

    expect(snapVolume(0.63)).toBeCloseTo(0.65)
    expect(snapVolume(0.61)).toBeCloseTo(0.6)
    expect(snapVolume(-1)).toBe(0)
    expect(snapVolume(2)).toBe(1)

    expect(volumePercent(0.75)).toBe(75)
    expect(volumePercent(0)).toBe(0)
    expect(volumePercent(undefined)).toBe(100)
  })

  it('normalizes partial or invalid feature maps to defaults', () => {
    expect(normalizeSoundVolumes(undefined)).toEqual(DEFAULT_SOUND_VOLUMES)
    expect(
      normalizeSoundVolumes({ rewards: 0.4, celebrations: -1, scribe: 9 })
    ).toEqual({ rewards: 0.4, celebrations: 0, scribe: 1 })

    expect(normalizeHapticFeatures(null)).toEqual(DEFAULT_HAPTIC_FEATURES)
    expect(
      normalizeHapticFeatures({
        controls: false,
        rewards: true,
        scribe: undefined,
      })
    ).toEqual({
      controls: false,
      celebrations: true,
      rewards: true,
      scribe: true,
    })
  })

  it('computes effective sound volume as master × feature × base', () => {
    const prefs = {
      audioEnabled: true,
      audioVolume: 0.5,
      soundVolumes: { rewards: 0.8, celebrations: 0, scribe: 0.5 },
    }
    expect(effectiveSoundVolume(prefs, 'rewards')).toBeCloseTo(0.4)
    expect(effectiveSoundVolume(prefs, 'rewards', 0.5)).toBeCloseTo(0.2)
    expect(effectiveSoundVolume(prefs, 'celebrations')).toBe(0)
    expect(effectiveSoundVolume(prefs, 'scribe')).toBeCloseTo(0.25)

    expect(isSoundFeatureAudible(prefs, 'rewards')).toBe(true)
    expect(isSoundFeatureAudible(prefs, 'celebrations')).toBe(false)

    expect(
      effectiveSoundVolume({ ...prefs, audioEnabled: false }, 'rewards')
    ).toBe(0)
    expect(effectiveSoundVolume({ ...prefs, audioVolume: 0 }, 'rewards')).toBe(
      0
    )
  })

  it('determines whether in-app reminder sounds are audible', () => {
    expect(
      isReminderSoundAudible({
        audioEnabled: true,
        audioVolume: 1,
        reminderSoundsEnabled: true,
      })
    ).toBe(true)
    expect(
      isReminderSoundAudible({
        audioEnabled: true,
        audioVolume: 0.5,
        reminderSoundsEnabled: undefined,
      })
    ).toBe(true)
    expect(
      isReminderSoundAudible({
        audioEnabled: true,
        audioVolume: 1,
        reminderSoundsEnabled: false,
      })
    ).toBe(false)
    expect(
      isReminderSoundAudible({
        audioEnabled: true,
        audioVolume: 0,
        reminderSoundsEnabled: true,
      })
    ).toBe(false)
    expect(
      isReminderSoundAudible({
        audioEnabled: false,
        audioVolume: 1,
        reminderSoundsEnabled: true,
      })
    ).toBe(false)
  })

  it('checks per-feature haptic enabled state under the master switch', () => {
    const prefs = {
      hapticsEnabled: true,
      hapticFeatures: {
        controls: true,
        celebrations: false,
        rewards: true,
        scribe: false,
      },
    }
    expect(isHapticFeatureEnabled(prefs, 'controls')).toBe(true)
    expect(isHapticFeatureEnabled(prefs, 'celebrations')).toBe(false)
    expect(isHapticFeatureEnabled(prefs, 'rewards')).toBe(true)
    expect(isHapticFeatureEnabled(prefs, 'scribe')).toBe(false)
    expect(
      isHapticFeatureEnabled({ ...prefs, hapticsEnabled: false }, 'controls')
    ).toBe(false)
  })
})
