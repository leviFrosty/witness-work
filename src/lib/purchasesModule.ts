import * as PurchasesModuleNamespace from 'react-native-purchases'

export type PurchasesModule = typeof PurchasesModuleNamespace

export function getPurchasesSync(): PurchasesModule | null {
  return PurchasesModuleNamespace
}

export function loadPurchases(): Promise<PurchasesModule> {
  return Promise.resolve(PurchasesModuleNamespace)
}
