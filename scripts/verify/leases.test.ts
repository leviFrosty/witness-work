import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawnSyncMock = vi.fn()

vi.mock('node:child_process', () => ({
  spawnSync: spawnSyncMock,
}))

describe('memoryLevel', () => {
  const originalFake = process.env.WW_VERIFY_MEMORY_LEVEL
  const originalPlatform = process.platform

  beforeEach(() => {
    delete process.env.WW_VERIFY_MEMORY_LEVEL
    spawnSyncMock.mockReset()
    Object.defineProperty(process, 'platform', {
      value: 'darwin',
      configurable: true,
    })
  })

  afterEach(() => {
    if (originalFake === undefined) {
      delete process.env.WW_VERIFY_MEMORY_LEVEL
    } else {
      process.env.WW_VERIFY_MEMORY_LEVEL = originalFake
    }
    Object.defineProperty(process, 'platform', {
      value: originalPlatform,
      configurable: true,
    })
  })

  it('returns null when sysctl fails to spawn and stdout is null', async () => {
    spawnSyncMock.mockReturnValue({ stdout: null, status: null })
    const { memoryLevel } = await import('./leases.mjs')

    expect(memoryLevel()).toBeNull()
  })

  it('returns null when sysctl outputs empty or non-numeric text', async () => {
    const { memoryLevel } = await import('./leases.mjs')

    spawnSyncMock.mockReturnValue({ stdout: '   \n', status: 0 })
    expect(memoryLevel()).toBeNull()

    spawnSyncMock.mockReturnValue({ stdout: 'invalid\n1\n', status: 0 })
    expect(memoryLevel()).toBeNull()
  })

  it('parses free percentage and pressure level from sysctl stdout', async () => {
    const { memoryLevel } = await import('./leases.mjs')

    spawnSyncMock.mockReturnValue({ stdout: '42\n2\n', status: 0 })
    expect(memoryLevel()).toEqual({ free: 42, pressure: 2 })

    spawnSyncMock.mockReturnValue({ stdout: '0\n', status: 0 })
    expect(memoryLevel()).toEqual({ free: 0, pressure: 1 })
  })

  it('parses WW_VERIFY_MEMORY_LEVEL overrides without spawning sysctl', async () => {
    const { memoryLevel } = await import('./leases.mjs')

    process.env.WW_VERIFY_MEMORY_LEVEL = '65,4'
    expect(memoryLevel()).toEqual({ free: 65, pressure: 4 })
    expect(spawnSyncMock).not.toHaveBeenCalled()

    process.env.WW_VERIFY_MEMORY_LEVEL = '0'
    expect(memoryLevel()).toEqual({ free: 0, pressure: 1 })
  })
})
