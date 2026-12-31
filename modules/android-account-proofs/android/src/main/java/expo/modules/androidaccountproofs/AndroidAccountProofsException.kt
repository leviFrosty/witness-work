package expo.modules.androidaccountproofs

internal enum class AndroidAccountProofsErrorCode(val token: String) {
  PROVIDER_UNAVAILABLE("ANDROID_ACCOUNT_PROOFS_PROVIDER_UNAVAILABLE"),
  INVALID_ARGUMENT("ANDROID_ACCOUNT_PROOFS_INVALID_ARGUMENT"),
  CRYPTO_FAILED("ANDROID_ACCOUNT_PROOFS_CRYPTO_FAILED"),
}

internal class AndroidAccountProofsException(
  val code: AndroidAccountProofsErrorCode,
) : RuntimeException("Android account proofs operation failed (${code.token})") {
  companion object {
    fun providerUnavailable(): AndroidAccountProofsException =
      AndroidAccountProofsException(AndroidAccountProofsErrorCode.PROVIDER_UNAVAILABLE)

    fun invalidArgument(): AndroidAccountProofsException =
      AndroidAccountProofsException(AndroidAccountProofsErrorCode.INVALID_ARGUMENT)

    fun cryptoFailed(): AndroidAccountProofsException =
      AndroidAccountProofsException(AndroidAccountProofsErrorCode.CRYPTO_FAILED)
  }
}
