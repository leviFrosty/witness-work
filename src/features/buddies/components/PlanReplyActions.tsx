import { View } from 'react-native'
import { CheckCircle2, Clock3, XCircle } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useReadableAccent from '@/hooks/useReadableAccent'
import i18n from '@/lib/locales'
import type { ShareReply } from '../lib/schemas'
import type { IncomingShare } from '../lib/state'
import { SuggestPlanTime, type SuggestionAction } from './PlanTimeSuggestions'

function ReplyTile({
  icon,
  color,
  label,
  description,
  onPress,
  disabled,
}: {
  icon: AppIcon
  color: string
  label: string
  description?: string
  onPress: () => void
  disabled: boolean
}) {
  const { colors, fonts, numbers } = useTheme()
  return (
    <Button
      accessibilityRole='button'
      accessibilityLabel={description ?? label}
      disabled={disabled}
      onPress={onPress}
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 12,
        paddingHorizontal: 4,
        minHeight: 76,
        borderRadius: numbers.borderRadiusMd,
        borderCurve: 'continuous',
        backgroundColor: colors.card,
        borderColor: colors.border,
        borderWidth: 1,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <LucideIcon icon={icon} size={22} color={color} />
      <Text
        style={{
          fontSize: 13,
          fontFamily: fonts.semiBold,
          color,
          textAlign: 'center',
        }}
      >
        {label}
      </Text>
    </Button>
  )
}

export default function PlanReplyActions({
  share,
  canPropose,
  disabled,
  answer,
}: {
  share: IncomingShare
  canPropose: boolean
  disabled: boolean
  answer: (reply: ShareReply) => void
}) {
  const { colors } = useTheme()
  const accent = useReadableAccent()
  const tiles = (suggest?: SuggestionAction) => {
    const busy = disabled || !!suggest?.busy
    return (
      <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 16 }}>
        <ReplyTile
          icon={CheckCircle2}
          color={accent}
          label={i18n.t('buddies_going')}
          disabled={busy}
          onPress={() => answer('going')}
        />
        {suggest && (
          <ReplyTile
            icon={Clock3}
            color={colors.purple}
            label={i18n.t('sharedContacts.suggestTimeShort')}
            description={suggest.label}
            disabled={busy}
            onPress={suggest.toggle}
          />
        )}
        <ReplyTile
          icon={XCircle}
          color={colors.error}
          label={i18n.t('buddies_cantMakeIt')}
          disabled={busy}
          onPress={() => answer('declined')}
        />
      </View>
    )
  }
  return canPropose ? (
    <SuggestPlanTime share={share} renderActions={tiles} />
  ) : (
    <View style={{ paddingHorizontal: 16 }}>{tiles()}</View>
  )
}
