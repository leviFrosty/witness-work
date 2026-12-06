import type * as PurchasesModuleNamespace from 'react-native-purchases'

export type PurchasesModule = typeof PurchasesModuleNamespace

let loaded: PurchasesModule | null = null
let pending: Promise<PurchasesModule> | null = null

export function getPurchasesSync(): PurchasesModule | null {
  return loaded
}

export function loadPurchases(): Promise<PurchasesModule> {
  if (loaded) return Promise.resolve(loaded)
  pending ??= import('react-native-purchases')
    .then((mod) => {
      loaded = mod
      return mod
    })
    .catch((error: unknown) => {
      pending = null
      throw error
    })
  return pending
}
