import { getRandomBytes } from 'expo-crypto'
import apis from '@/constants/apis'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import { syncNow } from '@/lib/syncClock'

export const signingOptions = (accountKey: Uint8Array) => ({
  baseUrl: apis.accounts,
  key: deriveAccountSigningKey(accountKey),
  now: syncNow,
  randomBytes: getRandomBytes,
})
