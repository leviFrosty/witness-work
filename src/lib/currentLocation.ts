import * as Location from 'expo-location'
import { create } from 'zustand'
import type { Coordinate } from '@/types/contact'
import { errorTracking } from '@/lib/errorTracking'
import { isExpectedLocationError } from '@/lib/locationError'

const LAST_KNOWN_MAX_AGE_MS = 2 * 60_000
const LAST_KNOWN_MAX_ACCURACY_M = 200

export const FRESH_FIX_MAX_AGE_MS = 10 * 60_000

type CurrentLocationState = {
  coordinate: Coordinate | null

  fixedAt: number | null

  granted: boolean | null

  canAsk: boolean
}

export const useCurrentLocation = create<CurrentLocationState>(() => ({
  coordinate: null,
  fixedAt: null,
  granted: null,
  canAsk: true,
}))

export const selectFreshCoordinate = (
  state: CurrentLocationState
): Coordinate | null =>
  state.coordinate &&
  state.fixedAt !== null &&
  Date.now() - state.fixedAt <= FRESH_FIX_MAX_AGE_MS
    ? state.coordinate
    : null

let inFlight: {
  id: number
  prompt: boolean
  promise: Promise<Coordinate | null>
} | null = null
let nextRunId = 0

function clearInFlight(runId: number) {
  if (inFlight?.id === runId) {
    inFlight = null
  }
}

export const refreshCurrentLocation = ({
  prompt = false,
}: { prompt?: boolean } = {}): Promise<Coordinate | null> => {
  if (inFlight && (!prompt || inFlight.prompt)) return inFlight.promise
  const runId = ++nextRunId
  inFlight = null
  let settled = false
  const promise = (async () => {
    try {
      const permission = prompt
        ? await Location.requestForegroundPermissionsAsync()
        : await Location.getForegroundPermissionsAsync()
      if (runId !== nextRunId) return null
      useCurrentLocation.setState({
        granted: permission.granted,
        canAsk: permission.canAskAgain,
      })
      if (!permission.granted) return null
      const lastKnown = await Location.getLastKnownPositionAsync({
        maxAge: LAST_KNOWN_MAX_AGE_MS,
        requiredAccuracy: LAST_KNOWN_MAX_ACCURACY_M,
      })
      if (runId !== nextRunId) return null
      const position =
        lastKnown ??
        (await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        }))
      if (runId !== nextRunId) return null
      const coordinate = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      }
      useCurrentLocation.setState({ coordinate, fixedAt: Date.now() })
      return coordinate
    } catch (error) {
      if (!isExpectedLocationError(error)) {
        errorTracking.captureException(error)
      }
      return null
    } finally {
      settled = true
      clearInFlight(runId)
    }
  })()
  if (!settled) {
    inFlight = { id: runId, prompt, promise }
  }
  return promise
}
