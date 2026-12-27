import { useCallback, useEffect, useState } from 'react'
import { useIsFocused } from '@react-navigation/native'
import { addForegroundListener } from '@/lib/appLifecycle'
import { addReconnectListener } from '@/lib/http/online'

export function useFocusedReload() {
  const focused = useIsFocused()
  const [reloads, setReloads] = useState(0)
  const reload = useCallback(() => setReloads((count) => count + 1), [])

  useEffect(() => {
    if (!focused) return
    const foreground = addForegroundListener(reload)
    const reconnect = addReconnectListener(reload)
    return () => {
      foreground.remove()
      reconnect.remove()
    }
  }, [focused, reload])

  return { focused, reloads, reload }
}
