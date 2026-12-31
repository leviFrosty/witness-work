import CryptoKit
import Foundation

public enum AccountProofsCryptoError: Error, Equatable, Sendable {
  case unavailable
  case invalidSeedLength
  case invalidPublicKeyLength
  case invalidSignatureLength
  case signingInputTooLarge
  case cryptoFailed

  public var code: String {
    switch self {
    case .unavailable:
      return "ACCOUNT_PROOFS_UNAVAILABLE"
    case .invalidSeedLength:
      return "ACCOUNT_PROOFS_INVALID_SEED"
    case .invalidPublicKeyLength:
      return "ACCOUNT_PROOFS_INVALID_PUBLIC_KEY"
    case .invalidSignatureLength:
      return "ACCOUNT_PROOFS_INVALID_SIGNATURE"
    case .signingInputTooLarge:
      return "ACCOUNT_PROOFS_INPUT_TOO_LARGE"
    case .cryptoFailed:
      return "ACCOUNT_PROOFS_CRYPTO_FAILED"
    }
  }
}

/// Pure Swift ML-DSA-65 proof primitives backed by Apple CryptoKit (iOS 26+ / macOS 26+).
///
/// Kept free of ExpoModulesCore and UIKit imports so Apple app extensions (such as the
/// Notification Service Extension) and standalone macOS interop checks can compile this file
/// directly. Never exports private keys, persists key material, or logs secrets.
public enum AccountProofsCrypto {
  public static let algorithm = "ML-DSA-65"
  public static let mlDsaContextString = "witness-work/pq-proof/v2"
  public static let mlDsaContext = Data(mlDsaContextString.utf8)

  public static let seedByteCount = 32
  public static let publicKeyByteCount = 1952
  public static let signatureByteCount = 3309
  public static let maxSigningInputByteCount = 256 * 1024 + 512

  public static var isAvailable: Bool {
    if #available(iOS 26.0, macOS 26.0, *) {
      return true
    }
    return false
  }

  public static func publicKey(seed: Data) throws -> Data {
    guard #available(iOS 26.0, macOS 26.0, *) else {
      throw AccountProofsCryptoError.unavailable
    }
    guard seed.count == seedByteCount else {
      throw AccountProofsCryptoError.invalidSeedLength
    }
    do {
      let privateKey = try MLDSA65.PrivateKey(seedRepresentation: seed, publicKey: nil)
      let rawPublicKey = privateKey.publicKey.rawRepresentation
      guard rawPublicKey.count == publicKeyByteCount else {
        throw AccountProofsCryptoError.cryptoFailed
      }
      return rawPublicKey
    } catch let error as AccountProofsCryptoError {
      throw error
    } catch {
      throw AccountProofsCryptoError.cryptoFailed
    }
  }

  public static func sign(seed: Data, signingInput: Data) throws -> Data {
    guard #available(iOS 26.0, macOS 26.0, *) else {
      throw AccountProofsCryptoError.unavailable
    }
    guard seed.count == seedByteCount else {
      throw AccountProofsCryptoError.invalidSeedLength
    }
    guard signingInput.count <= maxSigningInputByteCount else {
      throw AccountProofsCryptoError.signingInputTooLarge
    }
    do {
      let privateKey = try MLDSA65.PrivateKey(seedRepresentation: seed, publicKey: nil)
      let signature = try privateKey.signature(for: signingInput, context: mlDsaContext)
      guard signature.count == signatureByteCount else {
        throw AccountProofsCryptoError.cryptoFailed
      }
      return signature
    } catch let error as AccountProofsCryptoError {
      throw error
    } catch {
      throw AccountProofsCryptoError.cryptoFailed
    }
  }

  public static func verify(publicKey: Data, signingInput: Data, signature: Data) throws -> Bool {
    guard #available(iOS 26.0, macOS 26.0, *) else {
      throw AccountProofsCryptoError.unavailable
    }
    guard publicKey.count == publicKeyByteCount else {
      throw AccountProofsCryptoError.invalidPublicKeyLength
    }
    guard signingInput.count <= maxSigningInputByteCount else {
      throw AccountProofsCryptoError.signingInputTooLarge
    }
    guard signature.count == signatureByteCount else {
      throw AccountProofsCryptoError.invalidSignatureLength
    }
    guard let key = try? MLDSA65.PublicKey(rawRepresentation: publicKey) else {
      return false
    }
    return key.isValidSignature(signature, for: signingInput, context: mlDsaContext)
  }
}
