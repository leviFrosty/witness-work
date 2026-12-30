export function startApp() {
  require('react-native-gesture-handler')
  require('@tamagui/native/setup-gesture-handler')
  const { registerRootComponent } = require('expo')
  const { beforeAppLoads } = require('./beforeAppLoads')

  beforeAppLoads(() => {
    if (typeof window !== 'undefined') {
      const {
        registerStaleChunkReloadReporter,
      } = require('@/lib/webOffline/staleChunk')
      const { analytics } = require('@/lib/analytics')
      registerStaleChunkReloadReporter(() =>
        analytics.capture('web_stale_chunk_reload')
      )
    }
    require('./recordLaunchLinks')

    registerRootComponent(require('../App').default)
  })
}
