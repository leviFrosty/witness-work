import { Download, WifiOff } from 'lucide-react-native'
import { useState } from 'react'
import { Platform, ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import ActionButton from '@/components/ui/ActionButton'
import FoldPane from '@/components/ui/layout/FoldPane'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { UpdateRequired } from '@/lib/appUpdate'

type Props = {
  required: UpdateRequired
  onUpdate: () => void
  onOffline: () => void
}

export default function UpdateRequiredScreen({
  required,
  onUpdate,
  onOffline,
}: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const [confirming, setConfirming] = useState(false)
  const Icon = confirming ? WifiOff : Download
  const web = Platform.OS === 'web'
  const { currentVersion, minVersion } = required

  return (
    <View
      style={[styles.container, { backgroundColor: theme.colors.background }]}
      accessibilityViewIsModal
    >
      <FoldPane>
        <ScrollView
          contentContainerStyle={[
            styles.content,
            { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
          ]}
        >
          <View
            style={[styles.iconCircle, { backgroundColor: theme.colors.card }]}
          >
            <Icon size={36} color={theme.colors.accent} />
          </View>
          <Text
            accessibilityRole='header'
            style={{
              fontSize: theme.fontSize('xl'),
              fontFamily: theme.fonts.bold,
              textAlign: 'center',
            }}
          >
            {i18n.t(
              confirming
                ? 'updateRequired_confirmTitle'
                : 'updateRequired_onlineTitle'
            )}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('md'),
              color: theme.colors.textAlt,
              textAlign: 'center',
            }}
          >
            {confirming
              ? i18n.t(
                  web ? 'updateRequired_confirmWeb' : 'updateRequired_confirm'
                )
              : i18n.t(
                  web ? 'updateRequired_onlineWeb' : 'updateRequired_online'
                )}
          </Text>
          {!confirming && currentVersion && minVersion && (
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textAlt,
                textAlign: 'center',
              }}
            >
              {i18n.t('updateRequired_version', {
                current: currentVersion,
                min: minVersion,
              })}
            </Text>
          )}
          <ActionButton
            onPress={confirming ? onOffline : onUpdate}
            submitShortcut={!confirming}
          >
            <Text
              style={{
                fontSize: theme.fontSize('lg'),
                color: theme.colors.textInverse,
                fontFamily: theme.fonts.bold,
              }}
            >
              {confirming
                ? i18n.t('updateRequired_confirmAction')
                : i18n.t(
                    web ? 'updateRequired_actionWeb' : 'updateRequired_action'
                  )}
            </Text>
          </ActionButton>
          <Button
            onPress={() => setConfirming(!confirming)}
            style={styles.secondary}
          >
            <Text
              style={{
                color: theme.colors.accent,
                fontSize: theme.fontSize('md'),
              }}
            >
              {i18n.t(confirming ? 'goBack' : 'updateRequired_offlineAction')}
            </Text>
          </Button>
        </ScrollView>
      </FoldPane>
    </View>
  )
}

const styles = StyleSheet.create({
  container: StyleSheet.absoluteFill,
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
    paddingHorizontal: 30,
  },
  secondary: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 },
  iconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
