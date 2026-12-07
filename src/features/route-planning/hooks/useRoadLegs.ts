import { useEffect, useEffectEvent, useState } from 'react'
import { Platform } from 'react-native'
import type { Coordinate } from '@/types/contact'
import {
  knownRoadLegs,
  loadRoadLegs,
  type RoadLegs,
} from '@/features/route-planning/lib/roadLegs'

const IOS_SETTLE_MS = 500
const PAID_SETTLE_MS = 1500

export default function useRoadLegs(
  path: Coordinate[],
  options: { enabled?: boolean } = {}
): RoadLegs {
  const { enabled = true } = options
  const [legs, setLegs] = useState(knownRoadLegs)
  const signature = path
    .map((c) => `${c.latitude.toFixed(5)},${c.longitude.toFixed(5)}`)
    .join('|')
  const settleMs = Platform.OS === 'ios' ? IOS_SETTLE_MS : PAID_SETTLE_MS

  const load = useEffectEvent(async (signal: AbortSignal) => {
    if ((await loadRoadLegs(path, signal)) && !signal.aborted) {
      setLegs(knownRoadLegs())
    }
  })
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const timer = setTimeout(() => void load(controller.signal), settleMs)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [signature, enabled, settleMs])

  return legs
}
