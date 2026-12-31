export const ACTIVE_TAB_LOCK = 'witnesswork-active-tab'

const WRITER_TIMEOUT_MS = 5_000

type Options = {
  locks: LockManager | undefined
  name?: string

  takeOver?: boolean

  onWriterAcquired?: () => void
  onTakenOver: () => Promise<void> | void
  writerTimeoutMs?: number
}

const forever = () => new Promise<never>(() => {})

const isAbortError = (error: unknown) =>
  (error instanceof Error || error instanceof DOMException) &&
  error.name === 'AbortError'

export function claimTab({
  locks,
  name = ACTIVE_TAB_LOCK,
  takeOver = false,
  onTakenOver,
  onWriterAcquired,
  writerTimeoutMs = WRITER_TIMEOUT_MS,
}: Options): Promise<boolean> {
  if (!locks?.request) return Promise.resolve(true)
  const writer = `${name}:writer`
  let releaseWriter: (() => void) | undefined
  let cancelWriter: (() => void) | undefined
  let active = false
  let lost = false
  let forced = false

  const release = () => {
    releaseWriter?.()
    releaseWriter = undefined
  }

  const takeWriter = () =>
    new Promise<boolean>((done) => {
      if (lost) return done(false)
      const waiting = new AbortController()
      const timer = setTimeout(() => {
        forced = true
        waiting.abort()
        if (lost) return
        void locks.request(writer, { steal: true }, hold).catch(() => {})
      }, writerTimeoutMs)
      const hold = () => {
        clearTimeout(timer)
        cancelWriter = undefined
        if (lost) {
          done(false)
          return
        }
        return new Promise<void>((grantRelease) => {
          releaseWriter = grantRelease
          done(true)
        })
      }
      cancelWriter = () => {
        cancelWriter = undefined
        clearTimeout(timer)
        waiting.abort()
        done(false)
      }
      void locks
        .request(writer, { signal: waiting.signal }, hold)
        .catch(() => {})
    })

  return new Promise((resolve) => {
    locks
      .request(
        name,
        takeOver ? { steal: true } : { ifAvailable: true },
        async (lock) => {
          if (!lock || lost) return resolve(false)
          const acquired = await takeWriter()
          if (!acquired || lost) {
            release()
            resolve(false)
            return
          }
          active = true
          if (!forced) onWriterAcquired?.()
          resolve(true)

          return forever()
        }
      )
      .catch((error: unknown) => {
        if (isAbortError(error)) {
          lost = true
          cancelWriter?.()
          if (active) {
            const standDown = async () => {
              try {
                await onTakenOver()
              } finally {
                release()
              }
            }
            void standDown().catch(() => {})
          } else {
            release()
            resolve(false)
          }
        } else {
          resolve(true)
        }
      })
  })
}
