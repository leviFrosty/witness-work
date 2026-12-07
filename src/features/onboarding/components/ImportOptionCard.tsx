import { CircleCheck as CircleCheckIcon } from 'lucide-react-native'
import { View } from 'react-native'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import useTheme from '@/contexts/theme'
import i18n, { TranslationKey } from '@/lib/locales'

const ImportOptionCard = ({
  icon,
  color,
  titleKey,
  descKey,
  disabled,
  disabledNoteKey,
  completedStatus,
  onPress,
}: {
  icon: AppIcon
  color: string
  titleKey: TranslationKey
  descKey: TranslationKey
  disabled?: boolean
  disabledNoteKey?: TranslationKey
  completedStatus?: string
  onPress: () => void
}) => {
  const theme = useTheme()
  const showCompleted = !!completedStatus && !(disabled && disabledNoteKey)
  const subtitle =
    disabled && disabledNoteKey
      ? i18n.t(disabledNoteKey)
      : (completedStatus ?? i18n.t(descKey))
  return (
    <Button
      onPress={onPress}
      disabled={disabled}
      noTransform
      style={{ marginBottom: 10, opacity: disabled ? 0.5 : 1 }}
    >
      <Card
        flexDirection='row'
        style={{
          alignItems: 'center',
          gap: 14,
          paddingVertical: 16,
          borderWidth: 1,
          borderColor: completedStatus
            ? theme.colors.accentTranslucent
            : 'transparent',
        }}
      >
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: color,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <LucideIcon icon={icon} size={18} color={theme.colors.textInverse} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontFamily: theme.fonts.semiBold }}>
            {i18n.t(titleKey)}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: showCompleted ? theme.colors.accent : theme.colors.textAlt,
              fontFamily: showCompleted
                ? theme.fonts.medium
                : theme.fonts.regular,
            }}
          >
            {subtitle}
          </Text>
        </View>
        {completedStatus ? (
          <LucideIcon
            icon={CircleCheckIcon}
            size={22}
            color={theme.colors.accent}
          />
        ) : null}
      </Card>
    </Button>
  )
}

export default ImportOptionCard
