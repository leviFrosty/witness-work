import type { RefObject } from 'react'
import type { View } from 'react-native'
import type { PlayerInput } from '@/features/pet/art'
import type { PetShareStats } from '@/features/pet/lib/share'

export type PetShareRequest = {
  card: RefObject<View | null>
  input: PlayerInput
  name: string
  hearts: number
  gold: boolean
  stats: PetShareStats
  showSign: boolean
}
