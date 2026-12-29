import { DurableObject } from 'cloudflare:workers'
import { sha256Hex } from '../crypto'
import type { Environment } from '../types'
import {
  HOUR,
  hourlyWeather,
  type HourlyWeather,
  type Weather,
} from './forecast'

const uninstrumentedFetch = globalThis.fetch.bind(globalThis)
const endpoint = 'https://api.met.no/weatherapi/locationforecast/2.0/compact'
const minimumInterval = 3 * HOUR
const requestsPerSecondPerEnvironment = 6

interface Forecast {
  refreshAfter: number
  hours: HourlyWeather
  modified?: string
}

const retryTime = (headers: Headers, now: number) => {
  const retry = headers.get('Retry-After') ?? ''
  const maxAge = headers.get('Cache-Control')?.match(/\bmax-age=(\d+)/i)?.[1]
  return Math.max(
    Date.parse(headers.get('Expires') ?? '') || 0,
    /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry) || 0,
    now + Number(maxAge ?? 0) * 1000
  )
}

export class RegionalWeather extends DurableObject<Environment> {
  async current(latitude: number, longitude: number): Promise<Weather | null> {
    if (
      !Number.isInteger(latitude) ||
      Math.abs(latitude) > 90 ||
      !Number.isInteger(longitude) ||
      Math.abs(longitude) > 180
    )
      return null
    const key = await sha256Hex(`${latitude},${longitude}`)
    const cache = this.ctx.storage.kv
    const previous = cache.get<Forecast>(key)
    const now = Date.now()
    if (previous && now < previous.refreshAfter)
      return previous.hours[Math.floor(now / HOUR) * HOUR] ?? null
    if (!this.#admit(now)) return null

    const forecast: Forecast = {
      refreshAfter: now + minimumInterval,
      hours: {},
    }
    cache.put(key, forecast)
    try {
      const url = new URL(endpoint)
      url.searchParams.set('lat', String(latitude))
      url.searchParams.set('lon', String(longitude))
      const response = await this.#request(url, previous?.modified)
      if (!response) return null
      const received = Date.now()
      const retry = retryTime(response.headers, received)
      forecast.refreshAfter = Math.max(received + minimumInterval, retry)
      if (
        response.status === 429 ||
        response.status === 403 ||
        response.status === 503
      )
        cache.put(
          'pausedUntil',
          Math.max(
            received + 60_000,
            retry,
            cache.get<number>('pausedUntil') ?? 0
          )
        )
      if (response.status === 304 && previous?.modified) {
        forecast.hours = previous.hours
        forecast.modified = previous.modified
      } else if (response.status === 200 || response.status === 203) {
        if (response.status === 203)
          console.warn('MET Locationforecast version deprecated')
        forecast.hours = hourlyWeather(await response.json())
        const modified = response.headers.get('Last-Modified')
        if (
          modified &&
          Date.parse(modified) <= received &&
          new Date(modified).toUTCString() === modified
        )
          forecast.modified = modified
      }
      return forecast.hours[Math.floor(Date.now() / HOUR) * HOUR] ?? null
    } catch {
      return null
    } finally {
      cache.put(key, forecast)
    }
  }

  #admit(now: number) {
    const cache = this.ctx.storage.kv
    if (now < (cache.get<number>('pausedUntil') ?? 0)) return false
    const recent = (cache.get<number[]>('requests') ?? []).filter(
      (time) => now - time < 1000
    )
    if (recent.length >= requestsPerSecondPerEnvironment) return false
    cache.put('requests', [...recent, now])
    return true
  }

  async #request(url: URL, modified?: string) {
    const options: RequestInit = {
      headers: {
        'User-Agent': 'WitnessWork/1.0 https://witnesswork.app',
        'Accept-Encoding': 'gzip',
        'CF-Connecting-IP': '0.0.0.0',
        ...(modified && { 'If-Modified-Since': modified }),
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    }
    const response = await uninstrumentedFetch(url, options)
    const location = response.headers.get('Location')
    if (![301, 302, 303, 307, 308].includes(response.status) || !location)
      return response
    const target = new URL(location, url)
    if (
      target.origin !== url.origin ||
      target.pathname === url.pathname ||
      target.username ||
      target.password ||
      !this.#admit(Date.now())
    )
      return null
    target.search = url.search
    return uninstrumentedFetch(target, options)
  }
}
