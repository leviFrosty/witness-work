package expo.modules.androidaccountproofs

internal interface MlDsa65Backend {
  fun probeAvailable(): Boolean
  fun derivePublicKey(seed: ByteArray): ByteArray
  fun sign(seed: ByteArray, message: ByteArray, context: ByteArray): ByteArray
  fun verify(
    publicKey: ByteArray,
    message: ByteArray,
    signature: ByteArray,
    context: ByteArray,
  ): Boolean
}

/**
 * Bounded, fail-closed FIPS 204 ML-DSA-65 proof engine with fixed UTF-8 context
 * `"witness-work/pq-proof/v2"`.
 *
 * Pure JVM implementation with no Android framework dependencies, no direct
 * `org.bouncycastle.*` bytecode references (isolated in
 * `BouncyCastleMlDsa65Backend`), no logging, no persistence, and no global
 * security provider mutation.
 */
internal class MlDsa65Engine(
  private val backendSupplier: () -> MlDsa65Backend = ::defaultBackend,
) {
  constructor(backend: MlDsa65Backend) : this({ backend })

  private fun resolveBackend(): MlDsa65Backend? =
    try {
      backendSupplier()
    } catch (_: Throwable) {
      null
    }

  fun isAvailable(): Boolean =
    try {
      val backend = resolveBackend() ?: return false
      backend.probeAvailable()
    } catch (_: Throwable) {
      false
    }

  fun derivePublicKey(seed: ByteArray): ByteArray {
    val backend = requireAvailableBackend()
    if (seed.size != SEED_BYTES) {
      throw AndroidAccountProofsException.invalidArgument()
    }
    val seedCopy = seed.copyOf()
    try {
      val publicKey = backend.derivePublicKey(seedCopy)
      if (publicKey.size != PUBLIC_KEY_BYTES) {
        throw AndroidAccountProofsException.cryptoFailed()
      }
      return publicKey
    } catch (error: AndroidAccountProofsException) {
      throw error
    } catch (_: LinkageError) {
      throw AndroidAccountProofsException.providerUnavailable()
    } catch (_: Throwable) {
      throw AndroidAccountProofsException.cryptoFailed()
    } finally {
      seedCopy.fill(0)
    }
  }

  fun sign(seed: ByteArray, message: ByteArray): ByteArray {
    val backend = requireAvailableBackend()
    if (seed.size != SEED_BYTES || message.size > MAX_MESSAGE_BYTES) {
      throw AndroidAccountProofsException.invalidArgument()
    }
    val messageCopy = message.copyOf()
    val contextCopy = FIXED_CONTEXT_BYTES.copyOf()
    val seedCopy = seed.copyOf()
    try {
      val signature = backend.sign(seedCopy, messageCopy, contextCopy)
      if (signature.size != SIGNATURE_BYTES) {
        throw AndroidAccountProofsException.cryptoFailed()
      }
      return signature
    } catch (error: AndroidAccountProofsException) {
      throw error
    } catch (_: LinkageError) {
      throw AndroidAccountProofsException.providerUnavailable()
    } catch (_: Throwable) {
      throw AndroidAccountProofsException.cryptoFailed()
    } finally {
      seedCopy.fill(0)
    }
  }

  fun verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
    val backend = requireAvailableBackend()
    if (
      publicKey.size != PUBLIC_KEY_BYTES ||
      signature.size != SIGNATURE_BYTES ||
      message.size > MAX_MESSAGE_BYTES
    ) {
      throw AndroidAccountProofsException.invalidArgument()
    }
    val publicKeyCopy = publicKey.copyOf()
    val messageCopy = message.copyOf()
    val signatureCopy = signature.copyOf()
    val contextCopy = FIXED_CONTEXT_BYTES.copyOf()
    return try {
      backend.verify(publicKeyCopy, messageCopy, signatureCopy, contextCopy)
    } catch (error: AndroidAccountProofsException) {
      throw error
    } catch (_: LinkageError) {
      throw AndroidAccountProofsException.providerUnavailable()
    } catch (_: Throwable) {
      throw AndroidAccountProofsException.cryptoFailed()
    }
  }

  private fun requireAvailableBackend(): MlDsa65Backend {
    val backend = resolveBackend() ?: throw AndroidAccountProofsException.providerUnavailable()
    val available =
      try {
        backend.probeAvailable()
      } catch (_: Throwable) {
        false
      }
    if (!available) {
      throw AndroidAccountProofsException.providerUnavailable()
    }
    return backend
  }

  companion object {
    const val MODULE_VERSION = 1
    const val ALGORITHM = "ML-DSA-65"
    const val FIXED_CONTEXT = "witness-work/pq-proof/v2"
    const val SEED_BYTES = 32
    const val PUBLIC_KEY_BYTES = 1952
    const val SIGNATURE_BYTES = 3309
    const val MAX_MESSAGE_BYTES = 266_240

    private val FIXED_CONTEXT_BYTES = FIXED_CONTEXT.toByteArray(Charsets.UTF_8)

    private val REQUIRED_PROVIDER_CLASSES = arrayOf(
      "org.bouncycastle.crypto.params.MLDSAParameters",
      "org.bouncycastle.crypto.params.MLDSAPrivateKeyParameters",
      "org.bouncycastle.crypto.params.MLDSAPublicKeyParameters",
      "org.bouncycastle.crypto.params.ParametersWithContext",
      "org.bouncycastle.crypto.params.ParametersWithRandom",
      "org.bouncycastle.crypto.signers.MLDSASigner",
    )

    private val defaultBackendInstance: MlDsa65Backend? by lazy {
      try {
        val loader = MlDsa65Engine::class.java.classLoader
        for (className in REQUIRED_PROVIDER_CLASSES) {
          Class.forName(className, false, loader)
        }
        BouncyCastleMlDsa65Backend()
      } catch (_: Throwable) {
        null
      }
    }

    private fun defaultBackend(): MlDsa65Backend =
      defaultBackendInstance ?: throw AndroidAccountProofsException.providerUnavailable()
  }
}
