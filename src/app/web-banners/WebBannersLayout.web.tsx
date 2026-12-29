import type { PropsWithChildren } from 'react'
import OfflineUpdateLayout from '@/app/update-required/OfflineUpdateLayout'
import { useLocalOnly } from '@/lib/appUpdate/localOnly'
import { StyleSheet, View } from 'react-native'
import {
  SafeAreaInsetsContext,
  useSafeAreaInsets,
} from 'react-native-safe-area-context'
import InstallAppBanner from '@/app/web-install/InstallAppBanner'
import OfflineBanner, {
  useOfflineBannerShows,
} from '@/app/web-offline/OfflineBanner'

export default function WebBannersLayout({ children }: PropsWithChildren) {
  const insets = useSafeAreaInsets()
  const offline = useOfflineBannerShows()
  const localOnly = useLocalOnly((state) => !!state.restriction)
  return (
    <OfflineUpdateLayout>
      {!localOnly && <OfflineBanner />}
      {!localOnly && <InstallAppBanner />}
      <View style={styles.fill}>
        {offline && !localOnly && insets.top > 0 ? (
          <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>
            {children}
          </SafeAreaInsetsContext.Provider>
        ) : (
          children
        )}
      </View>
    </OfflineUpdateLayout>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
