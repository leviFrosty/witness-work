import moment from 'moment'
import { HttpError } from '@/lib/http/request'

export function shortId(
  value: string | null | undefined,
  {
    head = 6,
    tail = 4,
    maxLength = 0,
  }: { head?: number; tail?: number; maxLength?: number } = {}
): string {
  if (!value) return '—'
  if (maxLength > 0 && value.length <= maxLength) return value
  return `${value.slice(0, head)}…${value.slice(-tail)}`
}

export const formatToolTimestamp = (
  at: number | null | undefined,
  format = 'YYYY-MM-DD HH:mm:ss'
): string => (at ? moment(at).format(format) : '—')

export const describeToolError = (error: unknown): string =>
  error instanceof HttpError
    ? `${error.serverCode ?? error.kind}${error.status ? ` (${error.status})` : ''}`
    : String(error)
