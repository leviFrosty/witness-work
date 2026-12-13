import type { ReactNode } from 'react'
import Avatar from '@/components/ui/Avatar'
import { resolvePersonAvatar } from '@/features/contacts/lib/sharedContactLabels'

export default function SharedPersonAvatar({
  name,
  avatar,
  emoji,
  color,
  size = 36,
  children,
}: {
  name: string
  avatar?: string
  emoji?: string
  color?: string
  size?: number
  children?: ReactNode
}) {
  return (
    <Avatar
      avatar={resolvePersonAvatar(avatar, emoji)}
      name={name}
      size={size}
      background={color}
    >
      {children}
    </Avatar>
  )
}
