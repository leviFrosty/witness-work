import ExpoModulesCore
import Foundation

/// Thin Expo Modules bridge over `AccountProofsCrypto` (Apple CryptoKit ML-DSA-65 on iOS 26+).
///
/// Accepts and returns `Data` (bridged directly to JS `Uint8Array` via ExpoModulesJSI),
/// performing crypto on a background queue. Expo owns the incoming Data. Pass it directly
/// to CryptoKit because mutating a Swift alias may erase only a copy of the seed.
public final class AccountProofsModule: Module {
  private static let queue = DispatchQueue(
    label: "witnesswork.account-proofs",
    qos: .userInitiated,
    attributes: .concurrent
  )

  private static let unknownErrorCode = "ACCOUNT_PROOFS_UNKNOWN"

  public func definition() -> ModuleDefinition {
    Name("AccountProofs")

    Constant("accountProofsVersion") {
      1
    }

    AsyncFunction("isAvailable") { () -> Bool in
      return AccountProofsCrypto.isAvailable
    }

    AsyncFunction("publicKey") { (seed: Data, promise: Promise) in
      do {
        let result = try AccountProofsCrypto.publicKey(seed: seed)
        promise.resolve(result)
      } catch {
        Self.reject(promise, error: error)
      }
    }.runOnQueue(Self.queue)

    AsyncFunction("sign") { (seed: Data, signingInput: Data, promise: Promise) in
      do {
        let result = try AccountProofsCrypto.sign(seed: seed, signingInput: signingInput)
        promise.resolve(result)
      } catch {
        Self.reject(promise, error: error)
      }
    }.runOnQueue(Self.queue)

    AsyncFunction("verify") {
      (publicKey: Data, signingInput: Data, signature: Data, promise: Promise) in
      do {
        let valid = try AccountProofsCrypto.verify(
          publicKey: publicKey,
          signingInput: signingInput,
          signature: signature
        )
        promise.resolve(valid)
      } catch {
        Self.reject(promise, error: error)
      }
    }.runOnQueue(Self.queue)
  }

  private static func reject(_ promise: Promise, error: Error) {
    let code = (error as? AccountProofsCryptoError)?.code ?? unknownErrorCode
    promise.reject(code, "Account proofs operation failed (\(code))")
  }
}
