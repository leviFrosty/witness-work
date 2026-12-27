import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'

const css = readFileSync(path.join(import.meta.dirname, 'landing.css'), 'utf8')

describe('landing.css reveal blur variant', () => {
  test('does not reset transition-delay from .ww-reveal', () => {
    const match = css.match(
      /\[data-page='ww'\]\s*\.ww-reveal\[data-variant='blur'\]\s*\{([^}]+)\}/
    )
    expect(match).not.toBeNull()
    const body = match![1]!
    const hasShorthandWithoutDelay =
      /(?:^|;)\s*transition\s*:/.test(body) &&
      !/transition-delay\s*:/.test(body)
    expect(hasShorthandWithoutDelay).toBe(false)
    expect(body).toMatch(/transition-property\s*:[^;]*\bfilter\b/)
    expect(body).toMatch(/transition-duration\s*:/)
  })
})
