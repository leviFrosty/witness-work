import { useRef, useState } from 'react'
import { View } from 'react-native'
import { X as XIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import ContextMenu from '@/components/ui/ContextMenu'
import IconButton from '@/components/ui/IconButton'
import Text from '@/components/ui/MyText'
import XView from '@/components/ui/layout/XView'
import { MIN_TOUCH_TARGET, touchTargetFrame } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { formatRelative } from '@/lib/dates'
import Haptics from '@/lib/haptics'
import i18n from '@/lib/locales'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { sharedContactsEngine } from '@/app/sharedContacts/sharedContactsService'

export type ContactInviteAnswer = 'open' | 'joined' | 'declined'

const dismissFrame = {
  ...touchTargetFrame(16),
  marginTop: Number(touchTargetFrame(16).marginVertical) + 10,
}

export type SharedContactNotificationRowProps = {
  fromInboxId: string
  fromName: string
  title: string
  subtitle?: string
  at: number
  unread: boolean
  inviteKey?: string
  inviteAnswer?: ContactInviteAnswer
  primaryActionLabel?: string
  onPrimaryAction?: () => void
  onPress?: () => void
  onDismiss?: () => void
  onJoined?: (contactId: string) => void
}

export default function SharedContactNotificationRow({
  fromInboxId,
  fromName,
  title,
  subtitle,
  at,
  unread,
  inviteKey,
  inviteAnswer,
  primaryActionLabel,
  onPrimaryAction,
  onPress,
  onDismiss,
  onJoined,
}: SharedContactNotificationRowProps) {
  const theme = useTheme()
  const [busy, setBusy] = useState(false)
  const answering = useRef(false)

  const buddy = useBuddies((state) =>
    fromInboxId
      ? state.buddies.find((b) => b.inboxId === fromInboxId)
      : undefined
  )
  const displayName = buddy ? buddyDisplayName(buddy) : fromName

  const answeredText =
    inviteAnswer === 'joined'
      ? i18n.t('buddies_carAnsweredJoined')
      : inviteAnswer === 'declined'
        ? i18n.t('buddies_carAnsweredDeclined')
        : undefined

  const respondInvite = async (key: string, choice: 'join' | 'decline') => {
    if (answering.current) return
    answering.current = true
    setBusy(true)
    try {
      if (choice === 'decline') {
        await sharedContactsEngine.declineContactInvite(key)
        return
      }
      const contactId = await sharedContactsEngine.joinContactInvite(key)
      if (contactId) {
        void Haptics.success()
        onJoined?.(contactId)
      }
    } finally {
      answering.current = false
      setBusy(false)
    }
  }

  return (
    <View style={{ gap: 10, paddingVertical: 12, paddingHorizontal: 14 }}>
      <XView style={{ gap: 10, alignItems: 'flex-start' }}>
        <ContextMenu
          style={{ flex: 1 }}
          onPress={onPress}
          accessibilityLabel={title}
          hoverRadius={theme.numbers.borderRadiusSm}
          actions={[
            onPress && {
              id: 'open',
              title: i18n.t('open'),
              systemImage: 'arrow.up.forward.app',
              onPress,
            },
            onDismiss && {
              id: 'dismiss',
              title: i18n.t('dismiss'),
              systemImage: 'xmark',
              onPress: onDismiss,
            },
          ]}
        >
          <XView style={{ gap: 10, alignItems: 'center' }}>
            <View>
              <BuddyAvatar
                avatar={buddy?.avatar}
                name={displayName}
                color={buddy}
                size={36}
              />
              {unread && (
                <View
                  accessibilityElementsHidden
                  style={{
                    position: 'absolute',
                    top: -2,
                    left: -2,
                    width: 10,
                    height: 10,
                    borderRadius: 5,
                    borderWidth: 1.5,
                    borderColor: theme.colors.card,
                    backgroundColor: theme.colors.accent,
                  }}
                />
              )}
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontFamily: theme.fonts.semiBold }}>{title}</Text>
              {subtitle ? (
                <Text
                  style={{
                    color: theme.colors.textAlt,
                    fontSize: theme.fontSize('sm'),
                  }}
                  numberOfLines={2}
                >
                  {subtitle}
                </Text>
              ) : null}
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('sm'),
                }}
              >
                {formatRelative(at)}
              </Text>
            </View>
          </XView>
        </ContextMenu>
        {onDismiss ? (
          <IconButton
            icon={XIcon}
            size={16}
            style={dismissFrame}
            accessibilityLabel={i18n.t('dismiss')}
            onPress={onDismiss}
          />
        ) : null}
      </XView>

      {inviteKey && inviteAnswer === 'open' ? (
        <XView style={{ gap: 8 }}>
          <Button
            testID={`notif-join-${inviteKey}`}
            disabled={busy}
            onPress={() => void respondInvite(inviteKey, 'join')}
            style={{
              flex: 1,
              minHeight: MIN_TOUCH_TARGET,
              borderRadius: 999,
              backgroundColor: theme.colors.accent,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 14,
            }}
          >
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textInverse,
              }}
            >
              {i18n.t('sharedContacts.notifJoin')}
            </Text>
          </Button>
          <Button
            disabled={busy}
            style={{
              minHeight: MIN_TOUCH_TARGET,
              borderRadius: 999,
              backgroundColor: theme.colors.backgroundLighter,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 14,
            }}
            onPress={() => void respondInvite(inviteKey, 'decline')}
          >
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
                color: theme.colors.text,
              }}
            >
              {i18n.t('sharedContacts.decline')}
            </Text>
          </Button>
        </XView>
      ) : primaryActionLabel && onPrimaryAction ? (
        <Button
          onPress={onPrimaryAction}
          style={{
            minHeight: MIN_TOUCH_TARGET,
            borderRadius: 999,
            backgroundColor: theme.colors.accentTranslucent,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 16,
          }}
        >
          <Text
            style={{
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('sm'),
              color: theme.colors.accent,
            }}
          >
            {primaryActionLabel}
          </Text>
        </Button>
      ) : answeredText ? (
        <Text style={{ color: theme.colors.textAlt }}>{answeredText}</Text>
      ) : null}
    </View>
  )
}
