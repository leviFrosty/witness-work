import { useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const fetchWebSignupConfig = vi.fn()

vi.mock('@/lib/appUpdate', () => ({
  fetchWebSignupConfig: () => fetchWebSignupConfig(),
}))

const { useWebSignupConfig } = await import(
  '@/app/web-sign-in/useWebSignupConfig'
)

let renderer: ReactTestRenderer | null = null
let latest: ReturnType<typeof useWebSignupConfig>

function Harness({
  onChange,
  ...props
}: Parameters<typeof useWebSignupConfig>[0] & {
  onChange: (value: ReturnType<typeof useWebSignupConfig>) => void
}) {
  const result = useWebSignupConfig(props)
  useEffect(() => {
    onChange(result)
  })
  return null
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
  })
}

describe('useWebSignupConfig', () => {
  afterEach(async () => {
    if (renderer) {
      await act(async () => {
        renderer?.unmount()
      })
      renderer = null
    }
    vi.clearAllMocks()
  })

  it('does not fetch while disabled', async () => {
    await act(async () => {
      renderer = create(
        <Harness
          enabled={false}
          onChange={(value) => {
            latest = value
          }}
        />
      )
    })
    expect(fetchWebSignupConfig).not.toHaveBeenCalled()
    expect(latest.config).toEqual({ status: 'loading' })
  })

  it('resolves siteKey and ignores enabled=false unless respectPaused is set', async () => {
    fetchWebSignupConfig.mockResolvedValue({
      enabled: false,
      turnstileSiteKey: 'site-123',
    })
    await act(async () => {
      renderer = create(
        <Harness
          enabled
          respectPaused={false}
          onChange={(value) => {
            latest = value
          }}
        />
      )
    })
    await flush()
    expect(latest.config).toEqual({ status: 'ready', siteKey: 'site-123' })

    await act(async () => {
      renderer?.update(
        <Harness
          enabled
          respectPaused
          onChange={(value) => {
            latest = value
          }}
        />
      )
    })
    await flush()
    expect(latest.config).toEqual({ status: 'paused' })
  })

  it('transitions from failed to ready on retry', async () => {
    fetchWebSignupConfig.mockRejectedValueOnce(new Error('offline'))
    fetchWebSignupConfig.mockResolvedValueOnce({
      enabled: true,
      turnstileSiteKey: 'site-456',
    })

    await act(async () => {
      renderer = create(
        <Harness
          enabled
          onChange={(value) => {
            latest = value
          }}
        />
      )
    })
    await flush()
    expect(latest.config).toEqual({ status: 'failed' })

    await act(async () => {
      latest.retry()
    })
    await flush()
    expect(latest.config).toEqual({ status: 'ready', siteKey: 'site-456' })
  })
})
