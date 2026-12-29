import { useEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'react-native-reanimated'

export default function useProgressMinutes(minutes: number, period: string) {
  const reduced = useReducedMotion()
  const [display, setDisplay] = useState({ minutes, period })
  const current = useRef(display)
  useEffect(() => {
    const from = current.current
    if (from.minutes === minutes && from.period === period) return
    const publish = (value: number) => {
      current.current = { minutes: value, period }
      setDisplay(current.current)
    }
    if (reduced || from.period !== period) {
      publish(minutes)
      return
    }
    let start: number | undefined
    let frame: number
    const advance = (now: number) => {
      start ??= now
      const t = Math.min(1, (now - start) / 440)
      const value = Math.round(
        from.minutes + (minutes - from.minutes) * (1 - (1 - t) ** 3)
      )
      if (current.current.minutes !== value) publish(value)
      if (t < 1) frame = requestAnimationFrame(advance)
    }
    frame = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(frame)
  }, [minutes, period, reduced])
  return reduced || display.period !== period ? minutes : display.minutes
}
