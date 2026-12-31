import { describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_PROOF_MAX_PAYLOAD_BYTES,
  accountProofContext,
  signAccountEnvelope,
  type AccountProofOperation,
} from './accountEnvelope'
import { encodeBase64Url, signProof, verifyProof, type PqProof } from './proofs'

const reference = {
  accountId: encodeBase64Url(new Uint8Array(16).fill(4)),
  keyEpoch: 0,
  keyGeneration: 3,
}
const payload = new Uint8Array([123, 125])

describe('account proof wire format', () => {
  it('takes a snapshot before signing and omits the stored public key', async () => {
    const ref = { ...reference }
    const bytes = payload.slice()
    let signed: PqProof | undefined
    const pending = signAccountEnvelope(
      'session/open',
      ref,
      bytes,
      async (ctx) => {
        await Promise.resolve()
        signed = await signProof(ctx, { seed: new Uint8Array(32).fill(1) })
        return signed
      }
    )
    ref.keyGeneration++
    ref.keyEpoch++
    ref.accountId = ''
    bytes.fill(0)
    const body = await pending
    expect(body).toEqual({
      protocolVersion: 2,
      ...reference,
      proof: signed?.signature,
      payload: 'e30',
    })
    expect(signed).toBeDefined()
    expect(
      await verifyProof(
        signed,
        {
          operation: 'accounts/session/open',
          subjectId: reference.accountId,
          keyEpoch: 0,
          keyGeneration: 3,
          payloadBytes: payload,
        },
        signed!.publicKey
      )
    ).toMatchObject({ ok: true })
  })

  it('rejects invalid reference or payload before requesting a signature', async () => {
    const sign = vi.fn()
    for (const change of [
      { keyEpoch: -1 },
      { keyEpoch: 0.5 },
      { keyGeneration: 0 },
      { keyGeneration: 2 ** 53 },
      { accountId: 'A'.repeat(21) + 'B' },
    ]) {
      await expect(
        signAccountEnvelope(
          'session/open',
          { ...reference, ...change },
          payload,
          sign
        )
      ).rejects.toThrow()
    }
    for (const bytes of [
      new Uint8Array(),
      new Uint8Array(ACCOUNT_PROOF_MAX_PAYLOAD_BYTES + 1),
    ]) {
      await expect(
        signAccountEnvelope('account/delete', reference, bytes, sign)
      ).rejects.toThrow()
    }
    expect(() =>
      accountProofContext(
        'account/rekey' as AccountProofOperation,
        reference,
        payload
      )
    ).toThrow()
    expect(sign).not.toHaveBeenCalled()
  })

  it('stops on a missing, malformed or unavailable provider result', async () => {
    const sign = vi
      .fn()
      .mockResolvedValueOnce({ protocolVersion: 1 })
      .mockResolvedValueOnce({
        protocolVersion: 2,
        signature: 'x',
        publicKey: 'bad',
      })
      .mockRejectedValueOnce(new Error('unavailable'))
    for (const error of [
      'Invalid account proof',
      'Invalid account proof',
      'unavailable',
    ]) {
      await expect(
        signAccountEnvelope('account/delete', reference, payload, sign)
      ).rejects.toThrow(error)
    }
    expect(sign).toHaveBeenCalledTimes(3)
  })
})
