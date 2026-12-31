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
import { fromB64u, fromUtf8 } from '@/lib/bytes'
import {
  sendSignedAccountOp,
  sendBearerSignedAccountOp,
  type SignedAccountOptions,
  type SignedRequest,
} from '@/lib/serverAccount/client'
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
    committedProof: { ...reference, sign },
  }
  return { options, fetchImpl, sign, requests, pq }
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

  it('retains the exact signed web open and refuses cross-generation, cross-ticket or cross-version retries', async () => {
    const { options, requests, sign, fetchImpl } = await fixture()
    let saved: SignedRequest | undefined
    const fields = { ticket: 'same' }
    await sendSignedAccountOp('session/open', fields, options, {
      onSigned: (value) => {
        saved = value
      },
    })
    expect(saved).toBeDefined()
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
          committedProof: { ...reference, keyGeneration: 8, sign },
        },
        retry
      )
    ).rejects.toThrow()
    await expect(
      sendSignedAccountOp('session/open', fields, options, {
        signed: { payload: 'AA', signature: 'AA' },
      })
    ).rejects.toThrow()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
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
