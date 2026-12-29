import { z } from 'zod'

export const weatherKinds = [
  'clear',
  'cloudy',
  'fog',
  'rain',
  'thunder',
  'snow',
  'blizzard',
] as const
export type Weather = (typeof weatherKinds)[number]
export type HourlyWeather = Record<number, Weather>
export const HOUR = 3_600_000

const compact = z.object({
  properties: z.object({
    timeseries: z.array(
      z.object({
        time: z.string(),
        data: z.object({
          instant: z.object({
            details: z.object({ wind_speed: z.number().optional() }),
          }),
          next_1_hours: z
            .object({ summary: z.object({ symbol_code: z.string() }) })
            .optional(),
        }),
      })
    ),
  }),
})

const effect = (code: string, wind = 0): Weather | null => {
  const symbol = code.replace(/_(day|night|polartwilight)$/, '')
  if (symbol === 'clearsky' || symbol === 'fair') return 'clear'
  if (symbol === 'partlycloudy' || symbol === 'cloudy') return 'cloudy'
  if (symbol === 'fog') return 'fog'
  if (
    !/^(lights?|heavy)?(rain|sleet|snow)(showers)?(andthunder)?$/.test(symbol)
  )
    return null
  if (symbol.endsWith('andthunder')) return 'thunder'
  if (symbol.includes('snow')) return wind >= 16 ? 'blizzard' : 'snow'
  return 'rain'
}

export const hourlyWeather = (body: unknown): HourlyWeather => {
  const hours: HourlyWeather = {}
  for (const { time, data } of compact.parse(body).properties.timeseries) {
    const start = Date.parse(time)
    const code = data.next_1_hours?.summary.symbol_code
    if (!code || start % HOUR !== 0) continue
    const weather = effect(code, data.instant.details.wind_speed)
    if (weather) hours[start] = weather
  }
  return hours
}
