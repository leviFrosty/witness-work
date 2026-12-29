import type { PropsWithChildren } from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from 'react-native-safe-area-context'
import { WifiOff } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { useLocalOnly } from '@/lib/appUpdate/localOnly'
import i18n from '@/lib/locales'
import { openAppUpdate } from '@/lib/storeListing'

export default function OfflineUpdateLayout({ children }: PropsWithChildren) {
  const insets = useSafeAreaInsets()
  const theme = useTheme()
  const offline = useLocalOnly((state) => !!state.restriction)
  return (
    <View style={styles.fill}>
      {offline && (
        <View
          style={{ paddingTop: insets.top, backgroundColor: theme.colors.card }}
        >
          <Button
            accessibilityRole='button'
            testID='offline-update-banner'
            onPress={() => void openAppUpdate()}
            style={[
              styles.banner,
              {
                paddingLeft: insets.left + 16,
                paddingRight: insets.right + 16,
              },
            ]}
          >
            <WifiOff size={18} color={theme.colors.text} />
            <Text style={{ flex: 1, fontSize: theme.fontSize('sm') }}>
              {i18n.t('updateRequired_banner')}
            </Text>
            <Text
              style={{
                color: theme.colors.accent,
                fontFamily: theme.fonts.bold,
                fontSize: theme.fontSize('md'),
              }}
            >
              {i18n.t(
                Platform.OS === 'web'
                  ? 'updateRequired_bannerReload'
                  : 'updateRequired_bannerUpdate'
              )}
            </Text>
          </Button>
        </View>
      )}
      <SafeAreaInsetsContext.Provider
        value={offline ? { ...insets, top: 0 } : insets}
      >
        <View style={styles.fill}>{children}</View>
      </SafeAreaInsetsContext.Provider>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingVertical: 10,
    gap: 10,
  },
})
