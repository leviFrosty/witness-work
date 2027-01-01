import { requireOptionalNativeModule } from 'expo-modules-core'

export function installerPackage(): string | null | undefined {
  try {
    return requireOptionalNativeModule<{ installer(): string | null }>(
      'WitnessWorkInstallSource'
    )?.installer()
  } catch {
    return undefined
  }
}
