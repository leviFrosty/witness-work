import { Platform } from 'react-native'

export function androidSource(installer: string | null | undefined) {
  if (installer === undefined || installer === 'com.android.vending')
    return 'play'
  return 'direct'
}

let source: ReturnType<typeof androidSource> | undefined
export function androidUpdateSource() {
  if (Platform.OS !== 'android') return undefined
  if (!source) {
    const { installerPackage } =
      require('../../../modules/install-source') as typeof import('../../../modules/install-source')
    source = androidSource(installerPackage())
  }
  return source
}
