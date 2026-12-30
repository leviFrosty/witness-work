import { useEffect, useRef } from 'react'
import { createAudioPlayer, useAudioPlayer, type AudioPlayer } from 'expo-audio'
import { Asset } from 'expo-asset'
import * as Speech from '../../modules/speech-transcription'
import {
  loadSoundEffect,
  playSoundEffect,
  soundEffectsAvailable,
} from '../../modules/sound-effects'
import {
  effectiveSoundVolume,
  isReminderSoundAudible,
  isSoundFeatureAudible,
  type VolumeSoundFeature,
} from '@/lib/audioHaptics'
import {
  knownRewardSoundSet,
  usePreferences,
  type RewardSoundSet,
} from '@/stores/preferences'
import { hasUserGesture } from '@/lib/userGesture'
import successChime from '@/assets/audio/success-chime.mp3'
import scribeVoiceStart from '@/assets/audio/scribe-voice-start.mp3'
import scribeVoiceEnd from '@/assets/audio/scribe-voice-end.mp3'
import signatureHit from '@/assets/audio/reward/signature-hit.mp3'
import signatureHeavy from '@/assets/audio/reward/signature-heavy.mp3'
import signatureSlam from '@/assets/audio/reward/signature-slam.mp3'
import signatureTick from '@/assets/audio/reward/signature-tick.mp3'
import signatureLand from '@/assets/audio/reward/signature-land.mp3'
import classicHit from '@/assets/audio/reward/classic-hit.mp3'
import classicHeavy from '@/assets/audio/reward/classic-heavy.mp3'
import classicSlam from '@/assets/audio/reward/classic-slam.mp3'
import classicTick from '@/assets/audio/reward/classic-tick.mp3'
import classicLand from '@/assets/audio/reward/classic-land.mp3'
import clickHit from '@/assets/audio/reward/click-hit.mp3'
import clickHeavy from '@/assets/audio/reward/click-heavy.mp3'
import clickSlam from '@/assets/audio/reward/click-slam.mp3'
import clickTick from '@/assets/audio/reward/click-tick.mp3'
import clickLand from '@/assets/audio/reward/click-land.mp3'
import softHit from '@/assets/audio/reward/soft-hit.mp3'
import softHeavy from '@/assets/audio/reward/soft-heavy.mp3'
import softSlam from '@/assets/audio/reward/soft-slam.mp3'
import softTick from '@/assets/audio/reward/soft-tick.mp3'
import softLand from '@/assets/audio/reward/soft-land.mp3'
import woodHit from '@/assets/audio/reward/wood-hit.mp3'
import woodHeavy from '@/assets/audio/reward/wood-heavy.mp3'
import woodSlam from '@/assets/audio/reward/wood-slam.mp3'
import woodTick from '@/assets/audio/reward/wood-tick.mp3'
import woodLand from '@/assets/audio/reward/wood-land.mp3'
import analogHit from '@/assets/audio/reward/analog-hit.mp3'
import analogHeavy from '@/assets/audio/reward/analog-heavy.mp3'
import analogSlam from '@/assets/audio/reward/analog-slam.mp3'
import analogTick from '@/assets/audio/reward/analog-tick.mp3'
import analogLand from '@/assets/audio/reward/analog-land.mp3'
import thockHit from '@/assets/audio/reward/thock-hit.mp3'
import thockHeavy from '@/assets/audio/reward/thock-heavy.mp3'
import thockSlam from '@/assets/audio/reward/thock-slam.mp3'
import thockTick from '@/assets/audio/reward/thock-tick.mp3'
import thockLand from '@/assets/audio/reward/thock-land.mp3'

const SOUNDS = {
  successChime,
}

export type SoundName = keyof typeof SOUNDS

const SOUND_FEATURES: Record<SoundName, VolumeSoundFeature> = {
  successChime: 'celebrations',
}

export const isAudioEnabled = () => usePreferences.getState().audioEnabled

export const isReminderSoundEnabled = () =>
  isReminderSoundAudible(usePreferences.getState())

export const isSoundFeatureEnabled = (feature: VolumeSoundFeature) =>
  isSoundFeatureAudible(usePreferences.getState(), feature)

const soundVolumeFor = (feature: VolumeSoundFeature, baseVolume = 1) => {
  if (!hasUserGesture()) return 0
  return effectiveSoundVolume(usePreferences.getState(), feature, baseVolume)
}

const playAudioPlayer = (player: AudioPlayer, volume: number) => {
  player.volume = volume
  player.seekTo(0)
  player.play()
}

export function useSound(name: SoundName) {
  const player = useAudioPlayer(SOUNDS[name])

  return () => {
    const volume = soundVolumeFor(SOUND_FEATURES[name])
    if (volume <= 0) return
    try {
      playAudioPlayer(player, volume)
    } catch {}
  }
}

const soundKey = (name: SoundName) => `sound-${name}`

export function prepareSound(name: SoundName) {
  if (!isAudioEnabled() || !soundEffectsAvailable()) return
  void loadEffect(soundKey(name), SOUNDS[name])
}

export function useLazySound(name: SoundName) {
  const playerRef = useRef<AudioPlayer | null>(null)
  useEffect(
    () => () => {
      playerRef.current?.remove()
      playerRef.current = null
    },
    []
  )

  return () => {
    const volume = soundVolumeFor(SOUND_FEATURES[name])
    if (volume <= 0) return
    try {
      const key = soundKey(name)
      if (effects.get(key) === 'loaded') return playSoundEffect(key, 1, volume)
      if (soundEffectsAvailable() && !effects.has(key)) prepareSound(name)
      playFromStart(playerRef, name, volume)
    } catch {}
  }
}

const playFromStart = (
  playerRef: { current: AudioPlayer | null },
  name: SoundName,
  volume: number
) => {
  if (!playerRef.current) playerRef.current = createAudioPlayer(SOUNDS[name])
  playerRef.current.volume = volume
  playerRef.current.seekTo(0)
  playerRef.current.play()
}

const previewPlayers = new Map<string, AudioPlayer>()

function playOneShotAsset(key: string, moduleId: number, volume: number) {
  if (volume <= 0) return
  try {
    if (effects.get(key) === 'loaded') {
      playSoundEffect(key, 1, volume)
      return
    }
    if (soundEffectsAvailable() && !effects.has(key)) {
      void loadEffect(key, moduleId)
    }
    let player = previewPlayers.get(key)
    if (!player) {
      player = createAudioPlayer(moduleId)
      previewPlayers.set(key, player)
    }
    player.volume = volume
    player.seekTo(0)
    player.play()
  } catch {}
}

export function previewSound(name: SoundName, volumeOverride?: number) {
  const volume =
    volumeOverride !== undefined
      ? hasUserGesture() && isAudioEnabled()
        ? Math.min(1, Math.max(0, volumeOverride))
        : 0
      : soundVolumeFor(SOUND_FEATURES[name])
  playOneShotAsset(soundKey(name), SOUNDS[name], volume)
}

export type RewardSoundRole = 'hit' | 'heavy' | 'slam' | 'tick' | 'land'

const REWARD_SOUNDS: Record<
  Exclude<RewardSoundSet, 'off'>,
  Record<RewardSoundRole, number>
> = {
  signature: {
    hit: signatureHit,
    heavy: signatureHeavy,
    slam: signatureSlam,
    tick: signatureTick,
    land: signatureLand,
  },
  classic: {
    hit: classicHit,
    heavy: classicHeavy,
    slam: classicSlam,
    tick: classicTick,
    land: classicLand,
  },
  click: {
    hit: clickHit,
    heavy: clickHeavy,
    slam: clickSlam,
    tick: clickTick,
    land: clickLand,
  },
  soft: {
    hit: softHit,
    heavy: softHeavy,
    slam: softSlam,
    tick: softTick,
    land: softLand,
  },
  wood: {
    hit: woodHit,
    heavy: woodHeavy,
    slam: woodSlam,
    tick: woodTick,
    land: woodLand,
  },
  analog: {
    hit: analogHit,
    heavy: analogHeavy,
    slam: analogSlam,
    tick: analogTick,
    land: analogLand,
  },
  thock: {
    hit: thockHit,
    heavy: thockHeavy,
    slam: thockSlam,
    tick: thockTick,
    land: thockLand,
  },
}

const effects = new Map<string, 'loading' | 'loaded' | 'failed'>()

const REWARD_POOL = 3
const rewardPools = new Map<string, { players: AudioPlayer[]; next: number }>()

const rewardKey = (
  set: Exclude<RewardSoundSet, 'off'>,
  role: RewardSoundRole
) => `${set}-${role}`

export function rewardSoundSet(): RewardSoundSet {
  return knownRewardSoundSet(usePreferences.getState().rewardSounds)
}

export function playRewardSound(
  role: RewardSoundRole,
  {
    rate = 1,
    volume = 1,
    set = rewardSoundSet(),
  }: { rate?: number; volume?: number; set?: RewardSoundSet } = {}
) {
  const scaled = soundVolumeFor('rewards', volume)
  if (scaled <= 0 || set === 'off') return
  try {
    const key = rewardKey(set, role)
    const clamped = Math.min(2, Math.max(0.5, rate))
    if (effects.get(key) === 'loaded')
      return playSoundEffect(key, clamped, scaled)

    if (soundEffectsAvailable() && !effects.has(key)) prepareRewardSounds(set)
    const pool = rewardPool(set, role)
    const player = pool.players[pool.next]
    pool.next = (pool.next + 1) % REWARD_POOL
    player.volume = scaled
    player.setPlaybackRate(clamped)
    player.seekTo(0)
    player.play()
  } catch {}
}

function rewardPool(
  set: Exclude<RewardSoundSet, 'off'>,
  role: RewardSoundRole
) {
  const key = rewardKey(set, role)
  let pool = rewardPools.get(key)
  if (!pool) {
    pool = { players: [], next: 0 }
    for (let i = 0; i < REWARD_POOL; i++) {
      const player = createAudioPlayer(REWARD_SOUNDS[set][role])

      player.shouldCorrectPitch = false
      pool.players.push(player)
    }
    rewardPools.set(key, pool)
  }
  return pool
}

const PREVIEW_SLAM_MS = 280

export function previewRewardSounds(set: RewardSoundSet) {
  playRewardSound('hit', { set })
  setTimeout(() => playRewardSound('slam', { set }), PREVIEW_SLAM_MS)
}

export function prepareRewardSounds(set: RewardSoundSet = rewardSoundSet()) {
  if (!isAudioEnabled() || set === 'off') return
  const roles = Object.keys(REWARD_SOUNDS[set]) as RewardSoundRole[]
  if (soundEffectsAvailable()) {
    for (const role of roles)
      void loadEffect(rewardKey(set, role), REWARD_SOUNDS[set][role])
    return
  }
  try {
    for (const role of roles) rewardPool(set, role)
  } catch {}
}

async function loadEffect(key: string, moduleId: number) {
  if (effects.has(key)) return
  effects.set(key, 'loading')
  let loaded = false
  try {
    const asset = Asset.fromModule(moduleId)
    await asset.downloadAsync()
    const uri = asset.localUri ?? asset.uri
    loaded = !!uri && (await loadSoundEffect(key, uri))
  } catch {}
  effects.set(key, loaded ? 'loaded' : 'failed')
}

export function releaseRewardSounds() {
  for (const { players } of rewardPools.values())
    for (const player of players) player.remove()
  rewardPools.clear()
}

export const semitones = (n: number) => 2 ** (n / 12)

const CUES = {
  scribeVoiceStart,
  scribeVoiceEnd,
}

export type CueName = keyof typeof CUES

const cueUris = new Map<CueName, string>()

export async function prepareCues(...names: CueName[]) {
  await Promise.all(
    names
      .filter((name) => !cueUris.has(name))
      .map(async (name) => {
        try {
          const asset = Asset.fromModule(CUES[name])
          await asset.downloadAsync()
          if (asset.localUri) cueUris.set(name, asset.localUri)
        } catch {}
      })
  )
}

export function playCue(name: CueName) {
  const volume = soundVolumeFor('scribe')
  if (volume <= 0) return
  const uri = cueUris.get(name)
  if (!uri) return
  try {
    Speech.playCue(uri, volume)
  } catch {}
}

export function previewScribeCue() {
  const volume = soundVolumeFor('scribe')
  if (volume <= 0) return
  playOneShotAsset('cue-scribeVoiceStart', CUES.scribeVoiceStart, volume)
}

export function previewMasterSound() {
  const prefs = usePreferences.getState()
  if (!prefs.audioEnabled || !hasUserGesture()) return
  const master = prefs.audioVolume ?? 1
  if (master <= 0) return
  const set = rewardSoundSet()
  if (set !== 'off' && effectiveSoundVolume(prefs, 'rewards') > 0) {
    playRewardSound('hit', { set })
    return
  }
  if (effectiveSoundVolume(prefs, 'celebrations') > 0) {
    previewSound('successChime')
    return
  }
  if (effectiveSoundVolume(prefs, 'scribe') > 0) {
    previewScribeCue()
    return
  }
  previewSound('successChime', master)
}
