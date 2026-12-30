import type { ProfileAvatar } from '@/types/avatar'

export function resolvePersonAvatar(
  avatar?: string,
  emoji?: string
): ProfileAvatar {
  if (emoji && emoji.trim().length > 0) {
    return { type: 'emoji', value: emoji.trim() }
  }
  if (avatar && avatar.trim().length > 0) {
    const trimmed = avatar.trim()
    if (
      /^(https?:|data:|file:|blob:|webphoto:|\/)/i.test(trimmed) ||
      trimmed.includes('.')
    ) {
      return { type: 'image', value: trimmed }
    }
    return { type: 'emoji', value: trimmed }
  }
  return { type: 'none', value: '' }
}
