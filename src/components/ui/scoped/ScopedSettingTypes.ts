import type { ReactNode } from 'react'

export type ScopedSubject = {
  id: string
  name: string
  renderAvatar: (size: number) => ReactNode
}

export type ScopedSettingModel<T> = {
  value: T
  source: 'subject' | 'all'
  inherited: T
  overriddenBy: { subject: ScopedSubject; value: T }[]
  set: (value: T) => void
  reset?: () => void
}
