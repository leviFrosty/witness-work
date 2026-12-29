import { type ComponentProps, createContext, useContext, useRef } from 'react'
import type { ScrollView, View } from 'react-native'
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view'
import { inputLayout } from '@/components/ui/inputs/InputLayout'

const gutter = inputLayout.horizontalPadding

type SettingsScrollContextValue = {
  reveal: (row: View, animated: boolean) => void
}

export const SettingsScrollContext =
  createContext<SettingsScrollContextValue | null>(null)

export const useSettingsScroll = () => useContext(SettingsScrollContext)

export function useSettingsScrollReveal() {
  const scrollRef = useRef<ScrollView | null>(null)
  const viewportHeight = useRef(0)

  const setScrollNode = (node: ScrollView | null) => {
    scrollRef.current = node
  }

  const setViewportHeight = (height: number) => {
    viewportHeight.current = height
  }

  const reveal: SettingsScrollContextValue['reveal'] = (row, animated) => {
    const scroll = scrollRef.current
    const content = scroll?.getInnerViewRef()
    if (!scroll || !content) return
    row.measureLayout(
      content,
      (_x, y, _width, height) => {
        const centered = y - Math.max(0, (viewportHeight.current - height) / 2)
        scroll.scrollTo({ y: Math.max(0, centered), animated })
      },
      () => {}
    )
  }

  return { setScrollNode, setViewportHeight, reveal }
}

type Props = Omit<
  ComponentProps<typeof KeyboardAwareScrollView>,
  'innerRef'
> & {
  innerRef?: (node: ScrollView | null) => void
}

export default function SettingsScrollView({
  innerRef,
  onLayout,
  style,
  contentContainerStyle,
  ...props
}: Props) {
  const { setScrollNode, setViewportHeight, reveal } = useSettingsScrollReveal()

  return (
    <SettingsScrollContext value={{ reveal }}>
      <KeyboardAwareScrollView
        {...props}
        style={[style, { marginHorizontal: -gutter }]}
        contentContainerStyle={[
          contentContainerStyle,
          { paddingHorizontal: gutter },
        ]}
        innerRef={(node) => {
          const scroll = node as unknown as ScrollView | null
          setScrollNode(scroll)
          innerRef?.(scroll)
        }}
        onLayout={(event) => {
          setViewportHeight(event.nativeEvent.layout.height)
          onLayout?.(event)
        }}
      />
    </SettingsScrollContext>
  )
}
