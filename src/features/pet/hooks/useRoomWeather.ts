import { useEffect, useState } from 'react'
import {
  peekRegionalForecast,
  readRegionalForecast,
  type Forecast,
} from '@/features/pet/lib/regionalWeather'
import { usePreferences } from '@/stores/preferences'
import { useRegionalWeatherAvailable } from '@/stores/regionalWeather'

export function useWeatherOption() {
  const available = useRegionalWeatherAvailable()
  const protectedMode = usePreferences((state) => state.dataProtectionMode)
  return available && !protectedMode
}

export function useRoomWeather(enabled: boolean, mode: Forecast | 'off') {
  const allowed = useWeatherOption() && enabled && mode === 'auto'
  const [weather, setWeather] = useState<Forecast>(
    () => peekRegionalForecast() ?? 'auto'
  )
  useEffect(() => {
    if (!allowed) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const reading = await readRegionalForecast()
      if (stopped) return
      setWeather(reading.weather)
      timer = setTimeout(refresh, Math.max(1000, reading.expires - Date.now()))
    }
    void refresh()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [allowed])
  return allowed ? weather : mode
}
