import { create } from 'zustand'
import { createJSONStorage } from 'zustand/middleware'
import { MmkvStorage } from '@/stores/mmkv'
import { keepPersistedState, persist } from '@/stores/persist'

export const qualities = ['auto', 'low', 'medium', 'high'] as const
export const forecasts = [
  'auto',
  'clear',
  'cloudy',
  'fog',
  'rain',
  'snow',
  'thunder',
  'blizzard',
] as const
export const passes = [
  'scene',
  'surfaces',
  'lighting',
  'ao',
  'sources',
  'edges',
  'radiance',
  'direct',
  'density',
  'volumetric',
  'depth',
  'normals',
  'bloomPass',
  'windowLight',
  'lampLight',
  'bounce',
] as const
export const effects = [
  'shadows',
  'shafts',
  'bounce',
  'dust',
  'bloom',
  'occlusion',
  'rim',
  'scattering',
  'emission',
  'mist',
  'seasonal',
  'reflections',
  'flame',
] as const
export type Quality = (typeof qualities)[number]
export type Effect = (typeof effects)[number]
type Graphics = {
  profile: Quality
  weather: boolean
  regional: boolean
  panel: { left: number; top: number; width: number; height: number }
  limit: 'max' | '60' | '30'
  forecast: (typeof forecasts)[number]
  pass: (typeof passes)[number]
  monitor: boolean
  tracing: boolean
} & Record<Effect, boolean>

export const useRoomGraphics = create<
  Graphics & { change: (patch: Partial<Graphics>) => void }
>()(
  persist(
    (set) => ({
      profile: 'auto',
      weather: true,
      regional: false,
      bloom: true,
      limit: 'max',
      panel: { left: 12, top: 12, width: 234, height: 194 },
      forecast: 'auto',
      pass: 'scene',
      monitor: false,
      shadows: true,
      occlusion: true,
      rim: true,
      scattering: true,
      emission: true,
      mist: true,
      seasonal: true,
      reflections: true,
      flame: true,
      shafts: true,
      bounce: true,
      dust: true,
      tracing: true,
      change: (patch) => set(patch),
    }),
    {
      name: 'pixel-room-graphics',
      migrate: keepPersistedState,
      storage: createJSONStorage(() => MmkvStorage),
    }
  )
)

export function resolveGraphics(graphics: Graphics, developer: boolean) {
  const forecast = developer ? graphics.forecast : 'auto'
  return {
    profile: graphics.profile,
    limit: graphics.limit === 'max' ? 0 : Number(graphics.limit),
    weather: graphics.weather ? forecast : ('off' as const),
    tracing: !developer || graphics.tracing,
    debug: developer ? passes.indexOf(graphics.pass) : 0,
    effects: effects.reduce((bits, key, index) => {
      const enabled = developer || key === 'bloom' ? graphics[key] : true
      return enabled ? bits | (1 << index) : bits
    }, 0),
  }
}
