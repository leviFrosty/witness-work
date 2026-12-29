import { useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { View } from 'react-native'
import type { LightHandle, Props } from '../types'
import type { createRoom } from './room'

let loadedCreateRoom: typeof createRoom | undefined

export function PixelRoom({
  ref,
  settings,
  onStats,
  onUnavailable,
  ...view
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const room = useRef<ReturnType<typeof createRoom> | null>(null)
  const pending = useRef<Parameters<LightHandle['submit']> | null>(null)
  const latest = useRef({ settings, onStats, onUnavailable })

  useLayoutEffect(() => {
    latest.current = { settings, onStats, onUnavailable }
    room.current?.configure(latest.current)
  }, [settings, onStats, onUnavailable])

  useLayoutEffect(() => {
    let mounted = true
    const attach = (factory: typeof createRoom) => {
      if (!mounted || !canvas.current) return
      try {
        room.current = factory(canvas.current, latest.current)
        if (pending.current) {
          room.current.submit(...pending.current)
          pending.current = null
        }
      } catch {
        latest.current.onUnavailable()
      }
    }
    if (loadedCreateRoom) {
      attach(loadedCreateRoom)
    } else {
      void import('./room')
        .then(({ createRoom: factory }) => {
          loadedCreateRoom = factory
          attach(factory)
        })
        .catch(() => {
          if (mounted) latest.current.onUnavailable()
        })
    }
    return () => {
      mounted = false
      room.current?.dispose()
      room.current = null
    }
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      async submit(pixels, mask, relief, optics) {
        if (room.current) room.current.submit(pixels, mask, relief, optics)
        else
          pending.current = [
            pixels.slice(),
            mask.slice(),
            relief.slice(),
            optics.slice(),
          ]
      },
    }),
    []
  )

  return (
    <View {...view}>
      <canvas
        ref={canvas}
        aria-hidden
        width={146}
        height={90}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          imageRendering: 'pixelated',
          pointerEvents: 'none',
        }}
      />
    </View>
  )
}
