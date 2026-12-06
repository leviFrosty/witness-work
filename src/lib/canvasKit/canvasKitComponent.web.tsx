import {
  Suspense,
  lazy,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import FallbackOnError from '@/lib/canvasKit/FallbackOnError'
import { loadCanvasKit } from '@/lib/canvasKit/loadCanvasKit'
import { reportCanvasKitFailure } from '@/lib/canvasKit/reportCanvasKitFailure'

function RetryOnOnline({
  fallback,
  onOnline,
}: {
  fallback: ReactNode
  onOnline: () => void
}) {
  useEffect(() => {
    if (typeof window === 'undefined') return
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [onOnline])
  return <>{fallback}</>
}

export function canvasKitComponent<P extends object>(
  load: () => ComponentType<P> | Promise<ComponentType<P>>,
  fallback?: (props: P) => ReactNode
): ComponentType<P> {
  const make = () =>
    lazy(async () => {
      await loadCanvasKit()
      return { default: await load() }
    })
  const holder = { Component: make() }

  return function CanvasKitComponent(props: P) {
    const [attempt, setAttempt] = useState(0)
    const Loaded = holder.Component
    const waiting = fallback?.(props) ?? null
    const retry = () => {
      holder.Component = make()
      setAttempt((count) => count + 1)
    }
    return (
      <FallbackOnError
        key={attempt}
        fallback={<RetryOnOnline fallback={waiting} onOnline={retry} />}
        onError={reportCanvasKitFailure}
      >
        <Suspense fallback={waiting}>
          <Loaded {...props} />
        </Suspense>
      </FallbackOnError>
    )
  }
}
