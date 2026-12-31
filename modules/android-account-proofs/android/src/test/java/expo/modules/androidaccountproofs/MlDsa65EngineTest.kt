package expo.modules.androidaccountproofs

import java.security.Security
import java.util.Base64
import org.bouncycastle.crypto.params.MLDSAParameters
import org.bouncycastle.crypto.params.MLDSAPrivateKeyParameters
import org.bouncycastle.crypto.params.MLDSAPublicKeyParameters
import org.bouncycastle.crypto.params.ParametersWithContext
import org.bouncycastle.crypto.signers.MLDSASigner
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class MlDsa65EngineTest {
  private val engine = MlDsa65Engine()

  private data class InteropVector(
    val name: String,
    val seed: ByteArray,
    val signingInput: ByteArray,
    val expectedPublicKey: ByteArray,
    val frozenSignature: ByteArray,
  )

  private fun loadInteropVectors(): List<InteropVector> {
    val stream =
      javaClass.classLoader?.getResourceAsStream("interopVectors.json")
        ?: error("Missing canonical shared/pq/interopVectors.json test resource")
    val doc = JSONObject(stream.bufferedReader(Charsets.UTF_8).use { it.readText() })
    assertEquals("ML-DSA-65", doc.getString("algorithm"))
    assertEquals(MlDsa65Engine.FIXED_CONTEXT, doc.getString("mlDsaContext"))
    val array = doc.getJSONArray("vectors")
    assertEquals(3, array.length())
    val decoder = Base64.getUrlDecoder()
    return (0 until array.length()).map { index ->
      val item = array.getJSONObject(index)
      val proof = item.getJSONObject("proof")
      assertEquals(MlDsa65Engine.FIXED_CONTEXT, item.getString("mlDsaContext"))
      assertEquals(item.getString("expectedPublicKey"), proof.getString("publicKey"))
      InteropVector(
        name = item.getString("name"),
        seed = decodeHex(item.getString("seedHex")),
        signingInput = decodeHex(item.getString("signingInputHex")),
        expectedPublicKey = decoder.decode(item.getString("expectedPublicKey")),
        frozenSignature = decoder.decode(proof.getString("signature")),
      )
    }
  }

  private fun decodeHex(hex: String): ByteArray {
    assertEquals(0, hex.length % 2)
    return ByteArray(hex.length / 2) { i ->
      hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
    }
  }

  private fun signDirectlyWithContext(
    seed: ByteArray,
    message: ByteArray,
    context: ByteArray,
  ): ByteArray {
    val seedCopy = seed.copyOf()
    val privateKey = MLDSAPrivateKeyParameters(MLDSAParameters.ml_dsa_65, seedCopy)
    try {
      val signer = MLDSASigner()
      signer.init(true, ParametersWithContext(privateKey, context))
      signer.update(message, 0, message.size)
      return signer.generateSignature()
    } finally {
      privateKey.destroy()
      seedCopy.fill(0)
    }
  }

  private fun verifyDirectlyWithContext(
    publicKey: ByteArray,
    message: ByteArray,
    signature: ByteArray,
    context: ByteArray,
  ): Boolean {
    val pubParams = MLDSAPublicKeyParameters(MLDSAParameters.ml_dsa_65, publicKey)
    val signer = MLDSASigner()
    signer.init(false, ParametersWithContext(pubParams, context))
    signer.update(message, 0, message.size)
    return signer.verifySignature(signature)
  }

  private fun assertThrowsCode(
    expected: AndroidAccountProofsErrorCode,
    block: () -> Unit,
  ) {
    try {
      block()
      fail("Expected AndroidAccountProofsException($expected)")
    } catch (error: AndroidAccountProofsException) {
      assertEquals(expected, error.code)
      assertFalse(error.message.orEmpty().contains("secret", ignoreCase = true))
    }
  }

  @Test
  fun `provider is available and does not mutate global JCA providers`() {
    val providersBefore = Security.getProviders().map { it.name }
    assertTrue(engine.isAvailable())

    val vectors = loadInteropVectors()
    val first = vectors.first()
    val pk = engine.derivePublicKey(first.seed)
    val sig = engine.sign(first.seed, first.signingInput)
    assertTrue(engine.verify(pk, first.signingInput, sig))

    val providersAfter = Security.getProviders().map { it.name }
    assertEquals(providersBefore, providersAfter)
  }

  @Test
  fun `matches all canonical shared pq interop vectors`() {
    val vectors = loadInteropVectors()
    for (vector in vectors) {
      assertEquals(MlDsa65Engine.SEED_BYTES, vector.seed.size)
      assertEquals(MlDsa65Engine.PUBLIC_KEY_BYTES, vector.expectedPublicKey.size)
      assertEquals(MlDsa65Engine.SIGNATURE_BYTES, vector.frozenSignature.size)

      val derived = engine.derivePublicKey(vector.seed)
      assertArrayEquals("Derived public key mismatch for ${vector.name}", vector.expectedPublicKey, derived)
      assertArrayEquals("Deterministic derivation mismatch for ${vector.name}", derived, engine.derivePublicKey(vector.seed))

      assertTrue("Frozen signature failed verification for ${vector.name}", engine.verify(vector.expectedPublicKey, vector.signingInput, vector.frozenSignature))

      val freshSig1 = engine.sign(vector.seed, vector.signingInput)
      val freshSig2 = engine.sign(vector.seed, vector.signingInput)
      assertEquals(MlDsa65Engine.SIGNATURE_BYTES, freshSig1.size)
      assertEquals(MlDsa65Engine.SIGNATURE_BYTES, freshSig2.size)
      assertTrue("Fresh signature 1 failed verification for ${vector.name}", engine.verify(vector.expectedPublicKey, vector.signingInput, freshSig1))
      assertTrue("Fresh signature 2 failed verification for ${vector.name}", engine.verify(vector.expectedPublicKey, vector.signingInput, freshSig2))
      assertFalse("Hedged signing should produce distinct signatures for ${vector.name}", freshSig1.contentEquals(freshSig2))

      assertTrue(
        verifyDirectlyWithContext(
          vector.expectedPublicKey,
          vector.signingInput,
          freshSig1,
          MlDsa65Engine.FIXED_CONTEXT.toByteArray(Charsets.UTF_8),
        ),
      )
      assertFalse(
        verifyDirectlyWithContext(
          vector.expectedPublicKey,
          vector.signingInput,
          freshSig1,
          "witness-work/pq-proof/v1".toByteArray(Charsets.UTF_8),
        ),
      )
      assertFalse(
        verifyDirectlyWithContext(
          vector.expectedPublicKey,
          vector.signingInput,
          freshSig1,
          ByteArray(0),
        ),
      )
    }
  }

  @Test
  fun `rejects signatures produced with changed or empty FIPS 204 context`() {
    val vector = loadInteropVectors().first()
    val wrongContexts = listOf(
      ByteArray(0),
      "witness-work/pq-proof/v1".toByteArray(Charsets.UTF_8),
      "witness-work/pq-proof/v2 ".toByteArray(Charsets.UTF_8),
      "WITNESS-WORK/PQ-PROOF/V2".toByteArray(Charsets.UTF_8),
    )
    for (wrongContext in wrongContexts) {
      val wrongCtxSig = signDirectlyWithContext(vector.seed, vector.signingInput, wrongContext)
      assertEquals(MlDsa65Engine.SIGNATURE_BYTES, wrongCtxSig.size)
      assertTrue(verifyDirectlyWithContext(vector.expectedPublicKey, vector.signingInput, wrongCtxSig, wrongContext))
      assertFalse(engine.verify(vector.expectedPublicKey, vector.signingInput, wrongCtxSig))
    }
  }

  @Test
  fun `rejects mismatched keys, messages, and corrupted signatures`() {
    val vectors = loadInteropVectors()
    val first = vectors[0]
    val second = vectors[1]

    assertFalse(engine.verify(second.expectedPublicKey, first.signingInput, first.frozenSignature))
    assertFalse(engine.verify(first.expectedPublicKey, second.signingInput, first.frozenSignature))

    val flippedMessage = first.signingInput.copyOf().apply { this[0] = (this[0].toInt() xor 0x01).toByte() }
    assertFalse(engine.verify(first.expectedPublicKey, flippedMessage, first.frozenSignature))
    assertFalse(engine.verify(first.expectedPublicKey, first.signingInput + byteArrayOf(0), first.frozenSignature))
    assertFalse(engine.verify(first.expectedPublicKey, first.signingInput.copyOf(first.signingInput.size - 1), first.frozenSignature))

    val flippedKey = first.expectedPublicKey.copyOf().apply { this[100] = (this[100].toInt() xor 0x80).toByte() }
    assertFalse(engine.verify(flippedKey, first.signingInput, first.frozenSignature))

    for (index in listOf(0, MlDsa65Engine.SIGNATURE_BYTES / 2, MlDsa65Engine.SIGNATURE_BYTES - 1)) {
      val flippedSig = first.frozenSignature.copyOf().apply { this[index] = (this[index].toInt() xor 0x01).toByte() }
      assertFalse(engine.verify(first.expectedPublicKey, first.signingInput, flippedSig))
    }

    assertFalse(engine.verify(first.expectedPublicKey, first.signingInput, ByteArray(MlDsa65Engine.SIGNATURE_BYTES)))
    assertFalse(
      engine.verify(
        first.expectedPublicKey,
        first.signingInput,
        ByteArray(MlDsa65Engine.SIGNATURE_BYTES) { 0xFF.toByte() },
      ),
    )
  }

  @Test
  fun `enforces strict input size bounds and supports boundary messages`() {
    val vector = loadInteropVectors().first()

    for (badSeedSize in listOf(0, 1, 31, 33, 64)) {
      assertThrowsCode(AndroidAccountProofsErrorCode.INVALID_ARGUMENT) {
        engine.derivePublicKey(ByteArray(badSeedSize))
      }
      assertThrowsCode(AndroidAccountProofsErrorCode.INVALID_ARGUMENT) {
        engine.sign(ByteArray(badSeedSize), vector.signingInput)
      }
    }

    for (badPkSize in listOf(0, 32, 1951, 1953)) {
      assertThrowsCode(AndroidAccountProofsErrorCode.INVALID_ARGUMENT) {
        engine.verify(ByteArray(badPkSize), vector.signingInput, vector.frozenSignature)
      }
    }

    for (badSigSize in listOf(0, 64, 3308, 3310)) {
      assertThrowsCode(AndroidAccountProofsErrorCode.INVALID_ARGUMENT) {
        engine.verify(vector.expectedPublicKey, vector.signingInput, ByteArray(badSigSize))
      }
    }

    val oversizedMessage = ByteArray(MlDsa65Engine.MAX_MESSAGE_BYTES + 1)
    assertThrowsCode(AndroidAccountProofsErrorCode.INVALID_ARGUMENT) {
      engine.sign(vector.seed, oversizedMessage)
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.INVALID_ARGUMENT) {
      engine.verify(vector.expectedPublicKey, oversizedMessage, vector.frozenSignature)
    }

    val emptyMessage = ByteArray(0)
    val emptySig = engine.sign(vector.seed, emptyMessage)
    assertTrue(engine.verify(vector.expectedPublicKey, emptyMessage, emptySig))

    val maxMessage = ByteArray(MlDsa65Engine.MAX_MESSAGE_BYTES) { (it and 0xFF).toByte() }
    val maxSig = engine.sign(vector.seed, maxMessage)
    assertTrue(engine.verify(vector.expectedPublicKey, maxMessage, maxSig))
  }

  @Test
  fun `zeroizes internal seed copies after derivePublicKey and sign including failures`() {
    val realBackend = BouncyCastleMlDsa65Backend()
    val capturedSeeds = mutableListOf<ByteArray>()
    var shouldFail = false
    val spyBackend = object : MlDsa65Backend {
      override fun probeAvailable() = true
      override fun derivePublicKey(seed: ByteArray): ByteArray {
        capturedSeeds.add(seed)
        if (shouldFail) throw IllegalStateException("forced derive failure")
        return realBackend.derivePublicKey(seed)
      }
      override fun sign(seed: ByteArray, message: ByteArray, context: ByteArray): ByteArray {
        capturedSeeds.add(seed)
        if (shouldFail) throw IllegalStateException("forced sign failure")
        return realBackend.sign(seed, message, context)
      }
      override fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
        context: ByteArray,
      ) = realBackend.verify(publicKey, message, signature, context)
    }

    val spyEngine = MlDsa65Engine(spyBackend)
    val seed = ByteArray(MlDsa65Engine.SEED_BYTES) { (it + 1).toByte() }
    val expectedSeed = seed.copyOf()

    assertNotNull(spyEngine.derivePublicKey(seed))
    assertNotNull(spyEngine.sign(seed, byteArrayOf(1, 2, 3)))

    shouldFail = true
    assertThrowsCode(AndroidAccountProofsErrorCode.CRYPTO_FAILED) {
      spyEngine.derivePublicKey(seed)
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.CRYPTO_FAILED) {
      spyEngine.sign(seed, byteArrayOf(1, 2, 3))
    }

    assertEquals(4, capturedSeeds.size)
    assertArrayEquals(expectedSeed, seed)
    for (captured in capturedSeeds) {
      assertArrayEquals(ByteArray(MlDsa65Engine.SEED_BYTES), captured)
    }
  }

  @Test
  fun `fails closed when provider class is missing, unavailable, or backend returns malformed outputs`() {
    val seed = ByteArray(MlDsa65Engine.SEED_BYTES)
    val pk = ByteArray(MlDsa65Engine.PUBLIC_KEY_BYTES)
    val sig = ByteArray(MlDsa65Engine.SIGNATURE_BYTES)

    val missingClassEngine = MlDsa65Engine {
      throw NoClassDefFoundError("org/bouncycastle/crypto/signers/MLDSASigner")
    }
    assertFalse(missingClassEngine.isAvailable())
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      missingClassEngine.derivePublicKey(seed)
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      missingClassEngine.sign(seed, byteArrayOf(1))
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      missingClassEngine.verify(pk, byteArrayOf(1), sig)
    }

    val unavailableBackend = object : MlDsa65Backend {
      override fun probeAvailable() = false
      override fun derivePublicKey(seed: ByteArray) = error("unreachable")
      override fun sign(seed: ByteArray, message: ByteArray, context: ByteArray) = error("unreachable")
      override fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
        context: ByteArray,
      ) = error("unreachable")
    }
    val unavailableEngine = MlDsa65Engine(unavailableBackend)
    assertFalse(unavailableEngine.isAvailable())
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      unavailableEngine.derivePublicKey(seed)
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      unavailableEngine.sign(seed, byteArrayOf(1))
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      unavailableEngine.verify(pk, byteArrayOf(1), sig)
    }

    val linkageFailureBackend = object : MlDsa65Backend {
      override fun probeAvailable() = true
      override fun derivePublicKey(seed: ByteArray): ByteArray = throw NoClassDefFoundError("missing bc")
      override fun sign(seed: ByteArray, message: ByteArray, context: ByteArray): ByteArray =
        throw NoClassDefFoundError("missing bc")
      override fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
        context: ByteArray,
      ): Boolean = throw NoClassDefFoundError("missing bc")
    }
    val linkageEngine = MlDsa65Engine(linkageFailureBackend)
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      linkageEngine.derivePublicKey(seed)
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      linkageEngine.sign(seed, byteArrayOf(1))
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE) {
      linkageEngine.verify(pk, byteArrayOf(1), sig)
    }

    val shortOutputBackend = object : MlDsa65Backend {
      override fun probeAvailable() = true
      override fun derivePublicKey(seed: ByteArray) = ByteArray(10)
      override fun sign(seed: ByteArray, message: ByteArray, context: ByteArray) = ByteArray(10)
      override fun verify(
        publicKey: ByteArray,
        message: ByteArray,
        signature: ByteArray,
        context: ByteArray,
      ): Boolean = throw IllegalStateException("sensitive secret detail")
    }
    val shortOutputEngine = MlDsa65Engine(shortOutputBackend)
    assertThrowsCode(AndroidAccountProofsErrorCode.CRYPTO_FAILED) {
      shortOutputEngine.derivePublicKey(seed)
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.CRYPTO_FAILED) {
      shortOutputEngine.sign(seed, byteArrayOf(1))
    }
    assertThrowsCode(AndroidAccountProofsErrorCode.CRYPTO_FAILED) {
      shortOutputEngine.verify(pk, byteArrayOf(1), sig)
    }
  }
}
