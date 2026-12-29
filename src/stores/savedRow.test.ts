import { afterEach, expect, it, vi } from 'vitest'
import { markSaved, takeSavedRow, useSavedRow } from '@/stores/savedRow'

afterEach(() => {
  vi.useRealTimers()
  useSavedRow.setState({ pending: null })
})
it('only confirms the latest save once, even if two screens show it', () => {
  markSaved('visit', 'v')
  const first = useSavedRow.getState().pending!
  markSaved('visit', 'v')
  const current = useSavedRow.getState().pending!
  expect(takeSavedRow(first)).toBe(false)
  expect(takeSavedRow(current)).toBe(true)
  expect(takeSavedRow(current)).toBe(false)
})
it('does not replay a confirmation on a later visit', () => {
  vi.useFakeTimers()
  markSaved('plan', 'p')
  vi.advanceTimersByTime(3000)
  expect(takeSavedRow(useSavedRow.getState().pending!)).toBe(false)
  expect(useSavedRow.getState().pending).toBeNull()
})
