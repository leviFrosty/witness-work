import CryptoKit
import Foundation

struct InteropSuite: Decodable {
  struct Vector: Decodable {
    struct Proof: Decodable {
      let protocolVersion: Int
      let publicKey: String
      let signature: String
    }

    let name: String
    let seedHex: String
    let mlDsaContext: String
    let signingInputHex: String
    let expectedPublicKey: String
    let proof: Proof
  }

  let protocolVersion: Int
  let algorithm: String
  let mlDsaContext: String
  let vectors: [Vector]
}

struct EmittedSignature: Encodable {
  let name: String
  let publicKey: String
  let signature: String
}

struct EmittedReport: Encodable {
  let vectors: [EmittedSignature]
}

func fail(_ message: String) -> Never {
  fputs("FAIL: \(message)\n", stderr)
  exit(1)
}

func expect(_ condition: Bool, _ message: String) {
  if !condition { fail(message) }
}

func expectError(
  _ expected: AccountProofsCryptoError,
  _ label: String,
  _ body: () throws -> Void
) {
  do {
    try body()
    fail("\(label): expected \(expected), but succeeded")
  } catch let actual as AccountProofsCryptoError {
    expect(actual == expected, "\(label): expected \(expected), got \(actual)")
  } catch {
    fail("\(label): expected \(expected), got unexpected error \(error)")
  }
}

func decodeHex(_ text: String) -> Data {
  let bytes = Array(text.utf8)
  expect(bytes.count % 2 == 0, "hex string must have even length")
  var out = Data(capacity: bytes.count / 2)
  var index = 0
  while index < bytes.count {
    guard
      let pair = String(bytes: bytes[index..<(index + 2)], encoding: .utf8),
      let byte = UInt8(pair, radix: 16)
    else {
      fail("invalid hex input")
    }
    out.append(byte)
    index += 2
  }
  return out
}

func decodeBase64Url(_ text: String) -> Data {
  expect(text.count % 4 != 1, "invalid base64url length")
  var base64 = text
    .replacingOccurrences(of: "-", with: "+")
    .replacingOccurrences(of: "_", with: "/")
  base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
  guard let data = Data(base64Encoded: base64) else {
    fail("invalid base64url payload")
  }
  return data
}

func encodeBase64Url(_ data: Data) -> String {
  data.base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}

@available(macOS 26.0, *)
func runSyntheticChecks() throws {
  expect(AccountProofsCrypto.isAvailable, "AccountProofsCrypto.isAvailable must be true on macOS 26+")
  expect(AccountProofsCrypto.algorithm == "ML-DSA-65", "unexpected algorithm")
  expect(
    AccountProofsCrypto.mlDsaContextString == "witness-work/pq-proof/v2",
    "unexpected ML-DSA context string"
  )
  expect(AccountProofsCrypto.seedByteCount == 32, "unexpected seed size")
  expect(AccountProofsCrypto.publicKeyByteCount == 1952, "unexpected public key size")
  expect(AccountProofsCrypto.signatureByteCount == 3309, "unexpected signature size")
  expect(
    AccountProofsCrypto.maxSigningInputByteCount == 256 * 1024 + 512,
    "unexpected max signing input size"
  )

  let seedA = Data((0..<32).map { UInt8($0) })
  let seedB = Data((0..<32).map { UInt8(255 - $0) })

  let pubA1 = try AccountProofsCrypto.publicKey(seed: seedA)
  let pubA2 = try AccountProofsCrypto.publicKey(seed: seedA)
  let pubB = try AccountProofsCrypto.publicKey(seed: seedB)

  expect(pubA1.count == 1952, "public key must be 1952 bytes")
  expect(pubA1 == pubA2, "public key derivation must be deterministic")
  expect(pubA1 != pubB, "distinct seeds must derive distinct public keys")

  let sampleInput = Data("synthetic-cbor-signing-input".utf8)
  let signature = try AccountProofsCrypto.sign(seed: seedA, signingInput: sampleInput)
  expect(signature.count == 3309, "signature must be 3309 bytes")
  expect(
    try AccountProofsCrypto.verify(publicKey: pubA1, signingInput: sampleInput, signature: signature),
    "valid signature must verify"
  )

  var tamperedInput = sampleInput
  tamperedInput[0] ^= 0x01
  expect(
    try !AccountProofsCrypto.verify(publicKey: pubA1, signingInput: tamperedInput, signature: signature),
    "tampered signing input must fail verification"
  )
  expect(
    try !AccountProofsCrypto.verify(
      publicKey: pubA1,
      signingInput: sampleInput + Data([0x01]),
      signature: signature
    ),
    "extended signing input must fail verification"
  )

  var tamperedSignature = signature
  tamperedSignature[0] ^= 0x80
  expect(
    try !AccountProofsCrypto.verify(
      publicKey: pubA1,
      signingInput: sampleInput,
      signature: tamperedSignature
    ),
    "tampered signature must fail verification"
  )

  expect(
    try !AccountProofsCrypto.verify(publicKey: pubB, signingInput: sampleInput, signature: signature),
    "wrong public key must fail verification"
  )

  let rawPrivateKey = try MLDSA65.PrivateKey(seedRepresentation: seedA, publicKey: nil)
  let wrongContextSig = try rawPrivateKey.signature(
    for: sampleInput,
    context: Data("witness-work/pq-proof/other".utf8)
  )
  expect(
    try !AccountProofsCrypto.verify(
      publicKey: pubA1,
      signingInput: sampleInput,
      signature: wrongContextSig
    ),
    "signature under a different ML-DSA context must fail verification"
  )
  let emptyContextSig = try rawPrivateKey.signature(for: sampleInput, context: Data())
  expect(
    try !AccountProofsCrypto.verify(
      publicKey: pubA1,
      signingInput: sampleInput,
      signature: emptyContextSig
    ),
    "signature under an empty ML-DSA context must fail verification"
  )

  let emptyInput = Data()
  let emptySig = try AccountProofsCrypto.sign(seed: seedA, signingInput: emptyInput)
  expect(
    try AccountProofsCrypto.verify(publicKey: pubA1, signingInput: emptyInput, signature: emptySig),
    "empty signingInput must round-trip"
  )

  let maxInput = Data(repeating: 0x42, count: AccountProofsCrypto.maxSigningInputByteCount)
  let maxSig = try AccountProofsCrypto.sign(seed: seedA, signingInput: maxInput)
  expect(
    try AccountProofsCrypto.verify(publicKey: pubA1, signingInput: maxInput, signature: maxSig),
    "max-size signingInput must round-trip"
  )

  let oversizedInput = Data(repeating: 0x42, count: AccountProofsCrypto.maxSigningInputByteCount + 1)
  expectError(.signingInputTooLarge, "sign oversized input") {
    _ = try AccountProofsCrypto.sign(seed: seedA, signingInput: oversizedInput)
  }
  expectError(.signingInputTooLarge, "verify oversized input") {
    _ = try AccountProofsCrypto.verify(
      publicKey: pubA1,
      signingInput: oversizedInput,
      signature: signature
    )
  }

  for badSeedLength in [0, 31, 33] {
    let badSeed = Data(repeating: 0x11, count: badSeedLength)
    expectError(.invalidSeedLength, "publicKey bad seed length \(badSeedLength)") {
      _ = try AccountProofsCrypto.publicKey(seed: badSeed)
    }
    expectError(.invalidSeedLength, "sign bad seed length \(badSeedLength)") {
      _ = try AccountProofsCrypto.sign(seed: badSeed, signingInput: sampleInput)
    }
  }

  for badPubLength in [0, 1951, 1953] {
    let badPub = Data(repeating: 0x22, count: badPubLength)
    expectError(.invalidPublicKeyLength, "verify bad public key length \(badPubLength)") {
      _ = try AccountProofsCrypto.verify(
        publicKey: badPub,
        signingInput: sampleInput,
        signature: signature
      )
    }
  }

  for badSigLength in [0, 3308, 3310] {
    let badSig = Data(repeating: 0x33, count: badSigLength)
    expectError(.invalidSignatureLength, "verify bad signature length \(badSigLength)") {
      _ = try AccountProofsCrypto.verify(
        publicKey: pubA1,
        signingInput: sampleInput,
        signature: badSig
      )
    }
  }
}

@available(macOS 26.0, *)
func runInteropFixture(at path: String, emitSignatures: Bool) throws {
  let raw = try Data(contentsOf: URL(fileURLWithPath: path))
  let suite = try JSONDecoder().decode(InteropSuite.self, from: raw)

  expect(suite.protocolVersion == 2, "fixture protocolVersion must be 2")
  expect(suite.algorithm == AccountProofsCrypto.algorithm, "fixture algorithm mismatch")
  expect(
    suite.mlDsaContext == AccountProofsCrypto.mlDsaContextString,
    "fixture mlDsaContext mismatch"
  )
  expect(suite.vectors.count >= 3, "fixture must contain at least 3 vectors")

  let wrongKey = try AccountProofsCrypto.publicKey(seed: Data(repeating: 0xa5, count: 32))
  var emitted: [EmittedSignature] = []

  for vector in suite.vectors {
    expect(vector.proof.protocolVersion == 2, "\(vector.name): proof protocolVersion must be 2")
    expect(
      vector.mlDsaContext == AccountProofsCrypto.mlDsaContextString,
      "\(vector.name): vector mlDsaContext mismatch"
    )
    expect(
      vector.expectedPublicKey == vector.proof.publicKey,
      "\(vector.name): expectedPublicKey != proof.publicKey"
    )

    let seed = decodeHex(vector.seedHex)
    let signingInput = decodeHex(vector.signingInputHex)
    let expectedPublicKey = decodeBase64Url(vector.expectedPublicKey)
    let fixtureSignature = decodeBase64Url(vector.proof.signature)

    let derivedPublicKey = try AccountProofsCrypto.publicKey(seed: seed)
    expect(
      derivedPublicKey == expectedPublicKey,
      "\(vector.name): derived publicKey does not match fixture expectedPublicKey"
    )

    expect(
      try AccountProofsCrypto.verify(
        publicKey: expectedPublicKey,
        signingInput: signingInput,
        signature: fixtureSignature
      ),
      "\(vector.name): fixture signature failed verification"
    )

    expect(
      try !AccountProofsCrypto.verify(
        publicKey: expectedPublicKey,
        signingInput: signingInput + Data([0x01]),
        signature: fixtureSignature
      ),
      "\(vector.name): mutated signingInput unexpectedly verified"
    )

    var mutatedSig = fixtureSignature
    mutatedSig[0] ^= 0x01
    expect(
      try !AccountProofsCrypto.verify(
        publicKey: expectedPublicKey,
        signingInput: signingInput,
        signature: mutatedSig
      ),
      "\(vector.name): mutated signature unexpectedly verified"
    )

    expect(
      try !AccountProofsCrypto.verify(
        publicKey: wrongKey,
        signingInput: signingInput,
        signature: fixtureSignature
      ),
      "\(vector.name): wrong public key unexpectedly verified"
    )

    let nativeSignature = try AccountProofsCrypto.sign(seed: seed, signingInput: signingInput)
    expect(nativeSignature.count == 3309, "\(vector.name): native signature must be 3309 bytes")
    expect(
      try AccountProofsCrypto.verify(
        publicKey: expectedPublicKey,
        signingInput: signingInput,
        signature: nativeSignature
      ),
      "\(vector.name): native signature failed self-verification"
    )

    emitted.append(
      EmittedSignature(
        name: vector.name,
        publicKey: encodeBase64Url(derivedPublicKey),
        signature: encodeBase64Url(nativeSignature)
      )
    )
  }

  if emitSignatures {
    let encoded = try JSONEncoder().encode(EmittedReport(vectors: emitted))
    FileHandle.standardOutput.write(encoded)
    FileHandle.standardOutput.write(Data([0x0a]))
  }
}

@main
struct AccountProofsTests {
  static func main() {
    guard #available(macOS 26.0, *) else {
      fail("CryptoKit ML-DSA-65 requires macOS 26 or newer")
    }

    let arguments = Array(CommandLine.arguments.dropFirst())
    let emitSignatures = arguments.contains("--emit-signatures")
    let syntheticOnly = arguments.contains("--synthetic-only")
    let positional = arguments.filter { $0 != "--emit-signatures" && $0 != "--synthetic-only" }

    if syntheticOnly {
      if !positional.isEmpty || emitSignatures {
        fail("usage: account-proofs [--emit-signatures] <fixture-path> | --synthetic-only")
      }
    } else if positional.count != 1 {
      fail("usage: account-proofs [--emit-signatures] <fixture-path> | --synthetic-only")
    }

    do {
      try runSyntheticChecks()
      if let fixturePath = positional.first {
        try runInteropFixture(at: fixturePath, emitSignatures: emitSignatures)
      }
    } catch {
      fail("unhandled error: \(error)")
    }
  }
}
