package expo.modules.androidaccountproofs

import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private class AndroidAccountProofsCodedException(code: String) :
  CodedException(code, "Android account proofs operation failed ($code)", null)

class AndroidAccountProofsModule : Module() {
  private val engine = MlDsa65Engine()

  override fun definition() = ModuleDefinition {
    Name("AndroidAccountProofs")

    Constant("androidAccountProofsVersion") {
      MlDsa65Engine.MODULE_VERSION
    }

    Function("isSupported") {
      engine.isAvailable()
    }

    AsyncFunction("derivePublicKey") { seed: ByteArray ->
      try {
        runMapped { engine.derivePublicKey(seed) }
      } finally {
        seed.fill(0)
      }
    }

    AsyncFunction("sign") { seed: ByteArray, message: ByteArray ->
      try {
        runMapped { engine.sign(seed, message) }
      } finally {
        seed.fill(0)
      }
    }

    AsyncFunction("verify") { publicKey: ByteArray, message: ByteArray, signature: ByteArray ->
      runMapped { engine.verify(publicKey, message, signature) }
    }
  }

  private inline fun <T> runMapped(block: () -> T): T =
    try {
      block()
    } catch (error: AndroidAccountProofsException) {
      throw AndroidAccountProofsCodedException(error.code.token)
    } catch (_: LinkageError) {
      throw AndroidAccountProofsCodedException(
        AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE.token,
      )
    } catch (_: Throwable) {
      throw AndroidAccountProofsCodedException(
        AndroidAccountProofsErrorCode.CRYPTO_FAILED.token,
      )
    }
}
