import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

function runFixture(tz: string) {
  const result = spawnSync('node', ['scripts/watch-fixture.mjs', 'pioneer'], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  })
  expect(result.status).toBe(0)
  return JSON.parse(result.stdout) as {
    snapshot: {
      upNext: Array<{
        id: string
        timed: boolean
        day: string | null
        start: number
      }>
    }
  }
}

describe('watch-fixture allDayPlan', () => {
  it.each(['Asia/Tokyo', 'Europe/Berlin', 'UTC', 'America/Los_Angeles'])(
    'formats all-day plan id with local date matching day in %s',
    (tz) => {
      const payload = runFixture(tz)
      const allDayPlan = payload.snapshot.upNext.find((item) => !item.timed)

      expect(allDayPlan).toBeDefined()
      expect(allDayPlan?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(allDayPlan?.id).toBe(`fixture-plan-2:${allDayPlan?.day}`)
    }
  )
})
