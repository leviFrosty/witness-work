import { describe, expect, it } from 'vitest'
import { HttpError } from '@/lib/http/request'
import {
  describeToolError,
  formatToolTimestamp,
  shortId,
} from '@/app/navigation/tools/toolsFormat'

describe('toolsFormat', () => {
  it('truncates ids with default or custom lengths', () => {
    expect(shortId(null)).toBe('—')
    expect(shortId(undefined)).toBe('—')
    expect(shortId('')).toBe('—')
    expect(shortId('abcdefghijklmnop')).toBe('abcdef…mnop')
    expect(shortId('short-id-1234', { head: 8, tail: 6, maxLength: 20 })).toBe(
      'short-id-1234'
    )
    expect(
      shortId('123456789012345678901', { head: 8, tail: 6, maxLength: 20 })
    ).toBe('12345678…678901')
  })

  it('formats timestamps or returns an em dash', () => {
    expect(formatToolTimestamp(null)).toBe('—')
    expect(formatToolTimestamp(undefined)).toBe('—')
    expect(formatToolTimestamp(0)).toBe('—')
    expect(formatToolTimestamp(Date.UTC(2025, 0, 2, 3, 4, 5))).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
    )
  })

  it('describes HttpError and generic errors', () => {
    expect(describeToolError(new HttpError('server', 503, 'disabled'))).toBe(
      'disabled (503)'
    )
    expect(describeToolError(new HttpError('offline'))).toBe('offline')
    expect(describeToolError(new Error('boom'))).toBe('Error: boom')
  })
})
