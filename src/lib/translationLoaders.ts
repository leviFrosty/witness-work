import enUS from '@/locales/en-US.json'
import { unpackLocale } from '@/lib/unpackLocale'

export const translationLoaders = {
  'en-us': () => enUS,
  'de-de': () => unpackLocale(require('../locales/de-DE.json')),
  'es-es': () => unpackLocale(require('../locales/es-ES.json')),
  'fr-fr': () => unpackLocale(require('../locales/fr-FR.json')),
  'it-it': () => unpackLocale(require('../locales/it-IT.json')),
  'ja-jp': () => unpackLocale(require('../locales/ja-JP.json')),
  'ko-kr': () => unpackLocale(require('../locales/ko-KR.json')),
  'nl-nl': () => unpackLocale(require('../locales/nl-NL.json')),
  'pt-br': () => unpackLocale(require('../locales/pt-BR.json')),
  'pt-pt': () => unpackLocale(require('../locales/pt-PT.json')),
  'ru-ru': () => unpackLocale(require('../locales/ru-RU.json')),
  'vi-vn': () => unpackLocale(require('../locales/vi-VN.json')),
  'zh-hant-tw': () => unpackLocale(require('../locales/zh-TW.json')),
  'zh-hans-cn': () => unpackLocale(require('../locales/zh-CN.json')),
  'sw-ke': () => unpackLocale(require('../locales/sw-KE.json')),
  'uk-ua': () => unpackLocale(require('../locales/uk-UA.json')),
  'bem-zm': () => unpackLocale(require('../locales/bem-ZM.json')),
  'rw-rw': () => unpackLocale(require('../locales/rw-RW.json')),
  ar: () => unpackLocale(require('../locales/ar.json')),
}
