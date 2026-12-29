import type { Ref } from 'react'
import { Platform, type ViewProps } from 'react-native'
import { requireNativeView, requireOptionalNativeModule } from 'expo'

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
  thermal: number
  tier: number
  traced: boolean
}

type Props = ViewProps & {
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
    flame: number
    openFlame: boolean
    tracing: boolean
    effects: number
    debug: number
  }
  onStats: (event: { nativeEvent: RoomStats }) => void
  onUnavailable: () => void
}

export const PixelLight =
  Platform.OS === 'ios' && requireOptionalNativeModule('PixelLight')
    ? requireNativeView<Props>('PixelLight')
    : null
