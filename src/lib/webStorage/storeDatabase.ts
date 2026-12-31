import { transactionDone } from '@/lib/webStorage/idb'

export type StoredValue = string | number | boolean | ArrayBuffer

export type StoreMode =
  | 'idle'
  | 'hydrating'
  | 'ready'
  | 'memoryOnly'
  | 'stopped'

export type StoreProblem = 'unavailable' | 'quotaExceeded' | 'writeFailed'

export type DurableStoreErrorCode =
  | 'inactiveWriter'
  | 'storageNotReady'
  | 'storageUnavailable'
  | 'quotaExceeded'
  | 'writeFailed'
  | 'readFailed'
  | 'wrongType'
  | 'staleCache'
  | 'verificationFailed'
  | 'invalidArgument'

export class DurableStoreError extends Error {
  constructor(
    readonly code: DurableStoreErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options)
    this.name = 'DurableStoreError'
  }
}

export type DurableOperationOptions = {
  isActiveWriter?: () => boolean
  writerEpoch?: () => number
}

export const STORE_DATABASE_NAME = 'witnesswork-stores'
const VERSION = 1
const ENTRIES = 'entries'

const REMOVED = Symbol('removed')
type Pending = StoredValue | typeof REMOVED

type DurableMutation = { kind: 'put'; value: string } | { kind: 'delete' }

type Batch = {
  cleared: string[]
  rewrite: string[]
  entries: [id: string, key: string, value: Pending][]
}

type Options = {
  indexedDB: IDBFactory | undefined

  openTimeoutMs?: number

  retryMs?: number
}

const isQuotaError = (error: unknown) =>
  error instanceof Error || error instanceof DOMException
    ? error.name === 'QuotaExceededError' ||
      error.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    : false

const isInvalidStateError = (error: unknown) =>
  error instanceof Error || error instanceof DOMException
    ? error.name === 'InvalidStateError'
    : false

const copyValue = (value: StoredValue | ArrayBufferView): StoredValue => {
  if (value instanceof ArrayBuffer) return value.slice(0)
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength
    )
    return bytes.slice().buffer
  }
  return value
}

const settled = <T>(promise: Promise<T>) =>
  promise.then(
    () => undefined,
    () => undefined
  )

export function createStoreDatabase({
  indexedDB,
  openTimeoutMs = 10_000,
  retryMs = 15_000,
}: Options) {
  const memory = new Map<string, Map<string, StoredValue>>()
  let dirty = new Map<string, Map<string, Pending>>()
  let cleared = new Set<string>()
  let rewrite = new Set<string>()
  const inFlight = new Set<Promise<void>>()
  const asyncInFlightIds = new Map<string, number>()
  const durableIds = new Set<string>()
  const durableQueues = new Map<string, Promise<void>>()
  let mode: StoreMode = 'idle'
  let generation = 0
  let hydratedGeneration: number | undefined
  let db: IDBDatabase | undefined
  let reopening: Promise<void> | undefined
  let flushQueued = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const reported = new Set<StoreProblem>()
  const problemListeners = new Set<(problem: StoreProblem) => void>()
  const versionChangeListeners = new Set<() => void>()

  const report = (problem: StoreProblem) => {
    if (reported.has(problem)) return
    reported.add(problem)
    for (const listener of problemListeners) listener(problem)
  }

  const entriesOf = (id: string) => {
    let entries = memory.get(id)
    if (!entries) memory.set(id, (entries = new Map()))
    return entries
  }

  function openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (!indexedDB) return reject(new Error('IndexedDB is unavailable'))
      let done = false
      const timer = setTimeout(() => {
        done = true
        reject(new Error('Opening IndexedDB was blocked'))
      }, openTimeoutMs)
      const finish = (fn: () => void) => {
        clearTimeout(timer)
        if (done) return
        done = true
        fn()
      }
      let request: IDBOpenDBRequest
      try {
        request = indexedDB.open(STORE_DATABASE_NAME, VERSION)
      } catch (error) {
        return finish(() => reject(error))
      }
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(ENTRIES)) {
          request.result.createObjectStore(ENTRIES)
        }
      }
      request.onsuccess = () => {
        const connection = request.result

        if (done) return connection.close()
        finish(() => resolve(connection))
      }

      request.onblocked = () => {}
      request.onerror = () =>
        finish(() => reject(request.error ?? new Error('IndexedDB failed')))
    })
  }

  function adopt(connection: IDBDatabase) {
    db = connection
    connection.onversionchange = () => {
      sendPending()
      connection.close()
      if (db === connection) db = undefined
      mode = 'stopped'
      generation += 1
      for (const listener of versionChangeListeners) listener()
    }

    connection.onclose = () => {
      if (db === connection) reconnect()
    }
  }

  function reconnect() {
    db = undefined
    generation += 1
    if (mode !== 'ready' || reopening) return
    for (const id of memory.keys()) {
      if (!durableIds.has(id)) rewrite.add(id)
    }
    reopening = openDatabase().then(
      (next) => {
        reopening = undefined
        if (mode !== 'ready') return next.close()
        adopt(next)
        sendPending()
      },
      () => {
        reopening = undefined
        report('writeFailed')
        scheduleRetry()
      }
    )
  }

  function scheduleRetry() {
    if (retryTimer !== undefined) return
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      sendPending()
    }, retryMs)
  }

  async function readAll(connection: IDBDatabase) {
    const tx = connection.transaction(ENTRIES, 'readonly')
    const store = tx.objectStore(ENTRIES)
    const keys = store.getAllKeys()
    const values = store.getAll()
    await transactionDone(tx)
    const all = values.result as StoredValue[]
    ;(keys.result as [string, string][]).forEach(([id, key], index) => {
      if (cleared.has(id)) return
      const entries = entriesOf(id)

      if (!entries.has(key) && !dirty.get(id)?.has(key)) {
        entries.set(key, all[index])
      }
    })
  }

  async function hydrate() {
    if (mode !== 'idle') return
    mode = 'hydrating'
    let connection: IDBDatabase | undefined
    try {
      connection = await openDatabase()
      if (mode !== 'hydrating') {
        connection.close()
        return
      }
      await readAll(connection)
      if (mode !== 'hydrating') {
        connection.close()
        return
      }
      adopt(connection)
      hydratedGeneration = generation
      mode = 'ready'
      sendPending()
    } catch {
      connection?.close()
      db = undefined
      if (mode === 'hydrating') {
        mode = 'memoryOnly'
        dirty = new Map()
        cleared = new Set()
        report('unavailable')
      }
    }
  }

  function scheduleFlush() {
    if (flushQueued) return
    flushQueued = true

    queueMicrotask(() => {
      flushQueued = false
      sendPending()
    })
  }

  function takeBatch(): Batch | null {
    if (!dirty.size && !cleared.size && !rewrite.size) return null
    const batch: Batch = {
      cleared: [...cleared],
      rewrite: [...rewrite],
      entries: [],
    }
    for (const [id, keys] of dirty) {
      if (rewrite.has(id)) continue
      for (const [key, value] of keys) batch.entries.push([id, key, value])
    }
    dirty = new Map()
    cleared = new Set()
    rewrite = new Set()
    return batch
  }

  function retryLater(batch: Batch, error: unknown) {
    for (const id of batch.cleared) rewrite.add(id)
    for (const id of batch.rewrite) rewrite.add(id)
    for (const [id] of batch.entries) rewrite.add(id)
    report(isQuotaError(error) ? 'quotaExceeded' : 'writeFailed')
    scheduleRetry()
  }

  function write(connection: IDBDatabase, batch: Batch) {
    return new Promise<void>((resolve) => {
      let tx: IDBTransaction
      try {
        tx = connection.transaction(ENTRIES, 'readwrite')
      } catch (error) {
        retryLater(batch, error)

        if (
          error instanceof DOMException &&
          error.name === 'InvalidStateError'
        ) {
          if (db === connection) reconnect()
        }
        return resolve()
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => {
        retryLater(batch, tx.error)
        resolve()
      }
      try {
        const store = tx.objectStore(ENTRIES)
        for (const id of [...batch.cleared, ...batch.rewrite]) {
          store.delete(IDBKeyRange.bound([id], [id, []]))
        }
        for (const id of batch.rewrite) {
          for (const [key, value] of memory.get(id) ?? []) {
            store.put(value, [id, key])
          }
        }
        for (const [id, key, value] of batch.entries) {
          if (value === REMOVED) store.delete([id, key])
          else store.put(value, [id, key])
        }

        tx.commit?.()
      } catch (error) {
        tx.onabort = null
        try {
          tx.abort()
        } catch {}
        retryLater(batch, error)
        resolve()
      }
    })
  }

  function sendPending() {
    if (mode !== 'ready') return
    if (!db) return reconnect()
    const batch = takeBatch()
    if (!batch) return
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
    const touchedIds = new Set<string>([
      ...batch.cleared,
      ...batch.rewrite,
      ...batch.entries.map(([id]) => id),
    ])
    for (const id of touchedIds) {
      asyncInFlightIds.set(id, (asyncInFlightIds.get(id) ?? 0) + 1)
    }
    const pending = write(db, batch)
    inFlight.add(pending)
    void pending.finally(() => {
      inFlight.delete(pending)
      for (const id of touchedIds) {
        const next = (asyncInFlightIds.get(id) ?? 1) - 1
        if (next <= 0) asyncInFlightIds.delete(id)
        else asyncInFlightIds.set(id, next)
      }
    })
  }

  function hasPendingAsyncForId(id: string) {
    return (
      dirty.has(id) ||
      cleared.has(id) ||
      rewrite.has(id) ||
      (asyncInFlightIds.get(id) ?? 0) > 0
    )
  }

  function classifyIdbError(
    connection: IDBDatabase,
    error: unknown,
    fallbackCode: 'readFailed' | 'writeFailed' | 'verificationFailed'
  ): DurableStoreError {
    if (error instanceof DurableStoreError) return error
    if (isQuotaError(error)) {
      return new DurableStoreError(
        'quotaExceeded',
        'IndexedDB storage quota exceeded',
        { cause: error }
      )
    }
    if (isInvalidStateError(error)) {
      if (db === connection) reconnect()
      return new DurableStoreError(
        'storageUnavailable',
        'IndexedDB connection is closed or invalid',
        { cause: error }
      )
    }
    return new DurableStoreError(
      fallbackCode,
      'IndexedDB durable operation failed',
      { cause: error }
    )
  }

  function checkDurableReady(
    id: string,
    options: DurableOperationOptions | undefined,
    startWriterEpoch: number | undefined,
    expectedConnection?: IDBDatabase,
    expectedGeneration?: number
  ): DurableStoreError | null {
    if (mode === 'memoryOnly') {
      return new DurableStoreError(
        'storageUnavailable',
        'Web storage is running in memory-only mode'
      )
    }
    if (mode === 'idle' || mode === 'hydrating') {
      return new DurableStoreError(
        'storageNotReady',
        `Web storage is not ready (${mode})`
      )
    }
    if (options?.isActiveWriter && !options.isActiveWriter()) {
      return new DurableStoreError(
        'inactiveWriter',
        'Web storage does not hold active writer ownership'
      )
    }
    if (
      startWriterEpoch !== undefined &&
      options?.writerEpoch &&
      options.writerEpoch() !== startWriterEpoch
    ) {
      return new DurableStoreError(
        'inactiveWriter',
        'Web storage active writer epoch changed during operation'
      )
    }
    if (mode !== 'ready') {
      return new DurableStoreError(
        'storageNotReady',
        `Web storage is not ready (${mode})`
      )
    }
    if (expectedGeneration !== undefined && generation !== expectedGeneration) {
      return new DurableStoreError(
        'storageNotReady',
        'Web storage lifecycle state changed during operation'
      )
    }
    if (!db || reopening) {
      return new DurableStoreError(
        'storageUnavailable',
        'IndexedDB connection is unavailable'
      )
    }
    if (expectedConnection !== undefined && db !== expectedConnection) {
      return new DurableStoreError(
        'storageUnavailable',
        'IndexedDB connection changed during operation'
      )
    }
    if (generation !== hydratedGeneration) {
      return new DurableStoreError(
        'staleCache',
        'Reload storage after an unexpected IndexedDB disconnect'
      )
    }
    if (hasPendingAsyncForId(id)) {
      return new DurableStoreError(
        'staleCache',
        `Uncommitted async cache writes pending for store "${id}"`
      )
    }
    return null
  }

  function readCachedString(
    id: string,
    key: string
  ): { exists: boolean; value: string | undefined } {
    const entries = memory.get(id)
    if (!entries || !entries.has(key)) {
      return { exists: false, value: undefined }
    }
    const value = entries.get(key)
    if (typeof value !== 'string') {
      throw new DurableStoreError('wrongType', 'Cached entry is not a string')
    }
    return { exists: true, value }
  }

  function readEntryFromIdb(
    connection: IDBDatabase,
    compoundKey: [string, string],
    errorCode: 'readFailed' | 'verificationFailed'
  ): Promise<{ exists: boolean; value: unknown }> {
    return new Promise((resolve, reject) => {
      let settledOnce = false
      const finishResolve = (result: { exists: boolean; value: unknown }) => {
        if (settledOnce) return
        settledOnce = true
        resolve(result)
      }
      const finishReject = (error: DurableStoreError) => {
        if (settledOnce) return
        settledOnce = true
        reject(error)
      }

      let tx: IDBTransaction
      try {
        tx = connection.transaction(ENTRIES, 'readonly')
      } catch (error) {
        return finishReject(classifyIdbError(connection, error, errorCode))
      }

      let requestError: unknown
      let exists = false
      let value: unknown
      let keyReadDone = false
      let valueReadDone = false

      tx.oncomplete = () => {
        if (!keyReadDone || !valueReadDone) {
          return finishReject(
            new DurableStoreError(
              errorCode,
              'IndexedDB read completed before requests resolved'
            )
          )
        }
        finishResolve({ exists, value })
      }
      tx.onabort = tx.onerror = () => {
        finishReject(
          classifyIdbError(
            connection,
            tx.error ?? requestError ?? new Error('IndexedDB read failed'),
            errorCode
          )
        )
      }

      try {
        const store = tx.objectStore(ENTRIES)
        const keyReq = store.getKey(compoundKey)
        keyReq.onerror = () => {
          requestError ??= keyReq.error
        }
        keyReq.onsuccess = () => {
          keyReadDone = true
          exists = keyReq.result !== undefined
          try {
            const valReq = store.get(compoundKey)
            valReq.onerror = () => {
              requestError ??= valReq.error
            }
            valReq.onsuccess = () => {
              valueReadDone = true
              value = valReq.result
            }
          } catch (error) {
            requestError ??= error
            try {
              tx.abort()
            } catch {}
            finishReject(classifyIdbError(connection, error, errorCode))
          }
        }
      } catch (error) {
        requestError ??= error
        try {
          tx.abort()
        } catch {}
        finishReject(classifyIdbError(connection, error, errorCode))
      }
    })
  }

  function mutateEntryInIdb(
    connection: IDBDatabase,
    compoundKey: [string, string],
    expectedCache: { exists: boolean; value: string | undefined },
    mutation: DurableMutation,
    assertStillValid: () => DurableStoreError | null
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let settledOnce = false
      const finishResolve = () => {
        if (settledOnce) return
        settledOnce = true
        resolve()
      }
      const finishReject = (error: DurableStoreError) => {
        if (settledOnce) return
        settledOnce = true
        reject(error)
      }

      let tx: IDBTransaction
      try {
        tx = connection.transaction(ENTRIES, 'readwrite')
      } catch (error) {
        return finishReject(classifyIdbError(connection, error, 'writeFailed'))
      }

      let abortError: DurableStoreError | undefined
      let requestError: unknown
      let mutationIssued = false

      const abortWith = (error: DurableStoreError) => {
        abortError ??= error
        try {
          tx.abort()
        } catch {
          finishReject(abortError)
        }
      }

      tx.oncomplete = () => {
        if (abortError) return finishReject(abortError)
        if (!mutationIssued) {
          return finishReject(
            new DurableStoreError(
              'writeFailed',
              'IndexedDB write completed without executing mutation'
            )
          )
        }
        finishResolve()
      }
      tx.onabort = tx.onerror = () => {
        if (abortError) return finishReject(abortError)
        finishReject(
          classifyIdbError(
            connection,
            tx.error ?? requestError ?? new Error('IndexedDB write failed'),
            'writeFailed'
          )
        )
      }

      try {
        const store = tx.objectStore(ENTRIES)
        const keyReq = store.getKey(compoundKey)
        keyReq.onerror = () => {
          requestError ??= keyReq.error
        }
        keyReq.onsuccess = () => {
          try {
            const existingExists = keyReq.result !== undefined
            const valReq = store.get(compoundKey)
            valReq.onerror = () => {
              requestError ??= valReq.error
            }
            valReq.onsuccess = () => {
              try {
                const existingValue = valReq.result
                if (existingExists && typeof existingValue !== 'string') {
                  return abortWith(
                    new DurableStoreError(
                      'wrongType',
                      'Persisted entry is not a string'
                    )
                  )
                }
                if (
                  existingExists !== expectedCache.exists ||
                  existingValue !== expectedCache.value
                ) {
                  return abortWith(
                    new DurableStoreError(
                      'staleCache',
                      'IndexedDB entry disagrees with in-memory cache'
                    )
                  )
                }
                const invalid = assertStillValid()
                if (invalid) return abortWith(invalid)

                const writeReq =
                  mutation.kind === 'put'
                    ? store.put(mutation.value, compoundKey)
                    : store.delete(compoundKey)
                writeReq.onerror = () => {
                  requestError ??= writeReq.error
                }
                mutationIssued = true
                tx.commit?.()
              } catch (error) {
                requestError ??= error
                abortWith(classifyIdbError(connection, error, 'writeFailed'))
              }
            }
          } catch (error) {
            requestError ??= error
            abortWith(classifyIdbError(connection, error, 'writeFailed'))
          }
        }
      } catch (error) {
        requestError ??= error
        abortWith(classifyIdbError(connection, error, 'writeFailed'))
      }
    })
  }

  function runDurableQueued<T>(
    id: string,
    operation: () => Promise<T>
  ): Promise<T> {
    durableIds.add(id)
    const previous = durableQueues.get(id) ?? Promise.resolve()
    const result = previous.then(operation, operation)
    const tracker = settled(result)
    durableQueues.set(id, tracker)
    inFlight.add(tracker)
    void tracker.finally(() => {
      inFlight.delete(tracker)
      if (durableQueues.get(id) === tracker) {
        durableQueues.delete(id)
      }
    })
    return result
  }

  async function durableReadString(
    id: string,
    key: string,
    options?: DurableOperationOptions
  ): Promise<string | null> {
    if (typeof id !== 'string' || id.length === 0) {
      throw new DurableStoreError(
        'invalidArgument',
        'Store id must be a non-empty string'
      )
    }
    if (typeof key !== 'string' || key.length === 0) {
      throw new DurableStoreError(
        'invalidArgument',
        'Key must be a non-empty string'
      )
    }
    const startWriterEpoch = options?.writerEpoch?.()
    return runDurableQueued(id, async () => {
      const initialError = checkDurableReady(id, options, startWriterEpoch)
      if (initialError) throw initialError
      const connection = db!
      const startGeneration = generation
      const cached = readCachedString(id, key)
      const assertStillValid = () =>
        checkDurableReady(
          id,
          options,
          startWriterEpoch,
          connection,
          startGeneration
        )

      const persisted = await readEntryFromIdb(
        connection,
        [id, key],
        'readFailed'
      )

      const afterReadError = assertStillValid()
      if (afterReadError) throw afterReadError

      if (persisted.exists && typeof persisted.value !== 'string') {
        throw new DurableStoreError(
          'wrongType',
          'Persisted entry in IndexedDB is not a string'
        )
      }
      if (
        persisted.exists !== cached.exists ||
        persisted.value !== cached.value
      ) {
        throw new DurableStoreError(
          'staleCache',
          'IndexedDB entry disagrees with in-memory cache'
        )
      }
      return persisted.exists ? (persisted.value as string) : null
    })
  }

  async function durableMutateString(
    id: string,
    key: string,
    mutation: DurableMutation,
    options?: DurableOperationOptions
  ): Promise<void> {
    if (typeof id !== 'string' || id.length === 0) {
      throw new DurableStoreError(
        'invalidArgument',
        'Store id must be a non-empty string'
      )
    }
    if (typeof key !== 'string' || key.length === 0) {
      throw new DurableStoreError(
        'invalidArgument',
        'Key must be a non-empty string'
      )
    }
    if (mutation.kind === 'put' && typeof mutation.value !== 'string') {
      throw new DurableStoreError('wrongType', 'Value must be a string')
    }
    const startWriterEpoch = options?.writerEpoch?.()
    return runDurableQueued(id, async () => {
      const initialError = checkDurableReady(id, options, startWriterEpoch)
      if (initialError) throw initialError
      const connection = db!
      const startGeneration = generation
      const cached = readCachedString(id, key)
      const assertStillValid = () =>
        checkDurableReady(
          id,
          options,
          startWriterEpoch,
          connection,
          startGeneration
        )

      await mutateEntryInIdb(
        connection,
        [id, key],
        cached,
        mutation,
        assertStillValid
      )

      const afterWriteError = assertStillValid()
      if (afterWriteError) throw afterWriteError

      const verified = await readEntryFromIdb(
        connection,
        [id, key],
        'verificationFailed'
      )

      const afterVerifyError = assertStillValid()
      if (afterVerifyError) throw afterVerifyError

      if (mutation.kind === 'delete') {
        if (verified.exists || verified.value !== undefined) {
          throw new DurableStoreError(
            'verificationFailed',
            'IndexedDB entry was still present after removal'
          )
        }
        memory.get(id)?.delete(key)
        return
      }

      const { value } = mutation
      if (verified.exists && typeof verified.value !== 'string') {
        throw new DurableStoreError(
          'wrongType',
          'Verified entry in IndexedDB is not a string'
        )
      }
      if (!verified.exists || verified.value !== value) {
        throw new DurableStoreError(
          'verificationFailed',
          'IndexedDB persisted value did not match written value'
        )
      }

      entriesOf(id).set(key, value)
    })
  }

  async function durableWriteString(
    id: string,
    key: string,
    value: string,
    options?: DurableOperationOptions
  ): Promise<void> {
    return durableMutateString(id, key, { kind: 'put', value }, options)
  }

  async function durableRemoveString(
    id: string,
    key: string,
    options?: DurableOperationOptions
  ): Promise<void> {
    return durableMutateString(id, key, { kind: 'delete' }, options)
  }

  function markDirty(id: string, key: string, value: Pending) {
    if (mode === 'stopped' || mode === 'memoryOnly') return
    let keys = dirty.get(id)
    if (!keys) dirty.set(id, (keys = new Map()))
    keys.set(key, value)
    scheduleFlush()
  }

  async function settle() {
    while (inFlight.size || reopening) {
      await Promise.all([...inFlight, reopening].map((p) => p && settled(p)))
    }
  }

  return {
    hydrate,
    mode: () => mode,

    get(id: string, key: string): StoredValue | undefined {
      return memory.get(id)?.get(key)
    },
    set(id: string, key: string, value: StoredValue | ArrayBufferView) {
      const copy = copyValue(value)
      entriesOf(id).set(key, copy)
      markDirty(id, key, copy)
    },
    delete(id: string, key: string) {
      memory.get(id)?.delete(key)
      markDirty(id, key, REMOVED)
    },
    keys(id: string): string[] {
      return [...(memory.get(id)?.keys() ?? [])]
    },

    hasEntries(): boolean {
      for (const entries of memory.values()) if (entries.size) return true
      return false
    },
    clear(id: string) {
      memory.get(id)?.clear()
      if (mode === 'stopped' || mode === 'memoryOnly') return
      dirty.delete(id)
      cleared.add(id)
      scheduleFlush()
    },

    async flush() {
      sendPending()
      await settle()
    },

    pendingWrites() {
      return Boolean(
        dirty.size || cleared.size || rewrite.size || inFlight.size
      )
    },

    async stopWriting() {
      if (mode === 'ready') sendPending()
      mode = 'stopped'
      generation += 1
      dirty = new Map()
      cleared = new Set()
      await settle()
    },

    async wipe() {
      if (mode === 'ready') mode = 'stopped'
      generation += 1
      await settle()
      for (const entries of memory.values()) entries.clear()
      dirty = new Map()
      cleared = new Set()
      rewrite = new Set()
      if (mode === 'memoryOnly' || mode === 'idle') return
      mode = 'stopped'
      let opened: IDBDatabase | undefined
      const connection = db ?? (opened = await openDatabase())
      try {
        const tx = connection.transaction(ENTRIES, 'readwrite')
        tx.objectStore(ENTRIES).clear()
        await transactionDone(tx)
      } finally {
        opened?.close()
      }
    },

    markDurableNamespace(id: string) {
      if (typeof id === 'string' && id.length > 0) durableIds.add(id)
    },
    durableReadString,
    durableWriteString,
    durableRemoveString,

    problems: (): StoreProblem[] => [...reported],
    onProblem(listener: (problem: StoreProblem) => void) {
      problemListeners.add(listener)
      return () => void problemListeners.delete(listener)
    },
    onVersionChange(listener: () => void) {
      versionChangeListeners.add(listener)
      return () => void versionChangeListeners.delete(listener)
    },
    close() {
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      retryTimer = undefined
      generation += 1
      const connection = db
      db = undefined
      connection?.close()
    },
  }
}

export type StoreDatabase = ReturnType<typeof createStoreDatabase>
