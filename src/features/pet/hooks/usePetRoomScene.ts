import { useIsFocused } from '@react-navigation/native'
import useAppActive from '@/hooks/useAppActive'
import useToday from '@/hooks/useToday'
import type { PetRecord, PetVisit, RoomWindow } from '@/types/pet'
import type { PlayerInput, SceneInput } from '@/features/pet/art'
import usePetLife, { type PetLifeState } from '@/features/pet/hooks/usePetLife'
import usePetReveal, { type PetReveal } from '@/features/pet/hooks/usePetReveal'
import { lampLevel } from '@/features/pet/lib/lamp'
import usePetSignData from '@/features/pet/hooks/usePetSignData'
import usePetWindow from '@/features/pet/hooks/usePetWindow'
import type { ResolvedWindow } from '@/features/pet/lib/liveWindow'
import { petDisplayName } from '@/features/pet/lib/names'
import { seenPetKey } from '@/features/pet/lib/reveal'
import {
  cardLife,
  petSceneInput,
  withShownHearts,
  type PetCardLife,
} from '@/features/pet/lib/sceneInput'
import { usePetSession } from '@/features/pet/stores/petSession'

const NO_ROLL = { paradise: false, star: false }
const LIVE: RoomWindow = { time: 'live', season: 'live' }

export type PetRoomScene = {
  pet: PetRecord
  name: string

  life: PetCardLife

  shownLife: PetCardLife

  reveal: PetReveal
  state: PetLifeState
  window: ResolvedWindow

  liveNow: ResolvedWindow

  input: PlayerInput

  thumbBase: Omit<SceneInput, 'room'>
}

export default function usePetRoomScene(
  visits: readonly PetVisit[] = []
): PetRoomScene | null {
  const state = usePetLife()
  const override = usePetSession((s) => (__DEV__ ? s.devOverride : null))
  const sign = usePetSignData(useToday())
  const window = usePetWindow(state.room.window)
  const liveNow = usePetWindow(LIVE)
  const pet = state.pet
  const life = pet && state.life ? cardLife(state.life, override) : null
  const focused = useIsFocused()
  const active = useAppActive()
  const reveal = usePetReveal({
    pet: pet ? seenPetKey(pet) : null,
    now: { coins: state.wallet, hearts: life?.hearts ?? 0 },
    earned: state.earnings,
    adoptedToday: pet?.adoptedOn === state.todayKey,
    visible: focused && active,
  })
  if (!pet || !life) return null
  const { input } = petSceneInput({
    pet,
    life,
    room: state.room,
    window,
    lampLevel: lampLevel(life),
    sign,
    pendingGift: null,
    keepsakes: pet.keepsakes,
    visits,
    roll: NO_ROLL,
    hatLife: state.hatLife,
    override: override && {
      ...override,
      window: undefined,
      gift: null,
      paradise: false,
      star: false,
      rainbow: false,
    },
  })
  return {
    pet,
    name: petDisplayName(pet),
    life,
    shownLife: withShownHearts(life, reveal.shown.hearts),
    reveal,
    state,
    window,
    liveNow,
    input,
    thumbBase: {
      sign,
      lampLevel: input.lampLevel,
      pet: input.pet,
      moments: { sill: input.moments?.sill },
      hatLife: input.hatLife,
    },
  }
}
