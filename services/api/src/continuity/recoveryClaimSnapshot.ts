import { and, Column, eq, is, SQL, sql } from 'drizzle-orm'
import { SQLiteSelectQueryBuilderBase } from 'drizzle-orm/sqlite-core'
import { isAttemptId } from './contracts'
import type { ContinuityDb } from './guard'
import { continuityRecoveryEvidence } from './schema'

/**
 * Dormant, compact internal SQLite/Drizzle helper that guards a future D1
 * verification claim against drift of the EXACT authority/gap read projections
 * between a Phase 1 read-only `db.batch([...])` and a Phase 2 write
 * `db.batch([...])` — without duplicating authorization SQL.
 *
 * How it works:
 * 1. Phase 1 (`createRecoveryClaimSnapshotGuard`): takes a trusted flat
 *    Drizzle `SELECT` query (via `getSQL()` + `getSelectedFields()`), wraps it
 *    in a SQLite materialized CTE with generated ordinal column aliases
 *    (`"_c0"`, `"_c1"`, ...), and produces ONE prepared Drizzle `SELECT` batch
 *    item (`snapshotStatement`) to append to the SAME Phase 1 `db.batch([...])`
 *    as the underlying authority/gap reads.
 * 2. Snapshot encoding: serializes all projected rows, exact cardinality,
 *    column count, and exact SQLite storage classes (`null`, `integer`, `text`,
 *    with `text` encoded via `hex(CAST(col AS BLOB))` so embedded NUL bytes,
 *    UTF-8, quotes, empty strings, and `NULL` vs missing rows never collide).
 *    Rejects unsupported SQLite storage classes (`real`, `blob`, avoiding float
 *    precision collisions), row counts above `maxRows`, and serialized outputs
 *    above `maxSnapshotBytes` fail-closed (SQL evaluates to `NULL`).
 * 3. Private request-local handle (`readSnapshot`): validates the Phase 1
 *    snapshot row and seals the raw snapshot string inside a module-private
 *    `WeakMap` keyed by an opaque frozen handle bound to THIS guard instance.
 *    Snapshot values are private, request-local, bounded, always bound as
 *    SQLite parameters, never interpolated, never logged, never persisted, and
 *    never returned to the app.
 * 4. Phase 2 (`buildGuardStatement`): generates ONE prepared Drizzle `UPDATE`
 *    batch item targeting `continuity_recovery_evidence`:
 *      `UPDATE continuity_recovery_evidence SET verification_started = -1
 *       WHERE attempt_id = ? AND typeof(verification_started) = 'integer'
 *         AND verification_started = 0 AND (<snapshotExpr>) IS NOT ?`
 *    - Snapshot unchanged at `verification_started = 0`: matches 0 rows (zero
 *      writes).
 *    - Snapshot drifted (or became unsupported/oversize -> `NULL`) at
 *      `verification_started = 0`: matches the destination row and attempts
 *      `SET verification_started = -1`, which migration 0016's existing
 *      `BEFORE UPDATE` trigger (`continuity_recovery_evidence_monotonic_update`)
 *      and `CHECK(verification_started IN (0, 1))` atomically abort, rolling
 *      back ALL prior writes in the Phase 2 `db.batch([...])` and preventing
 *      any subsequent claim from executing.
 *    - Destination evidence missing or already `verification_started = 1`:
 *      matches 0 rows (zero writes, never inserts or backfills evidence).
 *
 * Caller obligations (CRITICAL):
 * - Pass ONLY trusted flat Drizzle `SELECT` queries constructed by server code
 *   (never user-supplied SQL or nested selections). Every multi-row query MUST
 *   have a deterministic total `ORDER BY` (and explicit `LIMIT`) so SQLite row
 *   ordering is stable across Phase 1 and Phase 2; singleton/empty queries need
 *   no ordering.
 * - Append `snapshotStatement` to the EXACT SAME Phase 1 `db.batch([...])` as
 *   the underlying reads so both observe the same atomic SQLite snapshot.
 * - Keep `RecoveryClaimSnapshotHandle` strictly request-local in memory; never
 *   persist, cache across requests, log, serialize, or return it to clients.
 * - Place all Phase 2 guard statements BEFORE the conditional `0 -> 1` claim in
 *   Phase 2 `db.batch([...])`. Because a guard performs zero writes when the
 *   destination `continuity_recovery_evidence` row is missing or already has
 *   `verification_started = 1`, do NOT place unconditional side-effecting
 *   writes ahead of the claim unless those writes themselves require
 *   `verification_started = 0` or the batch is aborted if the claim matches 0
 *   rows.
 * - The later caller MUST execute the conditional claim as:
 *     `UPDATE continuity_recovery_evidence SET verification_started = 1
 *      WHERE attempt_id = ? AND verification_started = 0 [AND ...]
 *      RETURNING attempt_id`
 *   and require exactly 1 returned row; if 0 rows return (missing or already
 *   started), treat the claim as not acquired and freshly reauthorize.
 * - The snapshot guards ONLY the projected SQL result sets. The later caller
 *   MUST enforce fresh wall-clock expiry in SQL inside the final conditional
 *   update (e.g. destination `deadline_at > freshNow` and session
 *   `expires_at > freshNow`) rather than relying on Phase 1 JS time checks.
 * - Wrap Phase 2 `db.batch([...])` errors with `captureFailure` /
 *   `captureOperationFailure` and never log raw Drizzle/SQLite error strings,
 *   which may quote bound parameters including `attempt_id` and snapshot data.
 */

export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_VERSION = 1 as const
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_ROWS = 32 as const
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_ROWS_CEILING = 64 as const
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_BYTES =
  65_536 as const
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_BYTES_CEILING =
  65_536 as const
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_COLUMNS = 64 as const
/** Cloudflare D1 hard per-statement bound-parameter ceiling. */
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_PARAMS = 100 as const
/** Reserve 2 D1 bind slots for Phase 2 (`attempt_id` and bound snapshot). */
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_PHASE1_PARAMS = 98 as const
/** Cloudflare D1 hard per-statement SQL length ceiling (100 KB). */
export const CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES =
  100_000 as const

const MIN_SNAPSHOT_BYTES = 64
const JSON_ARRAY_CHUNK_SIZE = 16
const OPTIONS_KEYS = new Set(['maxRows', 'maxSnapshotBytes'])
const SNAPSHOT_ROW_KEYS = new Set(['snapshot'])
const PRINTABLE_ASCII_PATTERN = /^[\x20-\x7E]+$/
const DUMMY_ATTEMPT_ID = 'AAAAAAAAAAAAAAAAAAAAAA'
const UTF8_ENCODER = new TextEncoder()

/**
 * Trusted flat Drizzle `SELECT` builder accepted by this helper.
 * Every `db.select({ ... }).from(...)` builder satisfies this structurally;
 * runtime validation also requires Drizzle's `SQLiteSelectQueryBuilderBase`
 * entity kind plus `getSQL()` and `getSelectedFields()`.
 */
export interface TrustedFlatDrizzleSelect {
  readonly getSQL: () => SQL
  readonly getSelectedFields?: () => Record<string, unknown>
}

export interface RecoveryClaimSnapshotOptions {
  /** Maximum projected rows allowed in snapshot (default 32, ceiling 64). */
  maxRows?: number
  /** Maximum serialized UTF-8 snapshot byte length (default 65536, ceiling 65536). */
  maxSnapshotBytes?: number
}

export type CreateRecoveryClaimSnapshotGuardReason =
  | 'invalid_input'
  | 'non_flat_select'
  | 'd1_limit_exceeded'

export type ReadRecoveryClaimSnapshotReason =
  | 'invalid_snapshot_result'
  | 'snapshot_rejected'

export type BuildRecoveryClaimGuardStatementReason =
  | 'invalid_input'
  | 'invalid_snapshot'
  | 'd1_limit_exceeded'

declare const RECOVERY_CLAIM_SNAPSHOT_BRAND: unique symbol

/**
 * Private, request-local, non-serializable snapshot handle produced by
 * `readSnapshot(...)`. Contains no enumerable data and cannot be logged,
 * JSON-serialized, persisted, forged, or reused with a different guard.
 */
export interface RecoveryClaimSnapshotHandle {
  readonly [RECOVERY_CLAIM_SNAPSHOT_BRAND]: true
  toJSON(): string
  toString(): string
}

interface SealedSnapshotRecord {
  readonly guardToken: symbol
  readonly rawSnapshot: string
}

const SEALED_SNAPSHOTS = new WeakMap<
  RecoveryClaimSnapshotHandle,
  SealedSnapshotRecord
>()

const REDACTED_SNAPSHOT_LABEL = '[Redacted RecoveryClaimSnapshot]'

const createOpaqueSnapshotHandle = (
  guardToken: symbol,
  rawSnapshot: string
): RecoveryClaimSnapshotHandle => {
  const handle = Object.create(null) as RecoveryClaimSnapshotHandle
  Object.defineProperties(handle, {
    toJSON: {
      value: () => REDACTED_SNAPSHOT_LABEL,
      enumerable: false,
      writable: false,
      configurable: false,
    },
    toString: {
      value: () => REDACTED_SNAPSHOT_LABEL,
      enumerable: false,
      writable: false,
      configurable: false,
    },
    [Symbol.toStringTag]: {
      value: 'RecoveryClaimSnapshot',
      enumerable: false,
      writable: false,
      configurable: false,
    },
  })
  Object.freeze(handle)
  SEALED_SNAPSHOTS.set(handle, Object.freeze({ guardToken, rawSnapshot }))
  return handle
}

const isStrictPlainObject = (
  value: unknown
): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const isUsableContinuityDb = (db: unknown): db is ContinuityDb => {
  try {
    return (
      db !== null &&
      typeof db === 'object' &&
      typeof (db as ContinuityDb).select === 'function' &&
      typeof (db as ContinuityDb).update === 'function'
    )
  } catch {
    return false
  }
}

const utf8ByteLength = (value: string): number =>
  UTF8_ENCODER.encode(value).byteLength

interface NormalizedSnapshotOptions {
  readonly maxRows: number
  readonly maxSnapshotBytes: number
}

const normalizeOptions = (
  options: unknown
): NormalizedSnapshotOptions | null => {
  try {
    if (options === undefined) {
      return Object.freeze({
        maxRows: CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_ROWS,
        maxSnapshotBytes: CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_BYTES,
      })
    }
    if (!isStrictPlainObject(options)) return null
    for (const key of Object.keys(options)) {
      if (!OPTIONS_KEYS.has(key)) return null
    }
    const maxRows =
      options.maxRows === undefined
        ? CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_ROWS
        : options.maxRows
    const maxSnapshotBytes =
      options.maxSnapshotBytes === undefined
        ? CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_DEFAULT_MAX_BYTES
        : options.maxSnapshotBytes

    if (
      typeof maxRows !== 'number' ||
      !Number.isSafeInteger(maxRows) ||
      maxRows < 1 ||
      maxRows > CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_ROWS_CEILING ||
      typeof maxSnapshotBytes !== 'number' ||
      !Number.isSafeInteger(maxSnapshotBytes) ||
      maxSnapshotBytes < MIN_SNAPSHOT_BYTES ||
      maxSnapshotBytes > CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_BYTES_CEILING
    ) {
      return null
    }

    return Object.freeze({ maxRows, maxSnapshotBytes })
  } catch {
    return null
  }
}

/**
 * Validates that `select` is a real Drizzle SQLite `SELECT` builder with a
 * non-empty flat projection (`Column`, `SQL`, or `SQL.Aliased` leaves only)
 * and returns its compiled `SQL` AST and exact column count.
 *
 * Uses `Object.getOwnPropertyDescriptor` on `getSelectedFields()` so Drizzle's
 * `SelectionProxyHandler.get` trap is never triggered on unaliased raw `SQL`
 * fields (such as `recoveryGap.ts` and `recoveryAuthority.ts` aggregates).
 */
const inspectFlatDrizzleSelect = (
  select: unknown
):
  | { readonly ok: true; readonly innerSql: SQL; readonly columnCount: number }
  | { readonly ok: false; readonly reason: 'invalid_input' | 'non_flat_select' } => {
  try {
    if (
      select === null ||
      typeof select !== 'object' ||
      !is(select, SQLiteSelectQueryBuilderBase)
    ) {
      return { ok: false, reason: 'invalid_input' }
    }

    const candidate = select as {
      getSQL?: unknown
      getSelectedFields?: unknown
    }
    if (
      typeof candidate.getSQL !== 'function' ||
      typeof candidate.getSelectedFields !== 'function'
    ) {
      return { ok: false, reason: 'invalid_input' }
    }

    const selectedFields: unknown = candidate.getSelectedFields()
    if (
      selectedFields === null ||
      typeof selectedFields !== 'object' ||
      Array.isArray(selectedFields)
    ) {
      return { ok: false, reason: 'non_flat_select' }
    }

    const keys = Object.keys(selectedFields)
    if (
      keys.length < 1 ||
      keys.length > CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_COLUMNS
    ) {
      return { ok: false, reason: 'non_flat_select' }
    }

    for (const key of keys) {
      const desc = Object.getOwnPropertyDescriptor(selectedFields, key)
      if (
        !desc ||
        !desc.enumerable ||
        desc.get !== undefined ||
        desc.set !== undefined
      ) {
        return { ok: false, reason: 'non_flat_select' }
      }
      const field = desc.value
      if (!is(field, Column) && !is(field, SQL) && !is(field, SQL.Aliased)) {
        return { ok: false, reason: 'non_flat_select' }
      }
    }

    const innerSql: unknown = candidate.getSQL()
    if (!is(innerSql, SQL)) {
      return { ok: false, reason: 'invalid_input' }
    }

    return { ok: true, innerSql, columnCount: keys.length }
  } catch {
    return { ok: false, reason: 'invalid_input' }
  }
}

/**
 * Builds the parameterized scalar SQLite CTE snapshot expression for a flat
 * `SELECT` query with `columnCount` projected columns.
 *
 * Returns a pure-ASCII JSON string of the form:
 *   `[1, <columnCount>, <rowCount>, [<row0>, ...]]`
 * where each cell is `["null", null]`, `["integer", <64-bit int>]`, or
 * `["text", "<uppercase UTF-8 hex>"]`, or returns SQL `NULL` if any cell has
 * an unsupported storage class (`real`/`blob`), row count exceeds `maxRows`,
 * or serialized byte length exceeds `maxSnapshotBytes`.
 */
const buildSnapshotExpression = (
  innerSql: SQL,
  columnCount: number,
  options: NormalizedSnapshotOptions
): SQL<string | null> => {
  const { maxRows, maxSnapshotBytes } = options
  // Hex encoding doubles byte length, so no text cell larger than floor(cap/2)
  // can fit within `maxSnapshotBytes`. Capping per cell avoids allocating huge
  // intermediate hex strings on corrupted rows.
  const maxCellBytes = Math.floor(maxSnapshotBytes / 2)
  const limitPlusOne = maxRows + 1

  const colAliasList: string[] = []
  const validChecks: string[] = []
  const cellExprs: string[] = []

  for (let i = 0; i < columnCount; i++) {
    const col = `"_c${i}"`
    colAliasList.push(col)
    validChecks.push(
      `(typeof(${col}) IN ('null','integer') OR (typeof(${col})='text' AND length(CAST(${col} AS BLOB))<=${maxCellBytes}))`
    )
    cellExprs.push(
      `json_array(typeof(${col}),CASE WHEN typeof(${col})='integer' THEN ${col} WHEN typeof(${col})='text' AND length(CAST(${col} AS BLOB))<=${maxCellBytes} THEN hex(CAST(${col} AS BLOB)) ELSE NULL END)`
    )
  }

  // Keep every `json_array(...)` call at <= 16 arguments so wide projections
  // (e.g. `recoveryGap`'s 51-column window query) stay far below conservative
  // `SQLITE_MAX_FUNCTION_ARG` builds while preserving exact positional order.
  let rowExpr: string
  if (cellExprs.length <= JSON_ARRAY_CHUNK_SIZE) {
    rowExpr = `json_array(${cellExprs.join(',')})`
  } else {
    const chunks: string[] = []
    for (let i = 0; i < cellExprs.length; i += JSON_ARRAY_CHUNK_SIZE) {
      chunks.push(
        `json_array(${cellExprs.slice(i, i + JSON_ARRAY_CHUNK_SIZE).join(',')})`
      )
    }
    rowExpr = `json_array(${chunks.join(',')})`
  }

  const colListSql = colAliasList.join(',')
  const allValidSql = validChecks.join(' AND ')

  return sql<string | null>`(WITH "_rcs_src"(${sql.raw(colListSql)}) AS MATERIALIZED (${innerSql}),"_rcs_lim" AS MATERIALIZED (SELECT row_number() OVER () AS "_rn",${sql.raw(colListSql)} FROM "_rcs_src" LIMIT ${sql.raw(String(limitPlusOne))}),"_rcs_agg" AS (SELECT COUNT(*) AS "_cnt",COALESCE(SUM(CASE WHEN NOT (${sql.raw(allValidSql)}) THEN 1 ELSE 0 END),0) AS "_bad",json_array(${sql.raw(String(CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_VERSION))},${sql.raw(String(columnCount))},COUNT(*),json_group_array(${sql.raw(rowExpr)} ORDER BY "_rn")) AS "_payload" FROM "_rcs_lim") SELECT CASE WHEN "_cnt">${sql.raw(String(maxRows))} OR "_bad">0 OR "_payload" IS NULL OR length(CAST("_payload" AS BLOB))>${sql.raw(String(maxSnapshotBytes))} THEN NULL ELSE "_payload" END FROM "_rcs_agg")`
}

const buildSnapshotSelectStatement = (
  db: ContinuityDb,
  snapshotExpr: SQL<string | null>
) =>
  db
    .select({
      snapshot: sql<string | null>`${snapshotExpr}`.as('snapshot'),
    })
    .from(sql`(SELECT 1)`)

const buildPhase2GuardUpdateStatement = (
  db: ContinuityDb,
  destAttemptId: string,
  snapshotExpr: SQL<string | null>,
  rawSnapshot: string
) =>
  db
    .update(continuityRecoveryEvidence)
    .set({ verificationStarted: sql`-1` })
    .where(
      and(
        eq(continuityRecoveryEvidence.attemptId, destAttemptId),
        sql`typeof(${continuityRecoveryEvidence.verificationStarted}) = 'integer'`,
        sql`${continuityRecoveryEvidence.verificationStarted} = 0`,
        sql`${snapshotExpr} IS NOT ${rawSnapshot}`
      )
    )

export type RecoveryClaimSnapshotStatement = ReturnType<
  typeof buildSnapshotSelectStatement
>
export type RecoveryClaimGuardStatement = ReturnType<
  typeof buildPhase2GuardUpdateStatement
>

export type ReadRecoveryClaimSnapshotResult =
  | {
      readonly ok: true
      readonly snapshot: RecoveryClaimSnapshotHandle
    }
  | {
      readonly ok: false
      readonly reason: ReadRecoveryClaimSnapshotReason
    }

export type BuildRecoveryClaimGuardStatementResult =
  | {
      readonly ok: true
      readonly statement: RecoveryClaimGuardStatement
    }
  | {
      readonly ok: false
      readonly reason: BuildRecoveryClaimGuardStatementReason
    }

export interface RecoveryClaimSnapshotGuard {
  /**
   * Prepared Drizzle batch `SELECT` statement to append to the SAME Phase 1
   * `db.batch([...])` as the underlying authority/gap read statements.
   */
  readonly snapshotStatement: RecoveryClaimSnapshotStatement
  /**
   * Validates the Phase 1 `snapshotStatement` batch result (`[{ snapshot }]`)
   * and seals it into a private, request-local, non-serializable handle.
   */
  readonly readSnapshot: (
    snapshotResult: unknown
  ) => ReadRecoveryClaimSnapshotResult
  /**
   * Generates ONE prepared Drizzle batch `UPDATE` guard statement for Phase 2
   * `db.batch([...])` before the caller's conditional `0 -> 1` claim.
   */
  readonly buildGuardStatement: (
    snapshot: RecoveryClaimSnapshotHandle,
    destAttemptId: string,
    targetDb?: ContinuityDb
  ) => BuildRecoveryClaimGuardStatementResult
}

export type CreateRecoveryClaimSnapshotGuardResult =
  | {
      readonly ok: true
      readonly guard: RecoveryClaimSnapshotGuard
    }
  | {
      readonly ok: false
      readonly reason: CreateRecoveryClaimSnapshotGuardReason
    }

/**
 * Prepares a Phase 1 snapshot-select statement and Phase 2 guard builder for
 * one trusted flat Drizzle `SELECT` query (ordered multi-row or singleton/empty).
 *
 * Enforces D1's per-statement limits upfront for BOTH Phase 1 and Phase 2
 * (<= 98 Phase 1 binds / <= 100 Phase 2 binds, <= 100 KB SQL).
 */
export const createRecoveryClaimSnapshotGuard = (
  db: ContinuityDb,
  select: TrustedFlatDrizzleSelect,
  options?: RecoveryClaimSnapshotOptions
): CreateRecoveryClaimSnapshotGuardResult => {
  if (!isUsableContinuityDb(db)) {
    return Object.freeze({ ok: false, reason: 'invalid_input' })
  }

  const normalizedOptions = normalizeOptions(options)
  if (!normalizedOptions) {
    return Object.freeze({ ok: false, reason: 'invalid_input' })
  }

  const inspected = inspectFlatDrizzleSelect(select)
  if (!inspected.ok) {
    return Object.freeze({ ok: false, reason: inspected.reason })
  }

  try {
    const { innerSql, columnCount } = inspected
    const snapshotExpr = buildSnapshotExpression(
      innerSql,
      columnCount,
      normalizedOptions
    )
    const snapshotStatement = buildSnapshotSelectStatement(db, snapshotExpr)
    const phase1Compiled = snapshotStatement.toSQL()

    if (
      phase1Compiled.params.length >
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_PHASE1_PARAMS ||
      utf8ByteLength(phase1Compiled.sql) >
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES
    ) {
      return Object.freeze({ ok: false, reason: 'd1_limit_exceeded' })
    }

    // Verify Phase 2 guard SQL size & parameter count upfront (placeholders
    // have fixed SQL length regardless of runtime attemptId/snapshot values).
    const probePhase2Compiled = buildPhase2GuardUpdateStatement(
      db,
      DUMMY_ATTEMPT_ID,
      snapshotExpr,
      '[]'
    ).toSQL()
    if (
      probePhase2Compiled.params.length >
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_PARAMS ||
      utf8ByteLength(probePhase2Compiled.sql) >
        CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES
    ) {
      return Object.freeze({ ok: false, reason: 'd1_limit_exceeded' })
    }

    const guardToken = Symbol('recoveryClaimSnapshotGuard')
    const expectedPrefix = `[${CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_VERSION},${columnCount},`

    const readSnapshot = (
      snapshotResult: unknown
    ): ReadRecoveryClaimSnapshotResult => {
      try {
        if (!Array.isArray(snapshotResult) || snapshotResult.length !== 1) {
          return Object.freeze({
            ok: false,
            reason: 'invalid_snapshot_result',
          })
        }
        const row = snapshotResult[0]
        if (!isStrictPlainObject(row)) {
          return Object.freeze({
            ok: false,
            reason: 'invalid_snapshot_result',
          })
        }
        const keys = Object.keys(row)
        if (keys.length !== 1 || !SNAPSHOT_ROW_KEYS.has(keys[0])) {
          return Object.freeze({
            ok: false,
            reason: 'invalid_snapshot_result',
          })
        }
        const raw = row.snapshot
        if (raw === null) {
          return Object.freeze({ ok: false, reason: 'snapshot_rejected' })
        }
        if (
          typeof raw !== 'string' ||
          raw.length === 0 ||
          raw.length > normalizedOptions.maxSnapshotBytes ||
          !raw.startsWith(expectedPrefix) ||
          !raw.endsWith(']') ||
          !PRINTABLE_ASCII_PATTERN.test(raw)
        ) {
          return Object.freeze({
            ok: false,
            reason: 'invalid_snapshot_result',
          })
        }

        const handle = createOpaqueSnapshotHandle(guardToken, raw)
        return Object.freeze({ ok: true, snapshot: handle })
      } catch {
        return Object.freeze({ ok: false, reason: 'invalid_snapshot_result' })
      }
    }

    const buildGuardStatement = (
      snapshot: RecoveryClaimSnapshotHandle,
      destAttemptId: string,
      targetDb?: ContinuityDb
    ): BuildRecoveryClaimGuardStatementResult => {
      try {
        const effectiveDb = targetDb === undefined ? db : targetDb
        if (!isUsableContinuityDb(effectiveDb) || !isAttemptId(destAttemptId)) {
          return Object.freeze({ ok: false, reason: 'invalid_input' })
        }
        if (
          snapshot === null ||
          snapshot === undefined ||
          typeof snapshot !== 'object'
        ) {
          return Object.freeze({ ok: false, reason: 'invalid_snapshot' })
        }
        const record = SEALED_SNAPSHOTS.get(snapshot)
        if (!record || record.guardToken !== guardToken) {
          return Object.freeze({ ok: false, reason: 'invalid_snapshot' })
        }

        const statement = buildPhase2GuardUpdateStatement(
          effectiveDb,
          destAttemptId,
          snapshotExpr,
          record.rawSnapshot
        )
        const compiled = statement.toSQL()
        if (
          compiled.params.length >
            CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_PARAMS ||
          utf8ByteLength(compiled.sql) >
            CONTINUITY_RECOVERY_CLAIM_SNAPSHOT_MAX_D1_SQL_BYTES
        ) {
          return Object.freeze({ ok: false, reason: 'd1_limit_exceeded' })
        }

        return Object.freeze({ ok: true, statement })
      } catch {
        return Object.freeze({ ok: false, reason: 'invalid_input' })
      }
    }

    return Object.freeze({
      ok: true,
      guard: Object.freeze({
        snapshotStatement,
        readSnapshot,
        buildGuardStatement,
      }),
    })
  } catch {
    return Object.freeze({ ok: false, reason: 'invalid_input' })
  }
}
