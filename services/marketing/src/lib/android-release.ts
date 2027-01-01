import config from '../../config/android.json' with { type: 'json' }

export type AndroidRelease = {
  version: string | null
  versionCode: number | null
}

export function androidRelease(value: AndroidRelease): AndroidRelease {
  const { version, versionCode } = value
  const unpublished = version === null && versionCode === null
  const published =
    typeof version === 'string' &&
    /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version) &&
    typeof versionCode === 'number' &&
    Number.isSafeInteger(versionCode) &&
    versionCode > 0 &&
    versionCode <= 2_100_000_000
  if (!unpublished && !published) {
    throw new Error('Invalid Android release in config/android.json')
  }
  return { version, versionCode }
}

export const ANDROID_RELEASE = androidRelease(config)
