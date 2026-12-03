import type { Colors } from '@/types/theme'

export const getCategorySegmentColors = (colors: Colors, minimal = false) =>
  minimal
    ? [colors.accent]
    : [
        colors.accent3,
        colors.info,
        colors.purple,
        colors.accent2,
        colors.teal,
        colors.indigo,
      ]
