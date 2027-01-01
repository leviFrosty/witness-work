import { expect, it, vi } from 'vitest'
import { renderWidget } from './widget'
it('binds only the Android widget to the session challenge', async () => {
  const render = vi.fn(() => 'id')
  const load = async () => ({ render })
  const element = {} as HTMLElement
  const emit = vi.fn()
  await renderWidget({
    load,
    element,
    emit,
    params: { siteKey: 'key', challenge: 'session' },
  })
  expect(render).toHaveBeenCalledWith(
    element,
    expect.objectContaining({ action: 'android-session', cData: 'session' })
  )
  render.mockClear()
  await renderWidget({
    load,
    element,
    emit,
    params: { siteKey: 'key', action: 'web-signup' },
  })
  expect(render).toHaveBeenCalledWith(
    element,
    expect.not.objectContaining({ cData: expect.anything() })
  )
})
