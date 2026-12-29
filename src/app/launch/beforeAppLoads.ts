export function beforeAppLoads(loadApp: () => void) {
  require('@/lib/appUpdate/localOnlyStorage').restoreLocalOnly()
  if (__DEV__) require('@/app/dev-harness/networkLog').installNetworkLog()
  loadApp()
}
