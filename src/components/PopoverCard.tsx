import type { ReactNode } from 'react'
import { useRef, useState } from 'react'
import {
  Pressable,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native'

import Card from '@/components/ui/Card'
import ExpandingCardOverlay, {
  type ExpandingCardOrigin,
} from '@/components/ui/ExpandingCardOverlay'
import PointerHover, { HoverTint } from '@/components/ui/PointerHover'
import useTheme from '@/contexts/theme'

interface Props {
  children: ReactNode
  popoverContent: ReactNode | ((props: { close: () => void }) => ReactNode)
  accessibilityLabel: string
  accessibilityHint?: string
  containerStyle?: StyleProp<ViewStyle>
  cardStyle?: StyleProp<ViewStyle>
  expandedHeight?: number

  fill?: boolean
  disabled?: boolean
}

const PopoverCard = ({
  children,
  popoverContent,
  accessibilityLabel,
  accessibilityHint,
  containerStyle,
  cardStyle,
  expandedHeight,
  fill,
  disabled = false,
}: Props) => {
  const theme = useTheme()
  const cardRef = useRef<View>(null)
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [origin, setOrigin] = useState<ExpandingCardOrigin | null>(null)

  const openPopover = () => {
    cardRef.current?.measureInWindow((x, y, width, height) => {
      setOrigin({ x, y, width, height })
      setOpen(true)
    })
  }

  const close = () => setOpen(false)
  const content =
    typeof popoverContent === 'function'
      ? popoverContent({ close })
      : popoverContent

  return (
    <>
      <View
        ref={cardRef}
        collapsable={false}
        style={[containerStyle, fill && { alignSelf: 'stretch' }]}
      >
        <PointerHover onHoverChange={disabled ? undefined : setHovered}>
          <Pressable
            onPress={disabled ? undefined : openPopover}
            disabled={disabled}
            accessibilityRole={disabled ? undefined : 'button'}
            accessibilityLabel={accessibilityLabel}
            accessibilityHint={disabled ? undefined : accessibilityHint}
            style={({ pressed }) => [
              fill && { flex: 1 },
              { opacity: pressed && !disabled ? 0.6 : 1 },
            ]}
          >
            <Card style={[fill && { flex: 1 }, cardStyle]}>{children}</Card>
            <HoverTint
              visible={hovered && !disabled}
              borderRadius={
                StyleSheet.flatten(cardStyle)?.borderRadius ??
                theme.numbers.borderRadiusLg
              }
            />
          </Pressable>
        </PointerHover>
      </View>

      <ExpandingCardOverlay
        origin={origin}
        open={open}
        onClose={close}
        expandedHeight={expandedHeight}
      >
        {content}
      </ExpandingCardOverlay>
    </>
  )
}

export default PopoverCard
