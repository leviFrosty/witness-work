import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  decodeStrictBase64Url,
  derivePqKeypairFromSeed,
  encodeBase64Url,
  encodeProofSigningInput,
  signProof,
  verifyProof,
} from '../../shared/pq/proofs.ts'

const target = 'targets/notification-service'
const encoder = new TextEncoder()

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex')
}

function countingBytes(length, start) {
  return Uint8Array.from({ length }, (_, index) => (start + index) & 0xff)
}

test(
  'the Notification Service Extension opens, words, and verifies legacy and v2 PQ inbox/sync alerts across Swift and Node',
  { skip: process.platform !== 'darwin' },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ww-buddies-alerts-'))
    try {
      const executable = join(directory, 'buddies-alerts')
      const compile = spawnSync(
        'swiftc',
        [
          `${target}/BuddiesAlerts.swift`,
          `${target}/BuddiesAlertText.swift`,
          `${target}/BuddiesInboxFetch.swift`,
          'scripts/tests/buddies-alerts.swift',
          '-o',
          executable,
        ],
        { encoding: 'utf8' }
      )
      assert.equal(compile.status, 0, compile.stderr)

      const specs = [
        {
          name: 'sync-epoch-zero-gen-one',
          ownerSeed: countingBytes(32, 0x10),
          accountSeed: countingBytes(32, 0x90),
          inboxId: encodeBase64Url(countingBytes(16, 0x20)),
          accountId: encodeBase64Url(countingBytes(16, 0x30)),
          keyEpoch: 0,
          keyGeneration: 1,
          since: 0,
          ts: 1_790_000_000_000,
          nonce: countingBytes(16, 0x01),
        },
        {
          name: 'sync-mid-epoch-and-generation',
          ownerSeed: countingBytes(32, 0x40),
          accountSeed: countingBytes(32, 0xa0),
          inboxId: encodeBase64Url(countingBytes(16, 0x50)),
          accountId: encodeBase64Url(countingBytes(16, 0x60)),
          keyEpoch: 7,
          keyGeneration: 42,
          since: 128,
          ts: 1_790_000_123_456,
          nonce: countingBytes(16, 0x71),
        },
        {
          name: 'sync-max-safe-integers',
          ownerSeed: countingBytes(32, 0x80),
          accountSeed: countingBytes(32, 0xc0),
          inboxId: encodeBase64Url(countingBytes(16, 0x91)),
          accountId: encodeBase64Url(countingBytes(16, 0xa1)),
          keyEpoch: Number.MAX_SAFE_INTEGER,
          keyGeneration: Number.MAX_SAFE_INTEGER,
          since: 999_999,
          ts: 1_790_999_999_999,
          nonce: countingBytes(16, 0xe0),
        },
      ]

      const nodeVectors = []
      for (const spec of specs) {
        const ownerKeypair = await derivePqKeypairFromSeed(spec.ownerSeed)
        const accountKeypair = await derivePqKeypairFromSeed(spec.accountSeed)
        const payloadText = `{"inboxId":"${spec.inboxId}","since":${spec.since},"ts":${spec.ts},"nonce":"${encodeBase64Url(spec.nonce)}"}`
        const payloadBytes = encoder.encode(payloadText)
        const proofContext = {
          operation: 'buddies/inbox/sync',
          subjectId: spec.inboxId,
          peerId: spec.accountId,
          keyEpoch: spec.keyEpoch,
          keyGeneration: spec.keyGeneration,
          payloadBytes,
        }
        const signingInput = encodeProofSigningInput(proofContext)
        const signed = await signProof(proofContext, ownerKeypair)
        const wireJson = JSON.stringify({
          protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
          accountId: spec.accountId,
          keyEpoch: spec.keyEpoch,
          keyGeneration: spec.keyGeneration,
          payload: encodeBase64Url(payloadBytes),
          proof: signed.signature,
        })
        nodeVectors.push({
          name: spec.name,
          ownerSeedHex: bytesToHex(spec.ownerSeed),
          ownerPublicKey: ownerKeypair.publicKey,
          accountPublicKey: accountKeypair.publicKey,
          inboxId: spec.inboxId,
          accountId: spec.accountId,
          keyEpoch: spec.keyEpoch,
          keyGeneration: spec.keyGeneration,
          since: spec.since,
          ts: spec.ts,
          nonceHex: bytesToHex(spec.nonce),
          payloadHex: bytesToHex(payloadBytes),
          signingInputHex: bytesToHex(signingInput),
          wireJson,
        })
      }

      const nodeVectorsPath = join(directory, 'node-sync-vectors.json')
      writeFileSync(nodeVectorsPath, JSON.stringify({ vectors: nodeVectors }))

      const result = spawnSync(
        executable,
        [
          'src/features/buddies/lib/testing/cryptoVectors.json',
          'src/features/buddies/lib/testing/alertVectors.json',
          'src/locales/en-US.json',
          'shared/pq/interopVectors.json',
          nodeVectorsPath,
        ],
        { encoding: 'utf8' }
      )
      assert.equal(result.status, 0, result.stderr + result.stdout)

      const emitted = JSON.parse(result.stdout)
      assert.equal(emitted.vectors.length, nodeVectors.length)

      for (let i = 0; i < nodeVectors.length; i++) {
        const expected = nodeVectors[i]
        const swiftOut = emitted.vectors[i]
        assert.equal(swiftOut.name, expected.name)
        assert.equal(swiftOut.ownerPublicKey, expected.ownerPublicKey)
        assert.equal(swiftOut.payloadHex, expected.payloadHex)
        assert.equal(swiftOut.signingInputHex, expected.signingInputHex)

        const wire = JSON.parse(swiftOut.wireJson)
        assert.deepEqual(Object.keys(wire).sort(), [
          'accountId',
          'keyEpoch',
          'keyGeneration',
          'payload',
          'proof',
          'protocolVersion',
        ])
        assert.equal(wire.protocolVersion, PQ_PROOF_PROTOCOL_VERSION)
        assert.equal(wire.accountId, expected.accountId)
        assert.equal(wire.keyEpoch, expected.keyEpoch)
        assert.equal(wire.keyGeneration, expected.keyGeneration)
        assert.equal(wire.proof.length, PQ_PROOF_SIZES.signatureB64uLength)

        const decodedPayload = decodeStrictBase64Url(wire.payload)
        assert.ok(decodedPayload !== null)
        assert.equal(bytesToHex(decodedPayload), expected.payloadHex)

        const context = {
          operation: 'buddies/inbox/sync',
          subjectId: expected.inboxId,
          peerId: expected.accountId,
          keyEpoch: expected.keyEpoch,
          keyGeneration: expected.keyGeneration,
          payloadBytes: decodedPayload,
        }
        assert.equal(
          bytesToHex(encodeProofSigningInput(context)),
          expected.signingInputHex
        )

        const verified = await verifyProof(
          {
            protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
            publicKey: expected.ownerPublicKey,
            signature: wire.proof,
          },
          context,
          expected.ownerPublicKey
        )
        assert.deepEqual(verified, {
          ok: true,
          protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
          publicKey: expected.ownerPublicKey,
        })

        const wrongKeyVerified = await verifyProof(
          {
            protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
            publicKey: expected.accountPublicKey,
            signature: wire.proof,
          },
          context,
          expected.accountPublicKey
        )
        assert.equal(wrongKeyVerified.ok, false)

        const sigBytes = decodeStrictBase64Url(
          wire.proof,
          PQ_PROOF_SIZES.signatureBytes
        )
        assert.ok(sigBytes !== null)
        sigBytes[0] ^= 0x01
        const tamperedVerified = await verifyProof(
          {
            protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
            publicKey: expected.ownerPublicKey,
            signature: encodeBase64Url(sigBytes),
          },
          context,
          expected.ownerPublicKey
        )
        assert.equal(tamperedVerified.ok, false)

        const mutatedEpochVerified = await verifyProof(
          {
            protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
            publicKey: expected.ownerPublicKey,
            signature: wire.proof,
          },
          {
            ...context,
            keyEpoch: expected.keyEpoch === 0 ? 1 : expected.keyEpoch - 1,
          },
          expected.ownerPublicKey
        )
        assert.equal(mutatedEpochVerified.ok, false)
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
