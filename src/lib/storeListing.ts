import { Platform } from 'react-native'
import { androidUpdateSource } from '@/lib/appUpdate/androidSource'
import links from '@/constants/links'
import { openURL } from '@/lib/links'
import i18n from '@/lib/locales'
import { hasCapability } from '@/lib/platformCapabilities'
import { reloadIntoNewestVersion } from '@/lib/webOffline/newestVersion'

export const openStoreListing = (options?: {
  review?: boolean

  title?: string
}) => {
  if (androidUpdateSource() === 'direct') {
    return openURL(links.androidDirect, {
      alert: { title: options?.title },
    })
  }
  const android = Platform.OS === 'android'
  const url = android
    ? links.playStoreApp
    : options?.review
      ? links.appStoreReview
      : links.appStoreAnyStorefront
  return openURL(url, {
    ...(android && { fallbackUrl: links.playStore }),
    alert: {
      title: options?.title ?? i18n.t('failedToOpenLink'),
      description: i18n.t(
        android
          ? 'updateRequired_storeFailedAndroid'
          : 'updateRequired_storeFailed'
      ),
    },
  })
}

export const openAppUpdate = (options?: { title?: string }) => {
  if (hasCapability('storeListings')) return openStoreListing(options)
  return reloadIntoNewestVersion()
}
