import {
  ACCOUNT_PROOF_MAX_PAYLOAD_BYTES,
  ACCOUNT_PROOF_OPERATIONS,
  isAccountProofReference,
  signAccountEnvelope,
  type AccountProofEnvelope,
  type AccountProofReference,
} from '@shared/pq/accountEnvelope'
import {
  decodeStrictBase64Url,
  PQ_PROOF_SIZES,
  type PqProof,
  type PqProofContext,
} from '@shared/pq/proofs'
import {
  HttpError,
  type HttpResponse,
  request,
  type RequestOptions,
} from '@/lib/http/request'
import { fromUtf8, RELAY_ID_PATTERN, toB64u, utf8 } from '@/lib/bytes'
import {
  type AccountSigningKey,
  signAccountRequest,
} from '@/lib/serverAccount/keys'

import { CommittedAccountSignerError } from './committedAccountSignerError'

export const ACCOUNT_TIMEOUT_MS = 15 * 1000

export type AccountStatus = 'active' | 'suspended'

export const isAccountStatus = (value: unknown): value is AccountStatus =>
  value === 'active' || value === 'suspended'

export type CommittedAccountSigner = AccountProofReference & {
  sign: (context: PqProofContext) => Promise<PqProof>
  assertCurrentCommitment: () => void
}

export type SignedAccountOptions = {
  committedProof?: CommittedAccountSigner
  baseUrl: string
  key: AccountSigningKey

  now: () => number
  randomBytes: (length: number) => Uint8Array
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

export type SignedAccountOp =
  | 'session/open'
  | 'backup/delete'
  | 'passkey/add'
  | 'passkey/wrap'
  | 'passkey/remove'
  | 'web/signup'
  | 'web/recovery'
  | 'sync/request'
  | 'account/rekey'
  | 'account/delete'

const SIGNED_PATHS: Record<SignedAccountOp, string> = {
  'session/open': 'sessions',
  'backup/delete': 'backup/delete',
  'passkey/add': 'passkeys',
  'passkey/wrap': 'passkeys/wrap',
  'passkey/remove': 'passkeys/remove',
  'web/signup': 'web/signup',
  'web/recovery': 'web/recovery',
  'sync/request': 'sync/request',
  'account/rekey': 'account/rekey',
  'account/delete': 'account',
}

const SIGNED_METHODS: Partial<Record<SignedAccountOp, 'DELETE'>> = {
  'account/delete': 'DELETE',
}

export type SignedRequest = AccountProofEnvelope | LegacySignedRequest

type LegacySignedRequest = {
  payload: string
  signature: string
  [cosign: string]: string
}

export type SignedAccountTransport = {
  headers?: Record<string, string>
  timeoutMs?: number

  idempotent?: boolean

  body?: Record<string, unknown>

  signed?: SignedRequest

  onSigned?: (signed: SignedRequest) => void

  cosign?: { field: string; op: string; key: AccountSigningKey }[]
}

type CachedSessionOpenProof = {
  readonly accountPub: string
  readonly ticket: string
  readonly envelope: Readonly<AccountProofEnvelope>
}

type PreparedAccountProof = {
  readonly signer: CommittedAccountSigner
  readonly reference: Readonly<AccountProofReference>
  readonly assertCurrentCommitment: () => void
  readonly sign: (payload: Uint8Array) => Promise<AccountProofEnvelope>
}

const MAX_CACHED_SESSION_OPEN_PROOFS = 32

const ACCOUNT_PROOF_ENVELOPE_FIELDS = [
  'protocolVersion',
  'accountId',
  'keyEpoch',
  'keyGeneration',
  'payload',
  'proof',
] as const

const committedSessionOpenProofs = new WeakMap<
  CommittedAccountSigner,
  Map<string, CachedSessionOpenProof>
>()

function commitmentGuardFailure(error: unknown): Error {
  try {
    if (error instanceof CommittedAccountSignerError) {
      const code = error.code
      if (code === 'stale_commitment' || code === 'invalid_commitment_reader') {
        return new CommittedAccountSignerError(
          code,
          'Account commitment check failed'
        )
      }
    }
  } catch {}
  return new TypeError('Committed account proof is no longer current')
}

function sessionOpenProofKey(payload: string, proof: string): string {
  return `${payload}\0${proof}`
}

function recordSessionOpenProof(
  signer: CommittedAccountSigner,
  envelope: AccountProofEnvelope,
  ticket: string,
  accountPub: string
): void {
  let cache = committedSessionOpenProofs.get(signer)
  if (!cache) {
    cache = new Map()
    committedSessionOpenProofs.set(signer, cache)
  }
  const key = sessionOpenProofKey(envelope.payload, envelope.proof)
  cache.delete(key)
  if (cache.size >= MAX_CACHED_SESSION_OPEN_PROOFS) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, {
    accountPub,
    ticket,
    envelope: Object.freeze({ ...envelope }),
  })
}

function prepareAccountProof(
  committed: CommittedAccountSigner | undefined,
  op: SignedAccountOp,
  fields: Record<string, unknown>,
  transport: SignedAccountTransport
): PreparedAccountProof | undefined {
  if (committed === undefined) return undefined
  const operation = ACCOUNT_PROOF_OPERATIONS.find((value) => value === op)
  let reference: Readonly<AccountProofReference>
  let signer: CommittedAccountSigner['sign']
  let guard: CommittedAccountSigner['assertCurrentCommitment']
  try {
    if (
      !operation ||
      !committed ||
      typeof committed !== 'object' ||
      Array.isArray(committed)
    )
      throw new TypeError('Invalid account proof configuration')
    const { accountId, keyEpoch, keyGeneration } = committed
    const rawSign = committed.sign
    const rawGuard = committed.assertCurrentCommitment
    const candidate = { accountId, keyEpoch, keyGeneration }
    if (
      !isAccountProofReference(candidate) ||
      typeof rawSign !== 'function' ||
      typeof rawGuard !== 'function' ||
      transport.cosign !== undefined ||
      (transport.body !== undefined &&
        (!transport.body ||
          op !== 'sync/request' ||
          transport.body.requested !== true ||
          Object.keys(transport.body).length !== 1)) ||
      (fields.accountId !== undefined &&
        fields.accountId !== candidate.accountId) ||
      (fields.keyEpoch !== undefined && fields.keyEpoch !== candidate.keyEpoch)
    )
      throw new TypeError('Invalid account proof configuration')
    reference = Object.freeze(candidate)
    signer = rawSign.bind(committed)
    guard = rawGuard.bind(committed)
  } catch {
    throw new TypeError('Invalid account proof configuration')
  }
  const assertCurrentCommitment = (): void => {
    let result: unknown
    try {
      result = guard()
    } catch (error) {
      committedSessionOpenProofs.delete(committed)
      throw commitmentGuardFailure(error)
    }
    if (result !== undefined) {
      committedSessionOpenProofs.delete(committed)
      try {
        if (result instanceof Promise) result.catch(() => undefined)
      } catch {}
      throw new TypeError('Invalid account proof guard')
    }
  }
  return {
    signer: committed,
    reference,
    assertCurrentCommitment,
    sign: (payload: Uint8Array) =>
      signAccountEnvelope(operation, reference, payload, signer),
  }
}

function validateAccountRetry(
  retry: SignedRequest,
  proof: PreparedAccountProof | undefined,
  op: SignedAccountOp,
  ticket: unknown,
  accountPub: string
): SignedRequest {
  if (proof) {
    if (
      !retry ||
      typeof retry !== 'object' ||
      Array.isArray(retry) ||
      op !== 'session/open' ||
      typeof ticket !== 'string'
    )
      throw new TypeError('Invalid account proof retry')
    let keys: string[]
    let hasLegacySignature: boolean
    let protocolVersion: unknown
    let accountId: unknown
    let keyEpoch: unknown
    let keyGeneration: unknown
    let payload: unknown
    let signatureProof: unknown
    try {
      keys = Object.keys(retry)
      hasLegacySignature = 'signature' in retry
      const record = retry as Record<string, unknown>
      protocolVersion = record.protocolVersion
      accountId = record.accountId
      keyEpoch = record.keyEpoch
      keyGeneration = record.keyGeneration
      payload = record.payload
      signatureProof = record.proof
    } catch {
      throw new TypeError('Invalid account proof retry')
    }
    if (typeof payload !== 'string')
      throw new TypeError('Invalid account proof retry')
    const bytes =
      payload.length <= Math.ceil((ACCOUNT_PROOF_MAX_PAYLOAD_BYTES * 4) / 3)
        ? decodeStrictBase64Url(payload)
        : null
    if (!bytes) throw new TypeError('Invalid account proof retry')
    let saved: unknown
    try {
      saved = JSON.parse(fromUtf8(bytes))
    } catch {
      throw new TypeError('Invalid account proof retry')
    }
    const { reference } = proof
    if (
      !saved ||
      typeof saved !== 'object' ||
      !('ticket' in saved) ||
      saved.ticket !== ticket ||
      !('accountPub' in saved) ||
      saved.accountPub !== accountPub ||
      protocolVersion !== 2 ||
      accountId !== reference.accountId ||
      keyEpoch !== reference.keyEpoch ||
      keyGeneration !== reference.keyGeneration ||
      keys.length !== ACCOUNT_PROOF_ENVELOPE_FIELDS.length ||
      !ACCOUNT_PROOF_ENVELOPE_FIELDS.every((field) => keys.includes(field)) ||
      ('accountId' in saved && saved.accountId !== reference.accountId) ||
      ('keyEpoch' in saved && saved.keyEpoch !== reference.keyEpoch) ||
      hasLegacySignature ||
      typeof signatureProof !== 'string' ||
      !decodeStrictBase64Url(signatureProof, PQ_PROOF_SIZES.signatureBytes)
    )
      throw new TypeError('Mismatched account proof retry')
    const bound = committedSessionOpenProofs
      .get(proof.signer)
      ?.get(sessionOpenProofKey(payload, signatureProof))
    if (
      !bound ||
      bound.ticket !== ticket ||
      bound.accountPub !== accountPub ||
      bound.envelope.protocolVersion !== protocolVersion ||
      bound.envelope.accountId !== accountId ||
      bound.envelope.keyEpoch !== keyEpoch ||
      bound.envelope.keyGeneration !== keyGeneration ||
      bound.envelope.payload !== payload ||
      bound.envelope.proof !== signatureProof
    )
      throw new TypeError('Mismatched account proof retry')
    return bound.envelope
  }
  if (
    'protocolVersion' in retry ||
    'proof' in retry ||
    'keyGeneration' in retry
  ) {
    throw new TypeError('Missing committed account proof for retry')
  }
  return retry
}

export async function sendSignedAccountOp<T>(
  op: SignedAccountOp,
  fields: Record<string, unknown>,
  options: SignedAccountOptions,
  transport: SignedAccountTransport = {}
) {
  const committed = options.committedProof
  const inputs = committed === undefined ? fields : { ...fields }
  if (committed !== undefined) {
    transport = { ...transport }
    if (transport.body) transport.body = { ...transport.body }
  }
  const proof = prepareAccountProof(committed, op, inputs, transport)
  const execute = proof ? (options.fetchImpl ?? fetch) : undefined
  const accountPub = options.key.publicKey
  const ticket = inputs.ticket
  if (proof) proof.assertCurrentCommitment()
  const cached = transport.signed
  const retry =
    cached !== undefined && (proof || cached)
      ? validateAccountRetry(cached, proof, op, ticket, accountPub)
      : undefined
  const sign = async (ts: number): Promise<SignedRequest> => {
    if (proof) {
      proof.assertCurrentCommitment()
      if (!Number.isSafeInteger(Math.floor(ts)))
        throw new TypeError('Invalid account proof timestamp')
    }
    const payload = utf8(
      JSON.stringify({
        ...inputs,
        accountPub,
        ts: proof ? Math.floor(ts) : ts,
        nonce: toB64u(options.randomBytes(16)),
      })
    )
    if (proof) {
      let signed: AccountProofEnvelope
      try {
        signed = await proof.sign(payload)
      } catch (error) {
        committedSessionOpenProofs.delete(proof.signer)
        throw error
      }
      proof.assertCurrentCommitment()
      transport.onSigned?.({ ...signed })
      proof.assertCurrentCommitment()
      if (
        op === 'session/open' &&
        transport.onSigned &&
        typeof ticket === 'string'
      ) {
        recordSessionOpenProof(proof.signer, signed, ticket, accountPub)
      }
      return signed
    }
    const signed: LegacySignedRequest = {
      ...Object.fromEntries(
        (transport.cosign ?? []).map(({ field, op: context, key }) => [
          field,
          signAccountRequest(context, payload, key),
        ])
      ),
      payload: toB64u(payload),
      signature: signAccountRequest(op, payload, options.key),
    }
    transport.onSigned?.(signed)
    return signed
  }
  const send = async (signed: SignedRequest) => {
    const req: RequestOptions = {
      url: `${options.baseUrl}/accounts/v1/${SIGNED_PATHS[op]}`,
      method: SIGNED_METHODS[op] ?? 'POST',
      json: { ...transport.body, ...signed },
      headers: transport.headers,
      timeoutMs: transport.timeoutMs ?? ACCOUNT_TIMEOUT_MS,
      idempotent: transport.idempotent,
      retry: transport.idempotent ? { retries: 1 } : undefined,
      signal: options.signal,
      fetchImpl: proof ? execute : options.fetchImpl,
    }
    if (!proof) return request<T>(req)
    if (!execute) throw new TypeError('Missing account proof transport')
    let guardFailed = false
    let guardError: unknown
    const guardedFetch: typeof fetch = (input, init) => {
      try {
        proof.assertCurrentCommitment()
      } catch (error) {
        guardFailed = true
        guardError = error
        throw new HttpError('cancelled')
      }
      return execute(input, init)
    }
    proof.assertCurrentCommitment()
    try {
      return await request<T>({ ...req, fetchImpl: guardedFetch })
    } catch (error) {
      if (guardFailed) throw guardError
      throw error
    }
  }
  const first = retry ?? (await sign(options.now()))
  try {
    return await send(first)
  } catch (error) {
    const serverTime = staleServerTime(error)
    if (serverTime === null) throw error
    return send(await sign(serverTime))
  }
}

export type AccountAuthorize = <T>(
  run: (authorization: string) => Promise<T>
) => Promise<T>

export type BearerAccountOptions = {
  baseUrl: string
  authorize: AccountAuthorize
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

export type BearerAccountOp =
  | 'account/info'
  | 'account/export'
  | 'account/key-history'
  | 'handoff/open'
  | 'handoff/status'
  | 'handoff/send'
  | 'handoff/cancel'
  | 'backup/put'
  | 'backup/list'
  | 'backup/get'
  | 'sync'
  | 'sync/put'
  | 'sync/list'
  | 'sync/get'
  | 'sync/request'
  | 'sync/delete'
  | 'sync/changes/put'
  | 'sync/changes/list'
  | 'sync/changes/reseal'
  | 'sync/photos/put'
  | 'sync/photos/list'
  | 'sync/photos/get'
  | 'sync/photos/delete'
  | 'sync/photos/usage'
  | 'passkeys'
  | 'passkeys/challenge'
  | 'passkeys/assert'
  | 'passkeys/register/options'
  | 'passkeys/rename'
  | 'approval/claim'
  | 'approval/status'
  | 'approval/send'
  | 'approval/cancel'
  | 'live/ticket'

const BEARER_ROUTES: Partial<
  Record<BearerAccountOp, { method: 'GET'; path: string }>
> = {
  'account/info': { method: 'GET', path: 'account' },
  'account/export': { method: 'GET', path: 'account/export' },
  'account/key-history': { method: 'GET', path: 'account/key-history' },
  sync: { method: 'GET', path: 'sync' },
  'sync/photos/usage': { method: 'GET', path: 'sync/photos/usage' },
  passkeys: { method: 'GET', path: 'passkeys' },
}

export type BearerAccountTransport = {
  rawBody?: Uint8Array
  headers?: Record<string, string>
  responseType?: RequestOptions['responseType']
  timeoutMs?: number
  idempotent?: boolean

  retryTimeouts?: boolean
}

export function sendBearerAccountOp<T>(
  op: BearerAccountOp,
  fields: Record<string, unknown> | null,
  options: BearerAccountOptions,
  transport: BearerAccountTransport = {}
): Promise<HttpResponse<T>> {
  const route = BEARER_ROUTES[op] ?? { method: 'POST', path: op }
  return options.authorize((authorization) =>
    request<T>({
      url: `${options.baseUrl}/accounts/v1/${route.path}`,
      method: route.method,
      ...(transport.rawBody
        ? {
            headers: {
              ...transport.headers,
              authorization,
              'content-type': 'application/octet-stream',
            },
            body: transport.rawBody,
          }
        : {
            headers: { ...transport.headers, authorization },
            ...(fields !== null && { json: fields }),
          }),
      responseType: transport.responseType,
      timeoutMs: transport.timeoutMs ?? ACCOUNT_TIMEOUT_MS,
      idempotent: transport.idempotent,
      retry: transport.idempotent
        ? { retries: 1, retryTimeouts: transport.retryTimeouts }
        : undefined,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    })
  )
}

export type BearerSignedAccountOptions = BearerAccountOptions & {
  sign: SignedAccountOptions
}

export async function sendBearerSignedAccountOp(
  op: SignedAccountOp,
  fields: Record<string, unknown>,
  options: BearerSignedAccountOptions,
  transport: Pick<SignedAccountTransport, 'idempotent' | 'cosign'> = {}
): Promise<AccountAnswer> {
  const response = await options.authorize((authorization) =>
    sendSignedAccountOp<AccountAnswer['data']>(
      op,
      fields,
      { ...options.sign, signal: options.signal },
      {
        headers: { authorization },
        idempotent: transport.idempotent,
        cosign: transport.cosign,
      }
    )
  )
  return { status: response.status, data: response.data ?? null }
}

export type PlainAccountOp =
  | 'handoff/claim'
  | 'handoff/receive'
  | 'handoff/done'
  | 'handoff/cancel'
  | 'approval/open'
  | 'approval/status'
  | 'approval/receive'
  | 'approval/done'
  | 'approval/cancel'
  | 'passkeys/challenge'
  | 'passkeys/assert'
  | 'web/signup/options'

export type PlainAccountOptions = {
  baseUrl: string
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

export type AccountAnswer = {
  status: number
  data: Record<string, unknown> | null
}

export async function sendPlainAccountOp(
  op: PlainAccountOp,
  json: Record<string, unknown>,
  options: PlainAccountOptions
): Promise<AccountAnswer> {
  const response = await request<AccountAnswer['data']>({
    url: `${options.baseUrl}/accounts/v1/${op}`,
    json,
    timeoutMs: ACCOUNT_TIMEOUT_MS,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
  })
  return { status: response.status, data: response.data ?? null }
}

export async function sendBearerAccountJson(
  op: BearerAccountOp,
  fields: Record<string, unknown> | null,
  options: BearerAccountOptions,
  transport: Pick<BearerAccountTransport, 'idempotent'> = {}
): Promise<AccountAnswer> {
  const response = await sendBearerAccountOp<AccountAnswer['data']>(
    op,
    fields,
    options,
    transport
  )
  return { status: response.status, data: response.data ?? null }
}

export const unexpectedResponse = (status: number) =>
  new HttpError('server', status, 'unexpected_response')

export function okOnly(response: AccountAnswer): void {
  if (response.data?.ok !== true) throw unexpectedResponse(response.status)
}

export function expiresAtOf(response: AccountAnswer): number {
  const value = response.data?.expiresAt
  if (response.data?.ok !== true || typeof value !== 'number' || value <= 0)
    throw unexpectedResponse(response.status)
  return value
}

export const optionalString = (value: unknown) =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export type ServerAccountInfo = {
  accountId: string
  status: AccountStatus
  accountPub: string

  keyEpoch: number
  createdAt: number
  inboxIds: string[]
  statusChanges: { status: AccountStatus; createdAt: number }[]
}

export async function fetchAccountInfo(
  options: BearerAccountOptions
): Promise<ServerAccountInfo> {
  const response = await sendBearerAccountOp<Record<string, unknown>>(
    'account/info',
    null,
    options,
    { idempotent: true }
  )
  const data = response.data ?? {}
  const { accountId, accountPub, status, createdAt, inboxIds, statusChanges } =
    data

  const keyEpoch = data.keyEpoch === undefined ? 0 : data.keyEpoch
  if (
    data.ok !== true ||
    typeof keyEpoch !== 'number' ||
    !Number.isSafeInteger(keyEpoch) ||
    keyEpoch < 0 ||
    typeof accountId !== 'string' ||
    !RELAY_ID_PATTERN.test(accountId) ||
    typeof accountPub !== 'string' ||
    !isAccountStatus(status) ||
    typeof createdAt !== 'number' ||
    !Array.isArray(inboxIds) ||
    !inboxIds.every((id) => typeof id === 'string') ||
    !Array.isArray(statusChanges) ||
    !statusChanges.every(
      (change) =>
        isAccountStatus(change?.status) && typeof change?.createdAt === 'number'
    )
  )
    throw new HttpError('server', response.status, 'unexpected_response')
  return {
    accountId,
    accountPub,
    keyEpoch,
    status,
    createdAt,
    inboxIds,
    statusChanges: statusChanges.map(
      (change: { status: AccountStatus; createdAt: number }) => ({
        status: change.status,
        createdAt: change.createdAt,
      })
    ),
  }
}

export type ServerAccountExport = {
  exportedAt: number
  account: {
    id: string
    status: AccountStatus
    createdAt: number
    createdVia: string
    keyEpoch: number
    keyChangedAt: number | null
    hasPasskeyUserHandle: boolean
    hasKeyHistory: boolean
    keyHistoryUpdatedAt: number | null
  }
  retiredKeys: { keyEpoch: number; retiredAt: number }[]
  statusEvents: { status: AccountStatus; reason: string; createdAt: number }[]
  sessions: {
    id: string
    platform: string
    device: string | null
    createdAt: number
    expiresAt: number
    revokedAt: number | null
    endedReason: string | null
    appVersion: string | null
    method: string | null
    keyEpoch: number
  }[]
  activity: {
    id: number
    kind: string
    sessionId: string | null
    sessionPlatform: string | null
    sessionDevice: string | null
    actorSessionId: string | null
    actorPlatform: string | null
    actorDevice: string | null
    slotId: string | null
    createdAt: number
    method: string | null
    credentialId: string | null
  }[]
  passkeys: {
    credentialId: string
    deviceType: string
    backedUp: boolean
    aaguid: string | null
    rpId: string
    createdPlatform: string
    label: string | null
    name: string | null
    createdAt: number
    lastUsedAt: number | null
  }[]
  inboxes: {
    inboxId: string
    createdAt: number
    keyEpoch: number
    firstKeyEpoch: number
  }[]
  inboxSuccessors: {
    inboxId: string
    successorId: string
    recordedAt: number
  }[]
  revenueCatCustomers: {
    appUserId: string
    linkedAt: number
    firstLinkedAt: number
    supporter: boolean | null
    supporterExpiresAt: number | null
    checkedAt: number | null
  }[]
  backups: { slotId: string; size: number; uploadedAt: number }[]
  cloudSync: {
    slots: {
      slotId: string
      size: number
      updatedAt: number
      changedAt: number | null
      seenAt: number | null
      sessionId: string
    }[]
    changeCount: number
    photoCount: number
    photoBytes: number
    pendingPhotoPurges: number
  } | null
}

export async function fetchAccountExport(
  options: BearerAccountOptions
): Promise<ServerAccountExport> {
  const response = await sendBearerAccountOp<
    ServerAccountExport & { ok?: boolean }
  >('account/export', null, options, { idempotent: true })
  const data = response.data
  if (!data || data.ok !== true || !data.account) {
    throw new HttpError('server', response.status, 'unexpected_response')
  }
  const { ok: _ok, ...rest } = data
  return rest
}

export async function deleteAccountOnServer(
  options: BearerSignedAccountOptions
): Promise<void> {
  const answer = await sendBearerSignedAccountOp('account/delete', {}, options)
  okOnly(answer)
}

function staleServerTime(error: unknown): number | null {
  if (!(error instanceof HttpError) || error.serverCode !== 'stale') return null
  const body = error.body as { serverTime?: unknown } | null
  return typeof body?.serverTime === 'number' && body.serverTime > 0
    ? body.serverTime
    : null
}
