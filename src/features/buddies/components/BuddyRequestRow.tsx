import { useRef, useState } from 'react'
import { X as XIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import Text from '@/components/ui/MyText'
import XView from '@/components/ui/layout/XView'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import BuddyListRow from '@/features/buddies/components/BuddyListRow'
import { alertBuddiesError } from '@/features/buddies/lib/buddiesErrorAlert'
import {
  confirmBuddyClaim,
  promptRejectBuddyClaim,
} from '@/features/buddies/lib/claimActions'
import type { IncomingClaim } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { formatRelative } from '@/lib/dates'

export default function BuddyRequestRow({
  claim,
  last,
}: {
  claim: IncomingClaim
  last: boolean
}) {
  const theme = useTheme()
  const label = useBuddies((state) =>
    state.outgoingInvites
      .find((invite) => invite.inviteId === claim.inviteId)
      ?.label?.trim()
  )
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  const run = async (action: () => Promise<void>) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      await action()
    } catch (error) {
      alertBuddiesError(i18n.t('buddies_errorRequestTitle'), error)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const confirm = () => run(() => confirmBuddyClaim(claim.inviteId))

  const decline = () => {
    if (inFlight.current) return
    promptRejectBuddyClaim({
      inviteId: claim.inviteId,
      name: claim.name,
      run,
    })
  }

  return (
    <BuddyListRow
      last={last}
      leading={<BuddyAvatar avatar={claim.avatar} name={claim.name} />}
      title={claim.name}
      subtitle={
        label
          ? i18n.t('buddies_acceptedLink', { label })
          : i18n.t('buddies_requestRowSubtitle', {
              time: formatRelative(claim.receivedAt),
            })
      }
      actions={
        busy
          ? []
          : [
              {
                id: 'confirm',
                title: i18n.t('buddies_confirm'),
                systemImage: 'checkmark.circle',
                onPress: () => void confirm(),
              },
              [
                {
                  id: 'decline',
                  title: i18n.t('buddies_declineEllipsis'),
                  systemImage: 'xmark.circle',
                  destructive: true,
                  onPress: decline,
                },
              ],
            ]
      }
      trailing={
        <XView style={{ gap: (MIN_TOUCH_TARGET - theme.fontSize()) / 2 }}>
          <Button
            disabled={busy}
            onPress={confirm}
            style={{
              backgroundColor: theme.colors.accent,
              borderRadius: 999,
              paddingHorizontal: 14,
              paddingVertical: 7,
            }}
          >
            <Text
              style={{
                color: theme.colors.textInverse,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {i18n.t('buddies_confirm')}
            </Text>
          </Button>
          <IconButton
            icon={XIcon}
            frame
            onPress={busy ? undefined : decline}
            accessibilityLabel={i18n.t('buddies_decline')}
            color={theme.colors.textAlt}
          />
        </XView>
      }
    />
  )
}
