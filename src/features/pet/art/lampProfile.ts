import type { LampId } from '@/types/pet'

type LampProfile = {
  sourceRadius: number
  beam: number
  pulse: number
}

const profiles: Record<LampId, LampProfile> = {
  clay: { sourceRadius: 2, beam: 0, pulse: 1 },
  lantern: { sourceRadius: 4, beam: -0.25, pulse: 0.45 },
  candle: { sourceRadius: 1.6, beam: 0, pulse: 1 },
  stand: { sourceRadius: 5, beam: 0.35, pulse: 0.8 },
  stove: { sourceRadius: 6, beam: 0.25, pulse: 0.65 },
  streetlamp: { sourceRadius: 4, beam: 0.92, pulse: 0 },
  shadows: { sourceRadius: 7, beam: 0.6, pulse: 0.2 },
  campfire: { sourceRadius: 8, beam: 0, pulse: 1.45 },
  lighthouse: { sourceRadius: 3, beam: -1, pulse: 0 },
  pierced: { sourceRadius: 5, beam: -0.5, pulse: 0.45 },
  firefly: { sourceRadius: 7, beam: 0, pulse: -1.3 },
  mushroom: { sourceRadius: 8, beam: 0.4, pulse: -0.65 },
  pearl: { sourceRadius: 4, beam: 0, pulse: -0.45 },
  cactus: { sourceRadius: 6, beam: 0, pulse: 0 },
  rocket: { sourceRadius: 4, beam: 0.85, pulse: -0.8 },
  hurricane: { sourceRadius: 3, beam: -0.2, pulse: 0.5 },
  jellyfish: { sourceRadius: 7, beam: 0.55, pulse: -1 },
  lava: { sourceRadius: 6, beam: -0.3, pulse: -0.55 },
}

export function lampProfile(lamp: LampId): Readonly<LampProfile> {
  return profiles[lamp]
}
