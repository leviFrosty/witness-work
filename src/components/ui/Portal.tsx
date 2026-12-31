import {
  createContext,
  Fragment,
  type ReactElement,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useReducer,
} from 'react'
import { StyleSheet, View } from 'react-native'

type PortalEntry = {
  id: string
  node: ReactNode
}

type PortalAction =
  | { type: 'mount'; id: string; node: ReactNode }
  | { type: 'unmount'; id: string }

type PortalDispatch = (action: PortalAction) => void

const PortalDispatchContext = createContext<PortalDispatch | null>(null)

const portalReducer = (
  entries: PortalEntry[],
  action: PortalAction
): PortalEntry[] => {
  if (action.type === 'mount') {
    const index = entries.findIndex((entry) => entry.id === action.id)
    if (index === -1) {
      return [...entries, { id: action.id, node: action.node }]
    }
    if (entries[index].node === action.node) return entries
    return entries.map((entry, i) =>
      i === index ? { id: action.id, node: action.node } : entry
    )
  }
  const next = entries.filter((entry) => entry.id !== action.id)
  return next.length === entries.length ? entries : next
}

export const PortalProvider = ({
  children,
}: {
  children: ReactNode
}): ReactElement => {
  const [entries, dispatch] = useReducer(portalReducer, [])
  return (
    <PortalDispatchContext value={dispatch}>
      {children}
      {entries.map((entry) => (
        <Fragment key={entry.id}>{entry.node}</Fragment>
      ))}
    </PortalDispatchContext>
  )
}

export const Portal = ({
  children,
  zIndex,
}: {
  children: ReactNode
  zIndex?: number
}): ReactElement | null => {
  const dispatch = useContext(PortalDispatchContext)
  const id = useId()

  useLayoutEffect(() => {
    if (!dispatch) return
    dispatch({
      type: 'mount',
      id,
      node: (
        <View
          pointerEvents='box-none'
          style={[StyleSheet.absoluteFill, { maxWidth: '100%', zIndex }]}
        >
          {children}
        </View>
      ),
    })
  }, [dispatch, id, zIndex, children])

  useLayoutEffect(() => {
    if (!dispatch) return
    return () => {
      dispatch({ type: 'unmount', id })
    }
  }, [dispatch, id])

  return null
}
