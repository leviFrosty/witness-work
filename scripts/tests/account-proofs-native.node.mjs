import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { verifyProof } from '../../shared/pq/proofs.ts'

const DEFAULT_FIXTURE = 'shared/pq/interopVectors.json'

test(
  'Apple CryptoKit ML-DSA-65 native proof primitives pass synthetic and bidirectional interop checks',
  { skip: process.platform !== 'darwin' },
  async () => {
    const fixturePath = process.env.WW_PQ_INTEROP_VECTORS || DEFAULT_FIXTURE
    assert.ok(
      existsSync(fixturePath),
      `Missing ML-DSA-65 interop vectors fixture: ${fixturePath}`
    )

    const suite = JSON.parse(readFileSync(fixturePath, 'utf8'))
    assert.ok(
      Array.isArray(suite.vectors) && suite.vectors.length >= 3,
      `Expected at least 3 interop vectors in ${fixturePath}`
    )

    const directory = mkdtempSync(join(tmpdir(), 'ww-account-proofs-'))
    try {
      const executable = join(directory, 'account-proofs')
      const compile = spawnSync(
        'swiftc',
        [
          'modules/account-proofs/ios/AccountProofsCrypto.swift',
          'scripts/tests/account-proofs.swift',
          '-o',
          executable,
        ],
        { encoding: 'utf8' }
      )
      assert.equal(compile.status, 0, compile.stderr)

      const result = spawnSync(executable, ['--emit-signatures', fixturePath], {
        encoding: 'utf8',
      })
      assert.equal(result.status, 0, result.stderr + result.stdout)

      const emitted = JSON.parse(result.stdout)
      assert.equal(emitted.vectors.length, suite.vectors.length)

      for (let i = 0; i < suite.vectors.length; i++) {
        const vector = suite.vectors[i]
        const nativeOut = emitted.vectors[i]
        assert.equal(nativeOut.name, vector.name)
        assert.equal(nativeOut.publicKey, vector.expectedPublicKey)

        const context = {
          ...vector.context,
          payloadBytes: new Uint8Array(
            Buffer.from(vector.context.payloadHex, 'hex')
          ),
        }
        const verified = await verifyProof(
          {
            protocolVersion: suite.protocolVersion,
            publicKey: nativeOut.publicKey,
            signature: nativeOut.signature,
          },
          context,
          vector.expectedPublicKey
        )
        assert.equal(
          verified.ok,
          true,
          `WebCrypto failed to verify Apple CryptoKit signature for ${vector.name}`
        )
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
