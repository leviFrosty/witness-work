export function startGuest() {
  require('react-native-gesture-handler')
  const { registerRootComponent } = require('expo')

  registerRootComponent(require('./TerritoryGuestRoot').default)
}
