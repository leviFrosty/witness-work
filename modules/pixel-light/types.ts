import type { Ref } from 'react'
import type { ViewProps } from 'react-native'

export type LightHandle = {
  submit(
    pixels: Uint8Array,
    mask: Uint8Array,
    relief: Uint8Array,
    optics: Uint8Array
  ): Promise<void>
}

export type RoomStats = {
  fps: number
  targetFps: number
  frame: number
  p99: number
  history: number[]
  gpu?: number
  cpu?: number
  memory?: number
  thermal?: number
  backend?: 'metal' | 'vulkan' | 'webgl2'
  tier: number
  traced: boolean
}

export type Props = ViewProps & {
  ref?: Ref<LightHandle>
  settings: {
    active: boolean
    still: boolean
    profile: string
    limit: number
    diagnostics: boolean
    weather: string
    season: string
    time: string
    lampX: number
    lampY: number
    lampHeight: number
    sourceRadius: number
    beam: number
    pulse: number
    flame: number
    openFlame: boolean
    tracing: boolean
    effects: number
    debug: number
  }
  onStats: (event: { nativeEvent: RoomStats }) => void
  onUnavailable: () => void
}
