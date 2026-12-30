import { ActivityIndicator, View } from 'react-native'
import { CloudOff as CloudOffIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import XView from '@/components/ui/layout/XView'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

export default function SyncUnavailableCard({
  onOpenSettings,
  onSwitchToCloud,
  switchingToCloud = false,
}: {
  onOpenSettings: () => void
  onSwitchToCloud?: () => void
  switchingToCloud?: boolean
}) {
  const theme = useTheme()

  return (
    <Card testID='icloud-unavailable-card' style={{ gap: 14 }}>
      <XView style={{ alignItems: 'center', gap: 12 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 10,
            borderCurve: 'continuous',
            backgroundColor: theme.colors.errorTranslucent,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <LucideIcon
            icon={CloudOffIcon}
            size={20}
            color={theme.colors.error}
          />
        </View>
        <Text
          accessibilityRole='header'
          style={{
            flex: 1,
            fontSize: theme.fontSize('lg'),
            fontFamily: theme.fonts.semiBold,
            color: theme.colors.text,
          }}
        >
          {i18n.t('iCloudUnavailableCard_title')}
        </Text>
      </XView>

      <Text
        style={{
          fontSize: theme.fontSize('md'),
          color: theme.colors.textAlt,
          lineHeight: theme.fontSize('md') * 1.35,
        }}
      >
        {i18n.t('iCloudUnavailableCard_body')}
      </Text>

      <View style={{ gap: 6 }}>
        <Button
          testID='icloud-unavailable-open-settings'
          accessibilityRole='button'
          onPress={onOpenSettings}
          disabled={switchingToCloud}
          style={{
            minHeight: 44,
            borderRadius: 999,
            paddingVertical: 11,
            paddingHorizontal: 20,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.colors.accentTranslucent,
          }}
        >
          <Text
            style={{
              fontSize: theme.fontSize('md'),
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.accent,
            }}
          >
            {i18n.t('iCloudUnavailableCard_openSettings')}
          </Text>
        </Button>

        {onSwitchToCloud && (
          <Button
            testID='icloud-unavailable-switch-cloud'
            accessibilityRole='button'
            onPress={onSwitchToCloud}
            disabled={switchingToCloud}
            style={{
              minHeight: 44,
              borderRadius: 999,
              paddingVertical: 10,
              paddingHorizontal: 20,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {switchingToCloud ? (
              <ActivityIndicator size='small' color={theme.colors.textAlt} />
            ) : (
              <Text
                style={{
                  fontSize: theme.fontSize('sm'),
                  fontFamily: theme.fonts.medium,
                  color: theme.colors.textAlt,
                }}
              >
                {i18n.t('iCloudUnavailableCard_switchCloud')}
              </Text>
            )}
          </Button>
        )}
      </View>
    </Card>
  )
}
