import React from 'react'
import { createRoot } from 'react-dom/client'

export default function registerDomRootComponent(
  Component: React.ComponentType
): void {
  if (typeof window === 'undefined') return
  const rootTag = document.getElementById('root')
  if (!rootTag) return
  createRoot(rootTag).render(React.createElement(Component))
}
