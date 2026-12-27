function attachResult<T>(
  promise: Promise<T>,
  setLast: (value: unknown) => void,
  preferCode: boolean,
  emptyValue: unknown = { done: true }
) {
  promise.then(
    (value) => {
      setLast(value ?? emptyValue)
    },
    (error: unknown) => {
      const code = preferCode
        ? (error as { code?: unknown } | null)?.code
        : undefined
      setLast({ error: typeof code === 'string' ? code : String(error) })
    }
  )
}

export function createTrackedRunner(emptyValue: unknown = { done: true }) {
  let last: unknown = null
  return {
    run: (work: () => Promise<unknown>): 'started' => {
      last = null
      attachResult(
        work(),
        (value) => {
          last = value
        },
        false,
        emptyValue
      )
      return 'started'
    },
    last: () => last,
  }
}

export function createTrackedPromise() {
  let last: unknown = null
  return {
    track: <T>(work: () => Promise<T>): Promise<T> => {
      last = { pending: true }
      const run = work()
      attachResult(
        run,
        (value) => {
          last = value
        },
        true
      )
      return run
    },
    last: () => last,
  }
}
