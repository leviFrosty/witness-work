import {
  homeTabScreens,
  isLazyHomeTabName,
} from '@/app/navigation/homeTabScreens'
import { settingsDetailScreens } from '@/app/navigation/settingsDetailScreens'
import { preloadLazyScreen } from '@/lib/lazyScreen'

const DEFAULT_SETTINGS_DETAIL = 'PreferencesPublisher'

const defaultSettingsDetail = settingsDetailScreens.find(
  (screen) => screen.name === DEFAULT_SETTINGS_DETAIL
)

export function preloadHomeTab(name: string): Promise<boolean> {
  if (name === 'Home') return Promise.resolve(true)
  if (name === 'Tools' || !isLazyHomeTabName(name))
    return Promise.resolve(false)

  const screen = homeTabScreens[name].getComponent()
  const primary = preloadLazyScreen(screen)
  if (name !== 'Settings' || !defaultSettingsDetail) return primary

  return Promise.all([
    primary,
    preloadLazyScreen(defaultSettingsDetail.getComponent()),
  ]).then(([tabOk, detailOk]) => tabOk && detailOk)
}
