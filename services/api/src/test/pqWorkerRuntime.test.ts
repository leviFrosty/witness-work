import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { signAccountEnvelope } from '@shared/pq/accountEnvelope'
import { derivePqKeypairFromSeed, encodeBase64Url, signProof } from '@shared/pq/proofs'
import { unstable_readConfig, unstable_startWorker } from 'wrangler'

const WRANGLER_CONFIG = fileURLToPath(
  new URL('../../wrangler.toml', import.meta.url)
)
const FIXTURE_ENTRYPOINT = fileURLToPath(
  new URL('./pqWorkerRuntimeFixture.mjs', import.meta.url)
)

/**
 * SPKI DER prefix for ML-DSA-65 (OID 2.16.840.1.101.3.4.3.18) followed by the
 * 1952-byte FIPS 204 public key BIT STRING payload.
 */
const ML_DSA_65_SPKI_PREFIX = Buffer.from(
  '308207b2300b0609608648016503040312038207a100',
  'hex'
)
const ML_DSA_65_RAW_PUBLIC_BYTES = 1952
const ML_DSA_65_SIGNATURE_BYTES = 3309

/**
 * PKCS#8 OneAsymmetricKey prefix wrapping a 32-byte ML-DSA-65 seed (`[0] OCTET
 * STRING (SIZE(32))`, OID 2.16.840.1.101.3.4.3.18).
 */
const ML_DSA_65_PKCS8_SEED_PREFIX = Buffer.from(
  '3034020100300b060960864801650304031204228020',
  'hex'
)

const exportRawPublicKey = (publicKey: KeyObject): Buffer => {
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  expect(spki.subarray(0, ML_DSA_65_SPKI_PREFIX.length)).toEqual(
    ML_DSA_65_SPKI_PREFIX
  )
  const raw = spki.subarray(ML_DSA_65_SPKI_PREFIX.length)
  expect(raw.length).toBe(ML_DSA_65_RAW_PUBLIC_BYTES)
  return raw
}

describe('Worker runtime webcrypto_modern_algorithms config', () => {
  it('preserves compatibility_date and enables webcrypto_modern_algorithms across all environments', () => {
    for (const env of [undefined, 'beta', 'dev']) {
      const config = unstable_readConfig(
        { config: WRANGLER_CONFIG, env },
        { hideWarnings: true }
      )
      expect(config.compatibility_date, env ?? 'production').toBe('2024-11-27')
      expect(config.compatibility_flags, env ?? 'production').toEqual([
        'nodejs_compat',
        'enable_request_signal',
        'webcrypto_modern_algorithms',
      ])
    }
  })
})

describe('local workerd ML-DSA-65 interoperability', () => {
  let worker: Awaited<ReturnType<typeof unstable_startWorker>> | undefined
  let tempDir: string | undefined

  beforeAll(async () => {
    const config = unstable_readConfig(
      { config: WRANGLER_CONFIG },
      { hideWarnings: true }
    )
    tempDir = mkdtempSync(join(tmpdir(), 'ww-pq-worker-runtime-'))
    const isolatedConfigPath = join(tempDir, 'wrangler.json')
    writeFileSync(
      isolatedConfigPath,
      JSON.stringify({
        name: 'pq-worker-runtime-test',
        main: FIXTURE_ENTRYPOINT,
        compatibility_date: config.compatibility_date,
        compatibility_flags: config.compatibility_flags,
      })
    )
    worker = await unstable_startWorker({
      config: isolatedConfigPath,
      dev: {
        persist: false,
        inspector: false,
        liveReload: false,
        logLevel: 'error',
        server: { hostname: '127.0.0.1', port: 0 },
      },
    })
    await worker.ready
  }, 30_000)

  afterAll(async () => {
    try {
      await worker?.dispose()
    } finally {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true })
    }
  }, 30_000)

  it('checks a compact Node session proof in the real Worker verifier', async () => {
    const key = await derivePqKeypairFromSeed(new Uint8Array(32).fill(8))
    const ref = { accountId: encodeBase64Url(randomBytes(16)), keyEpoch: 0, keyGeneration: 3 }
    const stored = {
      accountId: ref.accountId, accountPub: encodeBase64Url(randomBytes(32)),
      keyEpoch: 0, generation: 3, publicKey: key.publicKey, minimumVersion: 2,
    }
    const bytes = new TextEncoder().encode(JSON.stringify({
      accountPub: stored.accountPub, nonce: encodeBase64Url(randomBytes(16)), ts: Date.now(),
    }))
    for (const op of ['session/open', 'account/delete'] as const) {
      const envelope = await signAccountEnvelope(op, ref, bytes, ctx => signProof(ctx, key))
      const response = await worker!.fetch('http://127.0.0.1/verify-account', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ envelope, stored }),
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: op === 'session/open' })
    }
  }, 15_000)

  it('verifies Node 24 OpenSSL ML-DSA-65 signatures with nonempty context and rejects mismatches', async () => {
    const signer = generateKeyPairSync('ml-dsa-65')
    const other = generateKeyPairSync('ml-dsa-65')
    const rawPublic = exportRawPublicKey(signer.publicKey)
    const otherRawPublic = exportRawPublicKey(other.publicKey)

    const message = Buffer.from('witnesswork:ml-dsa-65:interop-payload')
    const context = Buffer.from('witnesswork:pq-worker-runtime:v1')
    const wrongContext = Buffer.from('witnesswork:pq-worker-runtime:wrong')
    const signature = sign(null, message, { key: signer.privateKey, context })
    expect(signature.length).toBe(ML_DSA_65_SIGNATURE_BYTES)
    expect(verify(null, message, { key: signer.publicKey, context }, signature)).toBe(true)

    const response = await worker!.fetch(
      'http://127.0.0.1/verify-node-signature',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rawPublic: rawPublic.toString('base64'),
          otherRawPublic: otherRawPublic.toString('base64'),
          message: message.toString('base64'),
          context: context.toString('base64'),
          wrongContext: wrongContext.toString('base64'),
          signature: signature.toString('base64'),
        }),
      }
    )

    expect(response.status).toBe(200)
    const result = (await response.json()) as {
      supportsSign: boolean
      supportsVerify: boolean
      hasGetPublicKey: boolean
      exportedRawPublic: string
      exportedRawPublicLength: number
      valid: boolean
      wrongContext: boolean
      omittedContext: boolean
      emptyContext: boolean
      tamperedMessage: boolean
      tamperedSignature: boolean
      wrongPublicKey: boolean
    }

    expect(result.supportsSign).toBe(true)
    expect(result.supportsVerify).toBe(true)
    expect(result.hasGetPublicKey).toBe(true)
    expect(result.exportedRawPublicLength).toBe(ML_DSA_65_RAW_PUBLIC_BYTES)
    expect(result.exportedRawPublic).toBe(rawPublic.toString('base64'))
    expect(result.valid).toBe(true)
    expect(result.wrongContext).toBe(false)
    expect(result.omittedContext).toBe(false)
    expect(result.emptyContext).toBe(false)
    expect(result.tamperedMessage).toBe(false)
    expect(result.tamperedSignature).toBe(false)
    expect(result.wrongPublicKey).toBe(false)
  }, 15_000)

  it('supports non-extractable raw-seed import, getPublicKey, raw-public export, and Node 24 OpenSSL verification', async () => {
    const seed = randomBytes(32)
    const nodePrivateKey = createPrivateKey({
      key: Buffer.concat([ML_DSA_65_PKCS8_SEED_PREFIX, seed]),
      format: 'der',
      type: 'pkcs8',
    })
    const nodePublicKey = createPublicKey(nodePrivateKey)
    const expectedRawPublic = exportRawPublicKey(nodePublicKey)

    const message = Buffer.from('witnesswork:ml-dsa-65:seed-roundtrip')
    const context = Buffer.from('witnesswork:pq-worker-runtime:seed-v1')
    const wrongContext = Buffer.from('witnesswork:pq-worker-runtime:seed-wrong')

    const response = await worker!.fetch(
      'http://127.0.0.1/seed-nonextractable',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          seed: seed.toString('base64'),
          message: message.toString('base64'),
          context: context.toString('base64'),
          wrongContext: wrongContext.toString('base64'),
        }),
      }
    )

    expect(response.status).toBe(200)
    const result = (await response.json()) as {
      privateKeyType: string
      privateKeyExtractable: boolean
      exportSeedError: string | null
      exportPkcs8Error: string | null
      publicKeyType: string
      publicKeyExtractable: boolean
      derivedRawPublic: string
      derivedRawPublicLength: number
      signature: string
      signatureLength: number
      selfVerifyValid: boolean
      selfVerifyWrongContext: boolean
    }

    expect(result.privateKeyType).toBe('private')
    expect(result.privateKeyExtractable).toBe(false)
    expect(result.exportSeedError).toBe('InvalidAccessError')
    expect(result.exportPkcs8Error).toBe('InvalidAccessError')
    expect(result.publicKeyType).toBe('public')
    expect(result.publicKeyExtractable).toBe(true)
    expect(result.derivedRawPublicLength).toBe(ML_DSA_65_RAW_PUBLIC_BYTES)
    expect(result.derivedRawPublic).toBe(expectedRawPublic.toString('base64'))
    expect(result.signatureLength).toBe(ML_DSA_65_SIGNATURE_BYTES)
    expect(result.selfVerifyValid).toBe(true)
    expect(result.selfVerifyWrongContext).toBe(false)

    const workerSignature = Buffer.from(result.signature, 'base64')
    expect(
      verify(null, message, { key: nodePublicKey, context }, workerSignature)
    ).toBe(true)
    expect(
      verify(
        null,
        message,
        { key: nodePublicKey, context: wrongContext },
        workerSignature
      )
    ).toBe(false)
    expect(verify(null, message, nodePublicKey, workerSignature)).toBe(false)
  }, 15_000)
})
