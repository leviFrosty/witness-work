import i18n from '@/lib/locales'
import type { BuddyNotification } from '@/features/buddies/lib/state'
import SpaceInviteNotificationRow, {
  type SpaceInviteAnswer,
} from '@/app/sharedSpaces/SpaceInviteNotificationRow'
import {
  declineTerritoryInvite,
  joinTerritoryInvite,
} from '@/app/territories/answerTerritoryInvite'

export type TerritoryInviteAnswer = SpaceInviteAnswer

export default function TerritoryNotificationRow({
  entry,
  answer,
  territory,
  handoff,
  unread,
  onPress,
  onDismiss,
  onJoined,
}: {
  entry: BuddyNotification
  answer?: TerritoryInviteAnswer
  territory?: string
  handoff: boolean
  unread: boolean
  onPress?: () => void
  onDismiss?: () => void
  onJoined: () => void
}) {
  return (
    <SpaceInviteNotificationRow
      entry={entry}
      answer={answer}
      headlineContext={{ territory }}
      joinLabel={
        handoff ? i18n.t('territories.share.accept') : i18n.t('buddies_carJoin')
      }
      unread={unread}
      onPress={onPress}
      onDismiss={onDismiss}
      onJoinInvite={joinTerritoryInvite}
      onDeclineInvite={declineTerritoryInvite}
      onJoined={onJoined}
    />
  )
}
