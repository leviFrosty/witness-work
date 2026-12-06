import {
  Ban as BanIcon,
  DoorClosed as DoorClosedIcon,
  History as HistoryIcon,
  MessageCircle as MessageCircleIcon,
  UserCheck as UserCheckIcon,
  UserPlus as UserPlusIcon,
} from 'lucide-react-native'
import type { AppIcon } from '@/components/ui/LucideIcon'
import type { TranslationKey } from '@/lib/locales'
import type { Theme } from '@/types/theme'
import type { DoorOutcome } from '@/features/territories/types/territory'

export const DOOR_OUTCOMES: readonly DoorOutcome[] = [
  'notHome',
  'tryLater',
  'spoke',
  'doNotCall',
]

export const isRevisitOutcome = (outcome: DoorOutcome) =>
  outcome === 'notHome' || outcome === 'tryLater'

export const OUTCOME_LABEL: Record<DoorOutcome, TranslationKey> = {
  notHome: 'territories.outcome.notHome',
  tryLater: 'territories.outcome.tryLater',
  spoke: 'territories.outcome.spoke',
  doNotCall: 'territories.outcome.doNotCall',
}

export const OUTCOME_ICON: Record<DoorOutcome, AppIcon> = {
  notHome: DoorClosedIcon,
  tryLater: HistoryIcon,
  spoke: MessageCircleIcon,
  doNotCall: BanIcon,
}

export const CONTACT_DOOR_ICON: AppIcon = UserCheckIcon
export const ADD_CONTACT_DOOR_ICON: AppIcon = UserPlusIcon

export const outcomeColor = (
  outcome: DoorOutcome,
  colors: Theme['colors']
): string =>
  outcome === 'notHome'
    ? colors.orange
    : outcome === 'tryLater'
      ? colors.info
      : outcome === 'spoke'
        ? colors.accent
        : colors.error

export const contactDoorColor = (colors: Theme['colors']): string =>
  colors.purple
