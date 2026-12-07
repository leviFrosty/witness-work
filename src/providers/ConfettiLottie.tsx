import type LottieView from 'lottie-react-native'
import { View } from 'react-native'
import FullWindowOverlay from '@/components/ui/FullWindowOverlay'

export type ConfettiLottieProps = {
  lottieRef: (instance: LottieView | null) => void
  onAnimationFinish: () => void
}

export default function ConfettiLottie({
  lottieRef,
  onAnimationFinish,
}: ConfettiLottieProps) {
  const Lottie: typeof LottieView = require('lottie-react-native').default
  return (
    <FullWindowOverlay>
      <View
        pointerEvents='none'
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
        }}
      >
        <Lottie
          autoPlay={false}
          loop={false}
          onAnimationFinish={onAnimationFinish}
          resizeMode='cover'
          ref={lottieRef}
          source={require('@/assets/lottie/confetti.json')}
          style={{
            width: '100%',
            height: '100%',
          }}
        />
      </View>
    </FullWindowOverlay>
  )
}
