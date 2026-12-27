import { StyleSheet } from 'react-native'

export const styles = StyleSheet.create({
  navContainer: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },

  navProgressSlot: {
    height: 6,
    marginBottom: 12,
    alignSelf: 'center',
    width: '70%',
    justifyContent: 'center',
  },
  navProgressTrack: {
    width: '100%',
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  navProgressFill: {
    height: '100%',
    borderRadius: 3,
  },
  navTitleRow: {
    position: 'relative',
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
  },
  navBack: {
    position: 'absolute',
    left: 0,
    width: 40,
    height: 40,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
  },
  navTitle: {
    fontSize: 24,
  },
  navSkip: {
    textDecorationLine: 'underline',
  },
  stepTitle: {
    fontSize: 32,
    marginBottom: 20,
  },
  stepContentContainer: {
    marginRight: 60,
  },
  description: {
    fontSize: 12,
  },
})
