import { preloadLottie } from '@/vendor/web/lottieView'

export function prepareConfetti() {
  void import('@/providers/ConfettiLottie').catch(() => undefined)
  void preloadLottie().catch(() => undefined)
}
