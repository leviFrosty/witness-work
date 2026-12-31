import interopVectors from '@shared/pq/interopVectors.json'
import {
  decodeStrictBase64Url,
  encodeProofSigningInput,
  type PqProofContext,
} from '@shared/pq/proofs'
import {
  ACCOUNT_PROOF_PROVIDER_SIZES,
  classifyAccountProofProviderError,
  getAccountProofProvider,
} from '@/lib/serverAccount/accountProofProvider'

const fromHex = (hex: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.byteLength; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.byteLength === b.byteLength && a.every((v, i) => v === b[i])

const flip0 = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  if (copy.byteLength > 0) copy[0] ^= 0x01
  return copy
}

export async function runAccountProofProviderVerification() {
  const [first, second] = await Promise.all([
    getAccountProofProvider(),
    getAccountProofProvider(),
  ])
  if (!first) {
    return {
      available: false as const,
      cachedSame: second === null,
    }
  }
  const cachedSame = first === second
  const frozen = Object.isFrozen(first)

  if (first.kind === 'native') {
    const vectorResults = []
    for (const vector of interopVectors.vectors) {
      const seed = fromHex(vector.seedHex)
      const seedBefore = new Uint8Array(seed)
      const signingInput = encodeProofSigningInput({
        operation: vector.context.operation,
        subjectId: vector.context.subjectId,
        ...(vector.context.peerId ? { peerId: vector.context.peerId } : {}),
        keyEpoch: vector.context.keyEpoch,
        keyGeneration: vector.context.keyGeneration,
        payloadBytes: fromHex(vector.context.payloadHex),
      })
      const expectedPk = decodeStrictBase64Url(
        vector.expectedPublicKey,
        ACCOUNT_PROOF_PROVIDER_SIZES.publicKeyBytes
      )!
      const knownSig = decodeStrictBase64Url(
        vector.proof.signature,
        ACCOUNT_PROOF_PROVIDER_SIZES.signatureBytes
      )!

      const pk = await first.publicKey(seed)
      const pkMatches = sameBytes(pk, expectedPk)
      const knownOk = await first.verify(pk, signingInput, knownSig)
      const tamperedInputOk = await first.verify(
        pk,
        flip0(signingInput),
        knownSig
      )
      const tamperedSigOk = await first.verify(
        pk,
        signingInput,
        flip0(knownSig)
      )
      const freshSig = await first.sign(seed, signingInput)
      const freshOk = await first.verify(pk, signingInput, freshSig)
      const freshTamperedOk = await first.verify(
        pk,
        flip0(signingInput),
        freshSig
      )
      const seedUntouched = sameBytes(seed, seedBefore)
      vectorResults.push({
        name: vector.name,
        pkMatches,
        knownOk,
        tamperedInputOk,
        tamperedSigOk,
        freshSigBytes: freshSig.byteLength,
        freshOk,
        freshTamperedOk,
        seedUntouched,
      })
    }

    let badSeedCode: string | null = null
    try {
      await first.publicKey(new Uint8Array(31))
    } catch (e) {
      badSeedCode = classifyAccountProofProviderError(e)
    }

    let oversizedCode: string | null = null
    try {
      await first.sign(
        new Uint8Array(32),
        new Uint8Array(ACCOUNT_PROOF_PROVIDER_SIZES.maxSigningInputBytes + 1)
      )
    } catch (e) {
      oversizedCode = classifyAccountProofProviderError(e)
    }

    return {
      available: true as const,
      kind: first.kind,
      provider: first.provider,
      algorithm: first.algorithm,
      context: first.context,
      cachedSame,
      frozen,
      badSeedCode,
      oversizedCode,
      vectorResults,
    }
  }

  const vectorResults = []
  for (const vector of interopVectors.vectors) {
    const seed = fromHex(vector.seedHex)
    const seedBefore = new Uint8Array(seed)
    const context: PqProofContext = {
      operation: vector.context.operation,
      subjectId: vector.context.subjectId,
      ...(vector.context.peerId ? { peerId: vector.context.peerId } : {}),
      keyEpoch: vector.context.keyEpoch,
      keyGeneration: vector.context.keyGeneration,
      payloadBytes: fromHex(vector.context.payloadHex),
    }
    const wrongContext: PqProofContext = {
      ...context,
      keyGeneration:
        context.keyGeneration === 0 ? 1 : context.keyGeneration - 1,
    }

    const keypair = await first.deriveKeypair(seed)
    const knownResult = await first.verifyProof(
      vector.proof,
      context,
      vector.expectedPublicKey
    )
    const wrongCtxResult = await first.verifyProof(
      vector.proof,
      wrongContext,
      vector.expectedPublicKey
    )
    const freshProof = await first.signProof(context, {
      publicKey: keypair.publicKey,
      privateKey: keypair.privateKey,
    })
    const freshResult = await first.verifyProof(
      freshProof,
      context,
      vector.expectedPublicKey
    )
    const freshWrongCtx = await first.verifyProof(
      freshProof,
      wrongContext,
      vector.expectedPublicKey
    )
    const seedUntouched = sameBytes(seed, seedBefore)
    vectorResults.push({
      name: vector.name,
      pkMatches: keypair.publicKey === vector.expectedPublicKey,
      nonExtractable: keypair.privateKey.extractable === false,
      knownOk: knownResult.ok,
      wrongCtxOk: wrongCtxResult.ok,
      freshOk: freshResult.ok,
      freshWrongCtxOk: freshWrongCtx.ok,
      seedUntouched,
    })
  }

  let badSeedCode: string | null = null
  try {
    await first.deriveKeypair(new Uint8Array(31))
  } catch (e) {
    badSeedCode = classifyAccountProofProviderError(e)
  }

  let oversizedCode: string | null = null
  try {
    await first.signProof(
      {
        operation: 'account/register',
        subjectId: 'acct_test',
        keyEpoch: 0,
        keyGeneration: 0,
        payloadBytes: new Uint8Array(
          ACCOUNT_PROOF_PROVIDER_SIZES.maxPayloadBytes + 1
        ),
      },
      { seed: new Uint8Array(32) }
    )
  } catch (e) {
    oversizedCode = classifyAccountProofProviderError(e)
  }

  return {
    available: true as const,
    kind: first.kind,
    provider: first.provider,
    algorithm: first.algorithm,
    context: first.context,
    cachedSame,
    frozen,
    badSeedCode,
    oversizedCode,
    vectorResults,
  }
}
