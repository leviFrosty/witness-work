import { describe, expect, it } from 'vitest'
import type { Props, RoomStats } from '../types'
import { Cadence } from './cadence'

function display(profile: string, limit: number, diagnostics = true) {
  const cadence = new Cadence(profile, limit)
  const reports: RoomStats[] = []
  const report: Props['onStats'] = ({ nativeEvent }) =>
    reports.push(nativeEvent)
  let now = 0
  function advance(refresh: number, seconds: number, gpu?: number) {
    const start = now
    for (let tick = 1; tick <= seconds * refresh; tick++) {
      now = start + (tick * 1000) / refresh
      if (cadence.due(now))
        cadence.record(now, gpu, diagnostics ? report : undefined)
    }
  }
  return { advance, reports, cadence }
}

describe('WebGL room cadence', () => {
  it.each([
    [120, 0, 120],
    [144, 60, 60],
    [75, 30, 30],
    [50, 60, 50],
  ])('measures %i Hz before applying a %i cap', (refresh, limit, target) => {
    const { advance, reports } = display('high', limit)
    advance(refresh, 3)
    const sample = reports[0]
    expect(sample.targetFps).toBe(target)
    expect(Math.abs(sample.fps - target)).toBeLessThan(1)
    expect(sample.history.length).toBeLessThanOrEqual(48)
    expect(sample).toMatchObject({ backend: 'webgl2', tier: 2, traced: false })
    expect(sample).not.toHaveProperty('gpu')
    expect(sample).not.toHaveProperty('thermal')
  })

  it('adapts on sustained dropped frames without requiring diagnostics', () => {
    const { advance, reports, cadence } = display('auto', 0, false)
    advance(60, 2)
    advance(30, 3)
    expect(cadence.tier).toBe(1)
    advance(60, 14)
    expect(cadence.tier).toBe(2)
    expect(reports).toHaveLength(0)
  })

  it('uses measured GPU pressure for auto only', () => {
    const automatic = display('auto', 0)
    const manual = display('medium', 0)
    for (const screen of [automatic, manual]) {
      screen.advance(60, 6, 15)
      expect(screen.reports[0].gpu).toBe(15)
    }
    expect(automatic.cadence.tier).toBe(0)
    expect(manual.cadence.tier).toBe(1)
  })

  it('starts from the shared auto tier and ignores drops during warmup', () => {
    const cadence = new Cadence('auto', 0, 1, 2500)
    expect(cadence.tier).toBe(1)
    let now = 0
    for (let tick = 1; tick <= 60; tick++) {
      now = tick * (1000 / 30)
      if (cadence.due(now)) cadence.record(now, 20)
    }
    expect(cadence.tier).toBe(1)
  })
})
