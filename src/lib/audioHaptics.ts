export const VOLUME_SOUND_FEATURES = [
  'rewards',
  'celebrations',
  'scribe',
] as const

export type VolumeSoundFeature = (typeof VOLUME_SOUND_FEATURES)[number]

export type SoundVolumes = Record<VolumeSoundFeature, number>

export const DEFAULT_SOUND_VOLUMES: SoundVolumes = {
  rewards: 1,
  celebrations: 1,
  scribe: 1,
}

export const HAPTIC_FEATURES = [
  'controls',
  'celebrations',
  'rewards',
  'scribe',
] as const

export type HapticFeature = (typeof HAPTIC_FEATURES)[number]

export type HapticFeatureSettings = Record<HapticFeature, boolean>

export const DEFAULT_HAPTIC_FEATURES: HapticFeatureSettings = {
  controls: true,
  celebrations: true,
  rewards: true,
  scribe: true,
}

export const VOLUME_STEP = 0.05

export function clampVolume(value: unknown, fallback = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(1, Math.max(0, value))
}

export function snapVolume(value: number): number {
  const clamped = clampVolume(value, 0)
  return Math.round(clamped / VOLUME_STEP) * VOLUME_STEP
}

export function volumePercent(value: unknown, fallback = 1): number {
  return Math.round(clampVolume(value, fallback) * 100)
}

export function normalizeSoundVolumes(
  raw?: Partial<Record<string, unknown>> | null
): SoundVolumes {
  return {
    rewards: clampVolume(raw?.rewards, DEFAULT_SOUND_VOLUMES.rewards),
    celebrations: clampVolume(
      raw?.celebrations,
      DEFAULT_SOUND_VOLUMES.celebrations
    ),
    scribe: clampVolume(raw?.scribe, DEFAULT_SOUND_VOLUMES.scribe),
  }
}

export function normalizeHapticFeatures(
  raw?: Partial<Record<string, unknown>> | null
): HapticFeatureSettings {
  return {
    controls: raw?.controls !== false,
    celebrations: raw?.celebrations !== false,
    rewards: raw?.rewards !== false,
    scribe: raw?.scribe !== false,
  }
}

export type AudioVolumePreferences = {
  audioEnabled: boolean
  audioVolume?: number
  soundVolumes?: Partial<Record<string, unknown>> | null
  reminderSoundsEnabled?: boolean
}

export type HapticPreferences = {
  hapticsEnabled: boolean
  hapticFeatures?: Partial<Record<string, unknown>> | null
}

export function effectiveSoundVolume(
  prefs: AudioVolumePreferences,
  feature: VolumeSoundFeature,
  baseVolume = 1
): number {
  if (!prefs.audioEnabled) return 0
  const master = clampVolume(prefs.audioVolume, 1)
  const featureVolume = clampVolume(prefs.soundVolumes?.[feature], 1)
  return master * featureVolume * clampVolume(baseVolume, 1)
}

export function isSoundFeatureAudible(
  prefs: AudioVolumePreferences,
  feature: VolumeSoundFeature
): boolean {
  return effectiveSoundVolume(prefs, feature) > 0
}

export function isReminderSoundAudible(prefs: AudioVolumePreferences): boolean {
  return (
    prefs.audioEnabled &&
    clampVolume(prefs.audioVolume, 1) > 0 &&
    prefs.reminderSoundsEnabled !== false
  )
}

export function isHapticFeatureEnabled(
  prefs: HapticPreferences,
  feature: HapticFeature
): boolean {
  return prefs.hapticsEnabled && prefs.hapticFeatures?.[feature] !== false
}
