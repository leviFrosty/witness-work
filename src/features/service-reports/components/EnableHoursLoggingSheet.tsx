import { Clock as ClockIcon } from 'lucide-react-native'
import { View } from 'react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import Sheet from '@/components/ui/Sheet'
import { lightModeColors } from '@/constants/theme'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

export interface EnableHoursLoggingSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onEnable: () => void
  onClosed?: () => void
}

const EnableHoursLoggingSheet = ({
  open,
  onOpenChange,
  onEnable,
  onClosed,
}: EnableHoursLoggingSheetProps) => {
  const theme = useTheme()
  const badgeGlyph =
    theme.colors.background === lightModeColors.background
      ? '#0F7535'
      : theme.colors.accent

  const handleEnable = () => {
    onEnable()
    onOpenChange(false)
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      backgroundColor={theme.colors.background}
      accessibilityLabel={i18n.t('hoursLoggingPrompt.title')}
      testID='enable-hours-logging-sheet'
    >
      <View
        style={{
          paddingHorizontal: inputLayout.horizontalPadding * 2,
          width: '100%',
          maxWidth: inputLayout.contentMaxWidth,
          alignSelf: 'center',
          paddingTop: 22,
          paddingBottom: 32,
          gap: 20,
        }}
      >
        <View style={{ gap: 12 }}>
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: theme.colors.accentTranslucent,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <LucideIcon icon={ClockIcon} size={22} color={badgeGlyph} />
          </View>

          <View style={{ gap: 6 }}>
            <Text
              accessibilityRole='header'
              style={{
                color: theme.colors.text,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('xl'),
              }}
            >
              {i18n.t('hoursLoggingPrompt.title')}
            </Text>
            <Text
              style={{
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
                lineHeight: 20,
              }}
            >
              {i18n.t('hoursLoggingPrompt.description')}
            </Text>
          </View>
        </View>

        <View style={{ gap: 8 }}>
          <ActionButton
            noTransform
            accessibilityRole='button'
            testID='enable-hours-logging-confirm'
            onPress={handleEnable}
          >
            {i18n.t('hoursLoggingPrompt.enable')}
          </ActionButton>

          <Button
            noTransform
            accessibilityRole='button'
            testID='enable-hours-logging-cancel'
            onPress={() => onOpenChange(false)}
            style={{
              alignSelf: 'center',
              minHeight: 44,
              paddingHorizontal: 16,
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                color: theme.colors.textAlt,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {i18n.t('notNow')}
            </Text>
          </Button>
        </View>
      </View>
    </Sheet>
  )
}

export default EnableHoursLoggingSheet
