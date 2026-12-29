import apis from '@/constants/apis'
import { forecasts } from '@/features/pet/stores/roomGraphics'
import { accountSessions } from '@/lib/serverAccount'

export type Forecast = (typeof forecasts)[number]
type Reading = { weather: Forecast; expires: number }

export function createRegionalForecast() {
  let cached: Reading | undefined
  let pending: Promise<Reading> | undefined

  async function fetchReading(): Promise<Reading> {
    let weather: Forecast = 'auto'
    try {
      const { data } = await accountSessions.request<{ weather?: unknown }>({
        url: apis.regionalWeather,
        timeoutMs: 6000,
      })
      weather = forecasts.find((mode) => mode === data?.weather) ?? 'auto'
    } catch {
      weather = 'auto'
    }
    const minutes = (weather === 'auto' ? 10 : 30) + Math.random() * 5
    return { weather, expires: Date.now() + minutes * 60_000 }
  }

  return () => {
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached)
    pending ??= fetchReading().then((reading) => {
      pending = undefined
      cached = reading
      return reading
    })
    return pending
  }
}

export const readRegionalForecast = createRegionalForecast()
