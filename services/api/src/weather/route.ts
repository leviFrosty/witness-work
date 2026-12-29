import type { AppContext, Environment } from '../types'
import type { Weather } from './forecast'

export const regionalWeatherEnabled = (env: Environment) =>
  env.REGIONAL_WEATHER_ENABLED === 'true' &&
  env.APP_ATTEST_ENVIRONMENT === 'production' &&
  env.REGIONAL_WEATHER != null

const wholeDegree = (value: unknown, bound: number) => {
  if (typeof value !== 'string' || !/^-?\d+(\.\d+)?$/.test(value)) return null
  const degrees = Number(value)
  return Math.abs(degrees) <= bound ? Math.round(degrees) : null
}

const localWeather = async (context: AppContext): Promise<Weather | null> => {
  if (!regionalWeatherEnabled(context.env) || context.req.method !== 'GET')
    return null
  const location = context.req.raw.cf
  const latitude = wholeDegree(location?.latitude, 90)
  const longitude = wholeDegree(location?.longitude, 180)
  if (
    latitude == null ||
    longitude == null ||
    location?.country === 'T1' ||
    location?.country === 'XX'
  )
    return null
  const forecasts = context.env.REGIONAL_WEATHER
  return forecasts
    .get(forecasts.idFromName('locationforecast'))
    .current(latitude, longitude)
}

export const handleWeatherRequest = async (context: AppContext) => {
  const weather = await localWeather(context).catch(() => null)
  return context.json({ weather }, 200, { 'Cache-Control': 'no-store' })
}
