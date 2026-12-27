import i18n, { type TranslationKey } from '@/lib/locales'
import type { BuddyNotification } from '@/features/buddies/lib/state'
import SpaceInviteNotificationRow, {
  type SpaceInviteAnswer,
} from '@/app/sharedSpaces/SpaceInviteNotificationRow'
import {
  declineCarInvite,
  joinCarInvite,
} from '@/app/sharedCars/answerCarInvite'

export type CarInviteAnswer = SpaceInviteAnswer

export default function SharedCarNotificationRow({
  entry,
  answer,
  people,
  car,
  unread,
  onPress,
  onDismiss,
  onJoined,
}: {
  entry: BuddyNotification
  answer?: CarInviteAnswer
  people?: number
  car?: string
  unread: boolean
  onPress?: () => void
  onDismiss?: () => void
  onJoined: () => void
}) {
  const peopleLine =
    people !== undefined && people > 0
      ? i18n.t('buddies_carPeople' as TranslationKey, { count: people })
      : undefined
  return (
    <SpaceInviteNotificationRow
      entry={entry}
      answer={answer}
      headlineContext={{ car }}
      detail={peopleLine}
      unread={unread}
      onPress={onPress}
      onDismiss={onDismiss}
      onJoinInvite={joinCarInvite}
      onDeclineInvite={declineCarInvite}
      onJoined={onJoined}
    />
  )
}
