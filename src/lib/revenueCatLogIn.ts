import { loadPurchases } from '@/lib/purchasesModule'
import {
  devRevenueCatLogInsFail,
  noteRevenueCatAppUserId,
} from '@/lib/revenueCatIdentity'

export const logInRevenueCat = async (appUserId: string) => {
  if (devRevenueCatLogInsFail())
    throw new Error('The Internet connection appears to be offline.')
  const { default: Purchases } = await loadPurchases()
  const result = await Purchases.logIn(appUserId)
  noteRevenueCatAppUserId(appUserId)
  return result
}
