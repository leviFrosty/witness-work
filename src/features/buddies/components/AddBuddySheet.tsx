import { useRef, useState } from 'react'
import { View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import { ClipboardPaste, Link, QrCode, ScanLine, X } from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import {
  ChevronBackwardIcon,
  ChevronForwardIcon,
} from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import Sheet from '@/components/ui/Sheet'
import useTheme from '@/contexts/theme'
import BuddiesSection from '@/features/buddies/components/BuddiesSection'
import BuddySharingReview from '@/features/buddies/components/BuddySharingReview'
import EnterInviteLink from '@/features/buddies/components/EnterInviteLink'
import { useBuddyLimits } from '@/features/buddies/lib/currentBuddyLimits'
import { occupiedBuddySpots } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { analytics } from '@/lib/analytics'
import i18n from '@/lib/locales'
import { useProfile } from '@/stores/profile'
import type { RootStackNavigation } from '@/types/rootStack'

type Method = 'link' | 'qr' | 'scan' | 'paste'
export type AddBuddyMenu = 'add' | 'receive'

function Choice({
  icon,
  title,
  hint,
  onPress,
  last = false,
}: {
  icon: AppIcon
  title: string
  hint?: string
  onPress: () => void
  last?: boolean
}) {
  const theme = useTheme()
  return (
    <Button
      accessibilityRole='button'
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        minHeight: 60,
        paddingVertical: 14,
        paddingHorizontal: 16,
        borderBottomWidth: last ? 0 : 1,
        borderColor: theme.colors.border,
      }}
    >
      <LucideIcon icon={icon} size={22} color={theme.colors.accent} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ fontFamily: theme.fonts.semiBold }}>{title}</Text>
        {hint && (
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {hint}
          </Text>
        )}
      </View>
      <LucideIcon
        icon={ChevronForwardIcon}
        size={18}
        color={theme.colors.textAlt}
      />
    </Button>
  )
}

export default function AddBuddySheet({
  menu,
  onClose,
  onShare,
}: {
  menu: AddBuddyMenu | null
  onClose: () => void
  onShare: () => void
}) {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const [step, setStep] = useState<'link' | 'qr' | 'paste' | null>(null)
  const afterClose = useRef<(() => void) | null>(null)
  const firstTime = useBuddies((state) => !state.onboardingComplete)
  const hasName = useProfile((state) => !!state.name.trim())
  const { maxOpenInvites, maxBuddies } = useBuddyLimits()
  const atLimit = useBuddies(
    (state) => state.outgoingInvites.length >= maxOpenInvites
  )
  const full = useBuddies((state) => occupiedBuddySpots(state) >= maxBuddies)
  const finish = (action: () => void) => {
    afterClose.current = action
    onClose()
  }
  const send = (method: 'link' | 'qr') =>
    finish(
      method === 'link'
        ? onShare
        : () => navigation.navigate('Buddy Code', { mode: 'code' })
    )
  const choose = (method: Method) => {
    analytics.capture('buddies_add_method_selected', { method })
    if (method === 'scan')
      finish(() => navigation.navigate('Buddy Code', { mode: 'scan' }))
    else if (method === 'paste' || firstTime || !hasName) setStep(method)
    else send(method)
  }
  const title =
    step === 'paste'
      ? i18n.t('buddies_enterInviteLink')
      : step
        ? i18n.t('buddies_onboardingProfileTitle')
        : menu === 'receive'
          ? i18n.t('buddies_receive')
          : i18n.t('buddies_add')
  return (
    <Sheet
      open={menu !== null}
      accessibilityLabel={title}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onClosed={() => {
        const action = afterClose.current
        afterClose.current = null
        setStep(null)
        action?.()
      }}
    >
      <Sheet.ScrollView contentContainerStyle={{ padding: 20, gap: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {step && (
            <IconButton
              icon={ChevronBackwardIcon}
              size='lg'
              accessibilityLabel={i18n.t('goBack')}
              onPress={() => setStep(null)}
            />
          )}
          <Text
            accessibilityRole='header'
            style={{
              flex: 1,
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('xl'),
            }}
          >
            {title}
          </Text>
          <IconButton
            icon={X}
            size='lg'
            accessibilityLabel={i18n.t('close')}
            onPress={onClose}
          />
        </View>
        {full ? (
          <Text>{i18n.t('buddies_codeFull', { max: maxBuddies })}</Text>
        ) : step === 'paste' ? (
          <EnterInviteLink
            onSubmit={(link) =>
              finish(() => navigation.navigate('Buddy Invite', { link }))
            }
          />
        ) : step ? (
          <>
            <BuddySharingReview />
            <ActionButton disabled={!hasName} onPress={() => send(step)}>
              {i18n.t(
                step === 'link' ? 'buddies_shareInviteLink' : 'buddies_showCode'
              )}
            </ActionButton>
          </>
        ) : (
          <>
            {menu !== 'receive' &&
              (atLimit ? (
                <Text>
                  {i18n.t('buddies_openInvitesLimit', { max: maxOpenInvites })}
                </Text>
              ) : (
                <BuddiesSection
                  title={i18n.t('buddies_inviteSomeone')}
                  footer={i18n.t('buddies_inviteTerms')}
                >
                  <Choice
                    icon={Link}
                    title={i18n.t('buddies_shareInviteLink')}
                    hint={i18n.t('buddies_shareInviteHint')}
                    onPress={() => choose('link')}
                  />
                  <Choice
                    icon={QrCode}
                    title={i18n.t('buddies_showCode')}
                    hint={i18n.t('buddies_showCodeHint')}
                    onPress={() => choose('qr')}
                    last
                  />
                </BuddiesSection>
              ))}
            <BuddiesSection
              title={
                menu === 'receive' ? undefined : i18n.t('buddies_haveInvite')
              }
            >
              <Choice
                icon={ScanLine}
                title={i18n.t('buddies_scanCode')}
                onPress={() => choose('scan')}
              />
              <Choice
                icon={ClipboardPaste}
                title={i18n.t('buddies_enterInviteLink')}
                onPress={() => choose('paste')}
                last
              />
            </BuddiesSection>
          </>
        )}
      </Sheet.ScrollView>
    </Sheet>
  )
}
