import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRegionalForecast } from './regionalWeather'

const request = vi.hoisted(() => vi.fn())
vi.mock('@/lib/serverAccount', () => ({ accountSessions: { request } }))
vi.mock('@/constants/apis', () => ({
  default: { regionalWeather: '/app/v1/weather' },
}))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))

afterEach(() => {
  request.mockReset()
  vi.useRealTimers()
})

describe('regional weather', () => {
  it('only requests on demand, shares the result, and refreshes after expiry', async () => {
    vi.useFakeTimers()
    const read = createRegionalForecast()
    expect(request).not.toHaveBeenCalled()
    request
      .mockResolvedValueOnce({ data: { weather: 'rain' } })
      .mockResolvedValueOnce({ data: { weather: 'fog' } })
    const [first, second] = await Promise.all([read(), read()])
    expect(first.weather).toBe('rain')
    expect(read.peek()).toBe('rain')
    expect(first).toBe(second)
    expect(request).toHaveBeenCalledWith({
      url: '/app/v1/weather',
      timeoutMs: 6000,
    })
    vi.advanceTimersByTime(29 * 60_000)
    expect(await read()).toBe(first)
    expect(request).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(6 * 60_000)
    expect(read.peek()).toBeUndefined()
    expect((await read()).weather).toBe('fog')
  })

  it.each([null, 'off', 'unknown', 1])(
    'uses the seasonal schedule for %s',
    async (weather) => {
      request.mockResolvedValue({ data: { weather } })
      expect((await createRegionalForecast()()).weather).toBe('auto')
    }
  )

  it('backs off offline instead of retrying on every mount', async () => {
    request.mockRejectedValue(new Error('offline'))
    const read = createRegionalForecast()
    expect((await read()).weather).toBe('auto')
    await read()
    expect(request).toHaveBeenCalledTimes(1)
  })
})
