import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { View, type ViewProps } from 'react-native'
import Animated, {
  useReducedMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated'
import { rowTransition } from '@/components/ui/ListRowMotion'
import type { ContactsListItem } from '@/features/contacts/lib/suggestedContactsList'

type Items = readonly ContactsListItem[]
const ContactItems = createContext<{
  items: Items
  previous: RefObject<Set<string> | null>
} | null>(null)

export function ContactsListMotion({
  items,
  children,
}: {
  items: Items
  children: ReactNode
}) {
  const previous = useRef<Set<string> | null>(null)
  useEffect(() => {
    previous.current = new Set(items.map((item) => item.key))
  }, [items])
  return (
    <ContactItems.Provider value={{ items, previous }}>
      {children}
    </ContactItems.Provider>
  )
}

export const ContactsListCell = forwardRef<View, ViewProps & { index: number }>(
  ({ index, style, ...props }, ref) => {
    const list = useContext(ContactItems)
    const key = list?.items[index]?.key
    const previous = list?.previous
    const reduced = useReducedMotion()
    const opacity = useSharedValue(1)
    useLayoutEffect(() => {
      opacity.value = 1
      if (!reduced && key && previous?.current && !previous.current.has(key)) {
        opacity.value = 0
        opacity.value = withDelay(100, withTiming(1, { duration: 120 }))
      }
    }, [opacity, previous, reduced, key])
    const reveal = useAnimatedStyle(() => ({ opacity: opacity.value }))
    return (
      <Animated.View
        key={key}
        ref={ref}
        style={style}
        {...props}
        layout={reduced ? undefined : rowTransition}
      >
        <Animated.View style={reveal}>{props.children}</Animated.View>
      </Animated.View>
    )
  }
)
ContactsListCell.displayName = 'ContactsListCell'
