import { describe, expect, it, vi } from 'vitest'
import { resolveGraphics, useRoomGraphics } from './roomGraphics'

vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))

describe('pixel room graphics', () => {
  const initial = useRoomGraphics.getInitialState()
  const allEffects = 8191
  it('requests the native display rate and automatic seasonal weather by default', () => {
    expect(resolveGraphics(initial, false)).toEqual({
      profile: 'auto',
      limit: 0,
      effects: allEffects,
      tracing: true,
      weather: 'auto',
      debug: 0,
    })
  })

  it.each([
    ['direct', 7],
    ['density', 8],
    ['volumetric', 9],
    ['depth', 10],
    ['normals', 11],
    ['bloomPass', 12],
    ['windowLight', 13],
    ['lampLight', 14],
    ['bounce', 15],
  ] as const)('selects %s only in developer mode', (pass, debug) => {
    const configured = { ...initial, pass }
    expect(resolveGraphics(configured, true)).toMatchObject({
      debug,
      effects: allEffects,
    })
    expect(resolveGraphics(configured, false)).toEqual(
      resolveGraphics(initial, false)
    )
  })

  it('isolates ambient occlusion independently of shadows and indirect light', () => {
    const debug = {
      ...initial,
      pass: 'ao',
      shadows: false,
      bounce: false,
    } as const
    expect(resolveGraphics(debug, true)).toMatchObject({
      effects: allEffects & ~(1 | 4),
      debug: 3,
    })
    const disabled = { ...debug, occlusion: false }
    expect(resolveGraphics(disabled, true)).toMatchObject({
      effects: allEffects & ~(1 | 4 | 32),
      debug: 3,
    })
    expect(resolveGraphics(disabled, false)).toMatchObject({
      effects: allEffects,
      debug: 0,
    })
  })

  it.each([
    ['rim', 64, 'edges', 5],
    ['scattering', 128, 'sources', 4],
    ['emission', 256, 'radiance', 6],
    ['mist', 512, 'scene', 0],
    ['seasonal', 1024, 'scene', 0],
    ['reflections', 2048, 'scene', 0],
    ['flame', 4096, 'scene', 0],
  ] as const)(
    'isolates %s and gates its debug controls',
    (key, bit, pass, debug) => {
      const configured = { ...initial, [key]: false, pass }
      expect(resolveGraphics(configured, true)).toMatchObject({
        effects: allEffects & ~bit,
        debug,
      })
      expect(resolveGraphics(configured, false)).toMatchObject({
        effects: allEffects,
        debug: 0,
      })
    }
  )

  it.each(['clear', 'cloudy', 'fog'] as const)(
    'previews %s only when developer tools and weather are on',
    (forecast) => {
      const configured = { ...initial, forecast }
      expect(resolveGraphics(configured, true).weather).toBe(forecast)
      expect(resolveGraphics(configured, false).weather).toBe('auto')
      expect(
        resolveGraphics({ ...configured, weather: false }, true).weather
      ).toBe('off')
    }
  )

  it('disables developer overrides without losing the player’s choices', () => {
    const configured = {
      ...initial,
      profile: 'medium',
      limit: '60',
      forecast: 'blizzard',
      pass: 'lighting',
      shadows: false,
      dust: false,
      tracing: false,
      bloom: false,
    } as const
    expect(resolveGraphics(configured, true)).toEqual({
      profile: 'medium',
      limit: 60,
      effects: allEffects & ~(1 | 8 | 16),
      tracing: false,
      weather: 'blizzard',
      debug: 2,
    })
    expect(resolveGraphics(configured, false)).toEqual({
      profile: 'medium',
      limit: 60,
      effects: allEffects & ~16,
      tracing: true,
      weather: 'auto',
      debug: 0,
    })
    expect(
      resolveGraphics({ ...configured, weather: false }, true).weather
    ).toBe('off')
  })
})
