import { describe, expect, it, vi } from 'vitest'
import {
  accountProofContext,
  type AccountProofEnvelope,
} from '@shared/pq/accountEnvelope'
import {
  derivePqKeypairFromSeed,
  signProof,
  verifyProof,
  type PqProofContext,
} from '@shared/pq/proofs'
import { fromB64u, fromUtf8, toB64u, utf8 } from '@/lib/bytes'
import {
  sendSignedAccountOp,
  sendBearerSignedAccountOp,
  type SignedAccountOptions,
  type SignedRequest,
} from '@/lib/serverAccount/client'
import { CommittedAccountSignerError } from './committedAccountSignerError'
import { HttpError } from '@/lib/http/request'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/http/online', () => ({
  getOnline: () => true,
  isKnownOffline: () => false,
}))

const reference = {
  accountId: 'AAAAAAAAAAAAAAAAAAAAAA',
  keyEpoch: 2,
  keyGeneration: 7,
}

async function fixture() {
  const key = deriveAccountSigningKey(new Uint8Array(32).fill(3))
  const pq = await derivePqKeypairFromSeed(new Uint8Array(32).fill(5))
  const sign = vi.fn((context: PqProofContext) => signProof(context, pq))
  const assertCurrentCommitment = vi.fn()
  const requests: AccountProofEnvelope[] = []
  let counter = 0
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({ ok: true })
  })
  const options: SignedAccountOptions = {
    key,
    baseUrl: 'https://api.test',
    now: () => 1000.875,
    randomBytes: (n) => new Uint8Array(n).fill(++counter),
    fetchImpl,
    committedProof: { ...reference, assertCurrentCommitment, sign },
  }
  return { options, fetchImpl, sign, assertCurrentCommitment, requests, pq }
}

describe('account proof transport', () => {
  it('keeps the committed signer and changes only freshness fields on stale clock recovery', async () => {
    const { options, fetchImpl, requests, pq } = await fixture()
    fetchImpl.mockImplementationOnce(async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return Response.json(
        { ok: false, code: 'stale', error: 'stale', serverTime: 9000.125 },
        { status: 401 }
      )
    })
    await sendSignedAccountOp('session/open', { ticket: 'test' }, options)
    expect(requests).toHaveLength(2)
    const nonces = new Set<string>()
    for (const [index, body] of requests.entries()) {
      expect(body).toMatchObject({ protocolVersion: 2, ...reference })
      expect(body).not.toHaveProperty('signature')
      expect(body).not.toHaveProperty('publicKey')
      const bytes = fromB64u(body.payload)
      const data = JSON.parse(fromUtf8(bytes))
      expect(data).toMatchObject({
        accountPub: options.key.publicKey,
        ticket: 'test',
        ts: index ? 9000 : 1000,
      })
      nonces.add(data.nonce)
      const proof = {
        protocolVersion: 2,
        publicKey: pq.publicKey,
        signature: body.proof,
      }
      expect(
        (
          await verifyProof(
            proof,
            accountProofContext('session/open', reference, bytes),
            pq.publicKey
          )
        ).ok
      ).toBe(true)
    }
    expect(nonces.size).toBe(2)
  })

  it('preserves fractional timestamps for existing legacy callers', async () => {
    const { options, requests } = await fixture()
    await sendSignedAccountOp(
      'session/open',
      {},
      { ...options, committedProof: undefined }
    )
    expect(JSON.parse(fromUtf8(fromB64u(requests[0].payload))).ts).toBe(
      1000.875
    )
  })

  it('retains the bearer and HTTP method when signing a deletion', async () => {
    const { options, requests, sign, fetchImpl } = await fixture()
    await sendBearerSignedAccountOp(
      'account/delete',
      {},
      {
        baseUrl: options.baseUrl,
        sign: options,
        authorize: (run) => run('Bearer synthetic'),
      }
    )
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.test/accounts/v1/account')
    expect(init?.method).toBe('DELETE')
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer synthetic'
    )
    expect(requests[0]).toMatchObject({ ...reference, protocolVersion: 2 })
    expect(sign.mock.calls[0][0].operation).toBe('accounts/account/delete')
  })

  it('never retries a proof refusal with the original signing key', async () => {
    const { options, fetchImpl, sign } = await fixture()
    fetchImpl.mockResolvedValueOnce(
      Response.json(
        { ok: false, code: 'bad_signature', error: 'bad_signature' },
        { status: 401 }
      )
    )
    await expect(
      sendSignedAccountOp('web/recovery', { turnstileToken: 'test' }, options)
    ).rejects.toMatchObject({ serverCode: 'bad_signature' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(sign).toHaveBeenCalledOnce()
    sign.mockRejectedValueOnce(new Error('Unavailable'))
    await expect(
      sendSignedAccountOp('session/open', {}, options)
    ).rejects.toThrow('Unavailable')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('retains the exact signed web open and refuses cross-generation, cross-ticket, fresh-signer or cross-version retries', async () => {
    const { options, requests, sign, assertCurrentCommitment, fetchImpl } =
      await fixture()
    let saved: SignedRequest | undefined
    const fields = { ticket: 'same' }
    await sendSignedAccountOp('session/open', fields, options, {
      onSigned: (value) => {
        saved = value
      },
    })
    expect(saved).toBeDefined()
    expect(Object.keys(saved!).sort()).toEqual([
      'accountId',
      'keyEpoch',
      'keyGeneration',
      'payload',
      'proof',
      'protocolVersion',
    ])
    expect(Object.getOwnPropertySymbols(saved!)).toEqual([])
    const retry = { signed: saved }
    await sendSignedAccountOp('session/open', fields, options, retry)
    expect(requests[1]).toEqual(requests[0])
    expect(sign).toHaveBeenCalledOnce()
    await expect(
      sendSignedAccountOp(
        'session/open',
        { ticket: 'different' },
        options,
        retry
      )
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp(
        'session/open',
        fields,
        { ...options, committedProof: undefined },
        retry
      )
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp(
        'session/open',
        fields,
        {
          ...options,
          committedProof: {
            ...reference,
            keyGeneration: 8,
            assertCurrentCommitment,
            sign,
          },
        },
        retry
      )
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp(
        'session/open',
        fields,
        {
          ...options,
          committedProof: {
            ...reference,
            assertCurrentCommitment: vi.fn(),
            sign,
          },
        },
        retry
      )
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('session/open', fields, options, {
        signed: { payload: 'AA', signature: 'AA' },
      })
    ).rejects.toThrow()
    const forgedPayload = utf8(
      JSON.stringify({
        ticket: 'same',
        accountPub: options.key.publicKey,
        ts: 1000,
        nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
      })
    )
    const forgedProof = await sign(
      accountProofContext('session/open', reference, forgedPayload)
    )
    await expect(
      sendSignedAccountOp('session/open', fields, options, {
        signed: {
          protocolVersion: 2,
          ...reference,
          payload: toB64u(forgedPayload),
          proof: forgedProof.signature,
        },
      })
    ).rejects.toThrow(TypeError)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('evicts old opens on signing failure and rejects malformed cached values', async () => {
    const { options, sign, fetchImpl } = await fixture()
    const fields = { ticket: 'cached' }
    let saved: SignedRequest | undefined
    await sendSignedAccountOp('session/open', fields, options, {
      onSigned: (value) => {
        saved = value
      },
    })
    sign.mockRejectedValueOnce(
      new CommittedAccountSignerError('stale_account_root', 'Root changed')
    )
    await expect(
      sendSignedAccountOp('session/open', fields, options)
    ).rejects.toMatchObject({ code: 'stale_account_root' })
    for (const signed of [saved, false, null, 0, '']) {
      await expect(
        sendSignedAccountOp('session/open', fields, options, {
          signed: signed as SignedRequest,
        })
      ).rejects.toThrow(TypeError)
    }
    expect(sign).toHaveBeenCalledTimes(2)
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('matches the exact enumerable fields without reading descriptors twice', async () => {
    const { options, sign, fetchImpl } = await fixture()
    const fields = { ticket: 'shape' }
    const saved: SignedRequest[] = []
    await sendSignedAccountOp('session/open', fields, options, {
      onSigned: (value) => saved.push(value),
    })
    const malformed = Object.defineProperty(
      { ...saved[0], unexpected: 'extra' },
      'payload',
      { enumerable: false }
    )
    await expect(
      sendSignedAccountOp('session/open', fields, options, {
        signed: malformed,
      })
    ).rejects.toThrow(TypeError)
    const seen = new Set<PropertyKey>()
    const signed = new Proxy(saved[0], {
      getOwnPropertyDescriptor(target, field) {
        if (seen.has(field)) throw new Error('second descriptor read')
        seen.add(field)
        return Reflect.getOwnPropertyDescriptor(target, field)
      },
    })
    await sendSignedAccountOp('session/open', fields, options, { signed })
    expect(sign).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('retains at most 32 cached opens per signer', async () => {
    const { options, sign, fetchImpl } = await fixture()
    const saved: SignedRequest[] = []
    const fields = { ticket: 'bounded' }
    for (let i = 0; i < 33; i++) {
      await sendSignedAccountOp('session/open', fields, options, {
        onSigned: (value) => saved.push(value),
      })
    }
    await expect(
      sendSignedAccountOp('session/open', fields, options, { signed: saved[0] })
    ).rejects.toThrow(TypeError)
    await sendSignedAccountOp('session/open', fields, options, {
      signed: saved[1],
    })
    expect(sign).toHaveBeenCalledTimes(33)
    expect(fetchImpl).toHaveBeenCalledTimes(34)
  })

  it('rejects missing, async, non-void, and throwing commitment guards with sanitized failures', async () => {
    const { options, fetchImpl, sign } = await fixture()
    const secret = 'TOP_SECRET_GUARD_DETAIL_9911'
    await expect(
      sendSignedAccountOp(
        'session/open',
        {},
        {
          ...options,
          committedProof: { ...reference, sign } as never,
        }
      )
    ).rejects.toThrow(TypeError)

    for (const badGuard of [
      async () => undefined,
      () => Promise.reject(new Error(secret)) as unknown as void,
      () => ({ then: () => undefined }) as unknown as void,
      () => true as unknown as void,
    ]) {
      await expect(
        sendSignedAccountOp(
          'session/open',
          {},
          {
            ...options,
            committedProof: {
              ...reference,
              assertCurrentCommitment: badGuard,
              sign,
            },
          }
        )
      ).rejects.toThrow(TypeError)
    }

    try {
      await sendSignedAccountOp(
        'session/open',
        {},
        {
          ...options,
          committedProof: {
            ...reference,
            assertCurrentCommitment: () => {
              throw new Error(`guard leaked ${secret}`)
            },
            sign,
          },
        }
      )
      throw new Error('Expected failure')
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError)
      const err = error as Error
      expect(err.cause).toBeUndefined()
      expect(err.message).not.toContain(secret)
      expect(String(err.stack ?? '')).not.toContain(secret)
    }
    expect(sign).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not expose messages or attached data from guard errors', async () => {
    const { options, assertCurrentCommitment, fetchImpl } = await fixture()
    const secret = 'synthetic-guard-detail'
    for (const thrown of [
      Object.assign(
        new HttpError('client', 400, 'stale', null, secret, {
          serverTime: 1000,
        }),
        {
          name: 'CommittedAccountSignerError',
          code: 'stale_commitment',
        }
      ),
      Object.assign(new Error(secret), {
        name: 'CommittedAccountSignerError',
        code: 'stale_commitment',
      }),
      Object.assign(
        new CommittedAccountSignerError('stale_commitment', secret),
        { detail: secret }
      ),
    ]) {
      assertCurrentCommitment.mockImplementationOnce(() => {
        throw thrown
      })
      const failure = await sendSignedAccountOp(
        'session/open',
        {},
        options
      ).catch((error) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure).not.toBe(thrown)
      expect(failure.stack).not.toContain(secret)
      expect(JSON.stringify(failure)).not.toContain(secret)
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('captures the transport before the last commitment check', async () => {
    const { options, assertCurrentCommitment, fetchImpl } = await fixture()
    const order: string[] = []
    Object.defineProperty(options, 'fetchImpl', {
      get() {
        order.push('resolve')
        return fetchImpl
      },
    })
    assertCurrentCommitment.mockImplementation(() => {
      order.push('guard')
    })
    fetchImpl.mockImplementationOnce(async () => {
      order.push('fetch')
      return Response.json({ ok: true })
    })
    await sendSignedAccountOp('session/open', { ticket: 'transport' }, options)
    expect(order.slice(-2)).toEqual(['guard', 'fetch'])
    expect(order.filter((step) => step === 'resolve')).toHaveLength(1)
  })

  it('revalidates synchronously after onSigned, on clock-skew retry, and before every idempotent fetch', async () => {
    const { options, fetchImpl, sign, assertCurrentCommitment, requests } =
      await fixture()
    let live = true
    const events: string[] = []
    assertCurrentCommitment.mockImplementation(() => {
      events.push('guard')
      if (!live) throw new Error('revoked-secret-token')
    })

    let leakedSaved: SignedRequest | undefined
    await expect(
      sendSignedAccountOp(
        'session/open',
        { ticket: 'after-on-signed' },
        options,
        {
          onSigned: (signed) => {
            events.push('onSigned')
            leakedSaved = signed
            live = false
          },
        }
      )
    ).rejects.toThrow(TypeError)
    expect(events.slice(-2)).toEqual(['onSigned', 'guard'])
    expect(fetchImpl).not.toHaveBeenCalled()
    live = true
    await expect(
      sendSignedAccountOp(
        'session/open',
        { ticket: 'after-on-signed' },
        options,
        { signed: leakedSaved }
      )
    ).rejects.toThrow(TypeError)
    expect(fetchImpl).not.toHaveBeenCalled()

    events.length = 0
    fetchImpl.mockImplementationOnce(async (_url, init) => {
      events.push('fetch')
      requests.push(JSON.parse(String(init?.body)))
      return Response.json({ ok: true })
    })
    await sendSignedAccountOp(
      'session/open',
      { ticket: 'first-order' },
      options
    )
    expect(events.slice(-2)).toEqual(['guard', 'fetch'])
    requests.length = 0
    fetchImpl.mockClear()

    vi.useFakeTimers()
    try {
      fetchImpl.mockImplementationOnce(async (_url, init) => {
        events.push('fetch')
        requests.push(JSON.parse(String(init?.body)))
        return new Response(JSON.stringify({ ok: false }), {
          status: 503,
          headers: { 'retry-after': '1' },
        })
      })
      const pendingRevoked = sendSignedAccountOp(
        'session/open',
        { ticket: 'backoff-revoke' },
        options,
        { idempotent: true }
      )
      const handled = pendingRevoked.catch((error: unknown) => error)
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
      live = false
      await vi.advanceTimersByTimeAsync(1000)
      const err = await handled
      expect(err).toBeInstanceOf(TypeError)
      expect((err as Error).message).not.toContain('revoked-secret-token')
      expect(fetchImpl).toHaveBeenCalledTimes(1)

      live = true
      events.length = 0
      requests.length = 0
      fetchImpl.mockClear()
      fetchImpl.mockImplementationOnce(async (_url, init) => {
        events.push('fetch-1')
        requests.push(JSON.parse(String(init?.body)))
        return new Response(JSON.stringify({ ok: false }), {
          status: 503,
          headers: { 'retry-after': '1' },
        })
      })
      fetchImpl.mockImplementationOnce(async (_url, init) => {
        events.push('fetch-2')
        requests.push(JSON.parse(String(init?.body)))
        return Response.json({ ok: true })
      })
      const pendingOk = sendSignedAccountOp(
        'session/open',
        { ticket: 'backoff-live' },
        options,
        { idempotent: true }
      )
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
      await vi.advanceTimersByTimeAsync(1000)
      await pendingOk
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      expect(requests[1]).toEqual(requests[0])
      expect(events.slice(-4)).toEqual(['guard', 'fetch-1', 'guard', 'fetch-2'])

      fetchImpl.mockClear()
      sign.mockClear()
      fetchImpl.mockImplementationOnce(async () =>
        Response.json(
          { ok: false, code: 'stale', error: 'stale', serverTime: 9000 },
          { status: 401 }
        )
      )
      await expect(
        sendSignedAccountOp(
          'session/open',
          { ticket: 'skew-revoke' },
          options,
          {
            onSigned: () => {
              if (sign.mock.calls.length === 2) live = false
            },
          }
        )
      ).rejects.toThrow(TypeError)
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects ambiguous or unsupported operations before signing or sending', async () => {
    const { options, fetchImpl, sign } = await fixture()
    await expect(
      sendSignedAccountOp('account/rekey', {}, options)
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('web/signup', {}, options)
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('session/open', { accountId: 'other' }, options)
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('passkey/wrap', { keyEpoch: 3 }, options)
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp(
        'session/open',
        {},
        { ...options, committedProof: null as never }
      )
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('session/open', {}, options, { cosign: [] })
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('session/open', {}, options, {
        body: { requested: true },
      })
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('sync/request', {}, options, {
        body: { requested: false },
      })
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp(
        'session/open',
        {},
        { ...options, now: () => Infinity }
      )
    ).rejects.toThrow()
    expect(sign).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
