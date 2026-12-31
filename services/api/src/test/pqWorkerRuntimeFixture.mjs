/**
 * Test-only isolated Worker entrypoint for verifying local `workerd`
 * `webcrypto_modern_algorithms` ML-DSA-65 support via Wrangler's local API.
 *
 * Excluded from `tsconfig.json` and never imported by `src/index.ts` or
 * `src/app.ts`, so no test route is ever exposed in the API or deployed.
 */

import { verifyAccountEnvelope } from '../pq/accountEnvelope'

const fromBase64 = (value) =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

const toBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

const expectRejectErrorName = async (operation) => {
  try {
    await operation()
    return null
  } catch (error) {
    return error && typeof error === 'object' && 'name' in error
      ? String(error.name)
      : String(error)
  }
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405 })
    }

    const url = new URL(request.url)
    const body = await request.json()

    if (url.pathname === '/verify-account') {
      // Test-only dependency injection. Production loads the key from D1.
      const result = await verifyAccountEnvelope(
        'session/open', body.envelope, async () => body.stored
      )
      return Response.json({ ok: result.ok })
    }

    if (url.pathname === '/verify-node-signature') {
      const rawPublic = fromBase64(body.rawPublic)
      const otherRawPublic = fromBase64(body.otherRawPublic)
      const message = fromBase64(body.message)
      const context = fromBase64(body.context)
      const wrongContext = fromBase64(body.wrongContext)
      const signature = fromBase64(body.signature)

      const publicKey = await crypto.subtle.importKey(
        'raw-public',
        rawPublic,
        'ML-DSA-65',
        true,
        ['verify']
      )
      const otherPublicKey = await crypto.subtle.importKey(
        'raw-public',
        otherRawPublic,
        'ML-DSA-65',
        true,
        ['verify']
      )
      const exportedRawPublic = new Uint8Array(
        await crypto.subtle.exportKey('raw-public', publicKey)
      )

      const tamperedMessage = new Uint8Array(message)
      tamperedMessage[0] ^= 0xff
      const tamperedSignature = new Uint8Array(signature)
      tamperedSignature[0] ^= 0xff

      return Response.json({
        supportsSign:
          typeof SubtleCrypto?.supports === 'function'
            ? SubtleCrypto.supports('sign', 'ML-DSA-65')
            : false,
        supportsVerify:
          typeof SubtleCrypto?.supports === 'function'
            ? SubtleCrypto.supports('verify', 'ML-DSA-65')
            : false,
        hasGetPublicKey: typeof crypto.subtle.getPublicKey === 'function',
        exportedRawPublic: toBase64(exportedRawPublic),
        exportedRawPublicLength: exportedRawPublic.length,
        valid: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context },
          publicKey,
          signature,
          message
        ),
        wrongContext: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context: wrongContext },
          publicKey,
          signature,
          message
        ),
        omittedContext: await crypto.subtle.verify(
          { name: 'ML-DSA-65' },
          publicKey,
          signature,
          message
        ),
        emptyContext: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context: new Uint8Array(0) },
          publicKey,
          signature,
          message
        ),
        tamperedMessage: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context },
          publicKey,
          signature,
          tamperedMessage
        ),
        tamperedSignature: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context },
          publicKey,
          tamperedSignature,
          message
        ),
        wrongPublicKey: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context },
          otherPublicKey,
          signature,
          message
        ),
      })
    }

    if (url.pathname === '/seed-nonextractable') {
      const seed = fromBase64(body.seed)
      const message = fromBase64(body.message)
      const context = fromBase64(body.context)
      const wrongContext = fromBase64(body.wrongContext)

      const privateKey = await crypto.subtle.importKey(
        'raw-seed',
        seed,
        'ML-DSA-65',
        false,
        ['sign']
      )

      const exportSeedError = await expectRejectErrorName(() =>
        crypto.subtle.exportKey('raw-seed', privateKey)
      )
      const exportPkcs8Error = await expectRejectErrorName(() =>
        crypto.subtle.exportKey('pkcs8', privateKey)
      )

      const publicKey = await crypto.subtle.getPublicKey(privateKey, ['verify'])
      const derivedRawPublic = new Uint8Array(
        await crypto.subtle.exportKey('raw-public', publicKey)
      )
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ML-DSA-65', context },
          privateKey,
          message
        )
      )

      return Response.json({
        privateKeyType: privateKey.type,
        privateKeyExtractable: privateKey.extractable,
        exportSeedError,
        exportPkcs8Error,
        publicKeyType: publicKey.type,
        publicKeyExtractable: publicKey.extractable,
        derivedRawPublic: toBase64(derivedRawPublic),
        derivedRawPublicLength: derivedRawPublic.length,
        signature: toBase64(signature),
        signatureLength: signature.length,
        selfVerifyValid: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context },
          publicKey,
          signature,
          message
        ),
        selfVerifyWrongContext: await crypto.subtle.verify(
          { name: 'ML-DSA-65', context: wrongContext },
          publicKey,
          signature,
          message
        ),
      })
    }

    return new Response('not found', { status: 404 })
  },
}
