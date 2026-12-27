import Constants from 'expo-constants'
import { LogBox } from 'react-native'
import { errorTracking } from '@/lib/errorTracking'
import { hotUpdater } from '@/lib/hotUpdater'
import { configureLogger } from '@/lib/logger'
import { perf } from '@/lib/perf'
import { installPerfProbe } from '@/lib/perfProbe'
import { usePreferences } from '@/stores/preferences'

export function initializeCommonApp(onPlatformInit?: () => void) {
  perf.mark('initializeApp')
  installPerfProbe()

  configureLogger(() => usePreferences.getState().developerTools)

  LogBox.ignoreLogs([
    'Sending `onAnimatedValueUpdate` with no listeners registered.',
  ])

  errorTracking.setContext({
    deviceId: Constants.sessionId,
    appOwnership: Constants.appOwnership || 'N/A',
    ...(Constants.appOwnership === 'expo' && Constants.expoVersion
      ? { expoAppVersion: Constants.expoVersion }
      : {}),
    updateChannel: hotUpdater.getChannel(),
    updateBundleId: hotUpdater.getBundleId(),
  })

  onPlatformInit?.()

  if (__DEV__) {
    require('@/app/dev-harness/installDevHarness').installDevHarness()
  } else if (process.env.EXPO_PUBLIC_PERF_PROBE === '1') {
    require('@/app/dev-harness/perfSetup').installPerfSetup()
  }
}
