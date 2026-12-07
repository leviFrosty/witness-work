import { Ellipsis as EllipsisIcon } from 'lucide-react-native'
import { useState } from 'react'
import { Pressable, View, type ViewStyle } from 'react-native'
import useTheme from '@/contexts/theme'
import LucideIcon from '@/components/ui/LucideIcon'
import PointerHover, { HoverTint } from '@/components/ui/PointerHover'
import { menuGroups } from '@/components/ui/menuEntries'
import { touchTargetFrame } from '@/components/ui/touchTarget'
import { webFocus } from '@/components/ui/webFocus'
import WebLayer, { useAnchor } from '@/components/ui/web/WebLayer'
import WebMenu, { MENU_MAX_WIDTH } from '@/components/ui/web/WebMenu'
import type { PullDownMenuProps } from '@/components/ui/PullDownMenu.types'

export type { PullDownMenuProps } from '@/components/ui/PullDownMenu.types'

export default function PullDownMenu({
  actions,
  accessibilityLabel,
  accessibilityHint,
  accessibilityValue,
  children,
  triggerSize = 20,
  triggerColor,
  pointerEffect = 'highlight',
  hoverRadius,
  focusMode,
  fill = false,
  onOpen,
  style,
  testID,
}: PullDownMenuProps) {
  const theme = useTheme()
  const [anchor, anchorRef] = useAnchor()
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const groups = menuGroups(actions)
  if (!groups.length) return null

  const frame: ViewStyle = children ? {} : touchTargetFrame(triggerSize)
  const radius = hoverRadius ?? (children ? undefined : 999)

  return (
    <View style={[fill && { alignSelf: 'stretch' }, style]}>
      <PointerHover onHoverChange={setHovered}>
        <Pressable
          {...(focusMode ? webFocus(focusMode) : undefined)}
          ref={anchorRef}
          onPress={() => {
            if (!open) onOpen?.()
            setOpen(!open)
          }}
          accessibilityRole='button'
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={accessibilityHint}
          accessibilityValue={
            accessibilityValue === undefined
              ? undefined
              : { text: accessibilityValue }
          }
          accessibilityState={{ expanded: open }}
          aria-haspopup='menu'
          aria-expanded={open}
          testID={testID}
          style={({ pressed }) => [
            frame,
            { borderRadius: radius },
            pressed && { opacity: 0.7 },
          ]}
        >
          {children ?? (
            <LucideIcon
              icon={EllipsisIcon}
              color={triggerColor ?? theme.colors.textAlt}
              size={triggerSize}
            />
          )}
          <HoverTint
            visible={hovered && pointerEffect !== 'none'}
            borderRadius={radius}
          />
        </Pressable>
      </PointerHover>
      <WebLayer
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        role='menu'
        label={accessibilityLabel}
        matchAnchorWidthUpTo={fill ? MENU_MAX_WIDTH : undefined}
        placement={{ align: children ? 'start' : 'end' }}
      >
        <WebMenu
          groups={groups}
          onSelect={(action) => {
            setOpen(false)
            action.onPress()
          }}
        />
      </WebLayer>
    </View>
  )
}
