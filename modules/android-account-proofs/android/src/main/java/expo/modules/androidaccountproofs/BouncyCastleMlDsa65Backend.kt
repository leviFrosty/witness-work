package expo.modules.androidaccountproofs

import java.security.SecureRandom
import org.bouncycastle.crypto.params.MLDSAParameters
import org.bouncycastle.crypto.params.MLDSAPrivateKeyParameters
import org.bouncycastle.crypto.params.MLDSAPublicKeyParameters
import org.bouncycastle.crypto.params.ParametersWithContext
import org.bouncycastle.crypto.params.ParametersWithRandom
import org.bouncycastle.crypto.signers.MLDSASigner

/**
 * Lightweight Bouncy Castle FIPS 204 ML-DSA-65 backend.
 *
 * Isolated in its own file so `MlDsa65Engine` and `AndroidAccountProofsModule`
 * have no direct bytecode references to `org.bouncycastle.*` and can safely
 * probe and fail closed if `bcprov` classes are absent or stripped in release.
 *
 * Uses Bouncy Castle's direct lightweight API without registering any global
 * JCA `java.security.Provider`.
 */
internal class BouncyCastleMlDsa65Backend(
  private val randomSupplier: () -> SecureRandom = { SecureRandom() },
) : MlDsa65Backend {
  override fun probeAvailable(): Boolean =
    try {
      val params = MLDSAParameters.ml_dsa_65
      MLDSASigner()
      !params.isPreHash && params.name == "ml-dsa-65"
    } catch (_: Throwable) {
      false
    }

  override fun derivePublicKey(seed: ByteArray): ByteArray {
    var privateKey: MLDSAPrivateKeyParameters? = null
    try {
      privateKey = MLDSAPrivateKeyParameters(MLDSAParameters.ml_dsa_65, seed)
      return privateKey.publicKey
    } finally {
      privateKey?.destroy()
    }
  }

  override fun sign(seed: ByteArray, message: ByteArray, context: ByteArray): ByteArray {
    var privateKey: MLDSAPrivateKeyParameters? = null
    try {
      privateKey = MLDSAPrivateKeyParameters(MLDSAParameters.ml_dsa_65, seed)
      val signer = MLDSASigner()
      val withRandom = ParametersWithRandom(privateKey, randomSupplier())
      signer.init(true, ParametersWithContext(withRandom, context))
      signer.update(message, 0, message.size)
      return signer.generateSignature()
    } finally {
      privateKey?.destroy()
    }
  }

  override fun verify(
    publicKey: ByteArray,
    message: ByteArray,
    signature: ByteArray,
    context: ByteArray,
  ): Boolean {
    val publicKeyParams = MLDSAPublicKeyParameters(MLDSAParameters.ml_dsa_65, publicKey)
    val signer = MLDSASigner()
    signer.init(false, ParametersWithContext(publicKeyParams, context))
    signer.update(message, 0, message.size)
    return signer.verifySignature(signature)
  }
}
