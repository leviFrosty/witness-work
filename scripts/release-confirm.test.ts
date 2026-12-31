import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { isConfirmed, releaseKeyword } from './release-confirm.mjs'

const run = (args: string[], env: Record<string, string>) =>
  spawnSync('node', ['scripts/release-confirm.mjs', ...args], {
    env: { ...process.env, WW_RELEASE_CONFIRM: '', ...env },
    encoding: 'utf8',
  })

describe('isConfirmed', () => {
  it('accepts only the keyword for that exact version', () => {
    expect(releaseKeyword('1.45.0')).toBe('SHIP-PROD-1.45.0')
    expect(isConfirmed('1.45.0', 'SHIP-PROD-1.45.0')).toBe(true)
    expect(isConfirmed('1.45.0', ' SHIP-PROD-1.45.0\n')).toBe(true)
    expect(isConfirmed('1.45.0', 'SHIP-PROD-1.44.0')).toBe(false)
    expect(isConfirmed('1.45.0', 'ship-prod-1.45.0')).toBe(false)
    expect(isConfirmed('1.45.0', 'yes')).toBe(false)
    expect(isConfirmed('1.45.0', undefined)).toBe(false)
  })
})

describe('release-confirm.mjs', () => {
  it('checks a version argument', () => {
    const refused = run(['1.45.0'], {})
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('type SHIP-PROD-1.45.0 themselves')
    expect(
      run(['1.45.0'], { WW_RELEASE_CONFIRM: 'SHIP-PROD-1.45.0' }).status
    ).toBe(0)
  })
})
