import { registerRootComponent } from 'expo'
import { APP_FONTS } from '@/app/useAppFonts'
import { loadFonts } from '@/lib/fonts/loadFonts'
import type { WebTabMessage } from '@/lib/serverAccount/webTabs'
import { startInstallPromptCapture } from '@/lib/webInstall/installPrompt'
import { webLinks } from '@/lib/webLinks/webLinks'
import { webStorageBoot } from '@/lib/webStorage/boot'

export function beforeAppLoads(loadApp: () => void) {
  startInstallPromptCapture()
  void loadFonts(APP_FONTS).catch(() => undefined)
  const storage = webStorageBoot.prepare()

  void storage.then(async (launch) => {
    require('@/lib/appUpdate/localOnlyStorage').restoreLocalOnly()
    const translations = (
      require('@/lib/locales') as typeof import('@/lib/locales')
    ).translationsLoaded()
    const links = webLinks.start(window, launch)

    if (__DEV__)
      require('@/app/dev-harness/webSession').installWebSessionHarness()

    if (launch.activeTab) {
      const account = (
        require('@/lib/serverAccount') as typeof import('@/lib/serverAccount')
      ).webAccount
      const accountReady = account
        ? account
            .start()
            .then((state) => {
              const signedInAs =
                state.status === 'signedIn' ? state.accountId : null
              if (signedInAs) {
                ;(
                  require('@/app/launch/UnlockedAppLoader') as typeof import('@/app/launch/UnlockedAppLoader')
                ).preloadUnlockedApp()
              }
              return (
                require('@/app/web-sign-in/webSignUpRuntime') as typeof import('@/app/web-sign-in/webSignUpRuntime')
              )
                .webSignUp()
                .resume(signedInAs)
                .catch(() => undefined)
            })
            .catch(() => undefined)
        : Promise.resolve()

      await Promise.all([translations, links, accountReady])
      return loadApp()
    }

    await Promise.all([translations, links])
    const { reloadPage, sessionTabs } =
      require('@/lib/serverAccount/webTabs') as typeof import('@/lib/serverAccount/webTabs')
    sessionTabs.subscribe((message: WebTabMessage) => {
      if (message.type === 'wiped') reloadPage()
    })
    registerRootComponent(require('@/app/launch/OpenInAnotherTabRoot').default)
  })
}
