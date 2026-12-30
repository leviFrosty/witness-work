import type { LandingLocale } from './i18n'

const APP_ID = '6469723047'
const PACKAGE = 'com.leviwilkerson.jwtime'

const APPLE_BADGES = new Set<LandingLocale>([
  'en-US',
  'de-DE',
  'es-ES',
  'fr-FR',
  'it-IT',
  'ja-JP',
  'ko-KR',
  'nl-NL',
  'pt-BR',
  'pt-PT',
  'ru-RU',
  'uk-UA',
  'vi-VN',
  'zh-CN',
  'zh-TW',
])

export function appStoreBadge(locale: LandingLocale) {
  return `/images/badges/app-store-${APPLE_BADGES.has(locale) ? locale : 'en-US'}.svg`
}

export function googlePlayUrl(locale: LandingLocale) {
  return `https://play.google.com/store/apps/details?id=${PACKAGE}&hl=${locale.replace('-', '_')}`
}

export function storeLinks(locale: LandingLocale) {
  return {
    appStore: `https://apps.apple.com/app/witnesswork/id${APP_ID}`,
    android: `/get/android?lang=${locale}`,
  }
}
