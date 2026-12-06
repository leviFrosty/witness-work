import type { ComponentType, ReactNode } from 'react'

export function lazyComponent<P extends object>(
  load: () => ComponentType<P>,
  _fallback?: (props: P) => ReactNode
): ComponentType<P> {
  return function LazyComponent(props: P) {
    const Component = load()
    return <Component {...props} />
  }
}
