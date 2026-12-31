import { concatBytes, utf8 } from '@/lib/bytes'
import {
  awaitWithAbortSignal,
  createAbortError,
} from '@/lib/serverAccount/continuity/probeAbort'

const CONTENT_LENGTH_PATTERN = /^\d{1,12}$/

function cancel(stream: { cancel: () => Promise<void> } | null) {
  try {
    void stream?.cancel().catch(() => undefined)
  } catch {}
}

export function cancelProbeBody(response: Response) {
  cancel(response.body)
}

export async function awaitProbeResponse(
  pending: Promise<Response>,
  signal?: AbortSignal
): Promise<Response> {
  try {
    const response = await awaitWithAbortSignal(pending, signal)
    if (signal?.aborted) throw createAbortError()
    return response
  } catch (error) {
    if (!signal?.aborted) throw error
    void pending.then(cancelProbeBody, () => undefined)
    throw createAbortError()
  }
}

export async function readProbeResponseBytes(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
  isDisposed?: () => boolean
): Promise<Uint8Array | null> {
  if (signal?.aborted || isDisposed?.()) {
    cancelProbeBody(response)
    throw createAbortError()
  }
  const length = response.headers.get('content-length')?.trim()
  if (
    length !== undefined &&
    (!CONTENT_LENGTH_PATTERN.test(length) || Number(length) > maxBytes)
  ) {
    cancelProbeBody(response)
    return null
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const bytes =
      typeof response.arrayBuffer === 'function'
        ? new Uint8Array(
            await awaitWithAbortSignal(response.arrayBuffer(), signal)
          )
        : utf8(await awaitWithAbortSignal(response.text(), signal))
    return bytes.byteLength > maxBytes ? null : bytes
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let complete = false
  try {
    while (true) {
      const next = await awaitWithAbortSignal(reader.read(), signal)
      if (signal?.aborted || isDisposed?.()) throw createAbortError()
      if (next.done) {
        complete = true
        return chunks.length === 1 ? chunks[0] : concatBytes(...chunks)
      }
      const chunk =
        next.value instanceof Uint8Array
          ? next.value
          : new Uint8Array(next.value)
      total += chunk.byteLength
      if (total > maxBytes) return null
      if (chunk.byteLength) chunks.push(chunk)
    }
  } finally {
    if (!complete) cancel(reader)
    reader.releaseLock()
  }
}
