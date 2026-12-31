import CryptoKit
import Foundation
import Security

// MARK: - Post-quantum ML-DSA-65 proofs (v2)

/// Mirrors `shared/pq/proofs.ts` canonical CBOR signing input and uses official
/// Apple CryptoKit ML-DSA-65 (iOS 26+ / macOS 26+) per `modules/account-proofs`.
enum PqProof {
  static let protocolVersion = 2
  static let algorithm = "ML-DSA-65"
  static let domain = "ww-pq-proof/v2"
  static let mlDsaContextString = "witness-work/pq-proof/v2"
  static let mlDsaContext = Data(mlDsaContextString.utf8)

  static let seedByteCount = 32
  static let publicKeyByteCount = 1952
  static let signatureByteCount = 3309
  static let publicKeyB64uLength = 2603
  static let signatureB64uLength = 4412

  static let maxOperationLength = 64
  static let maxSubjectIdLength = 128
  static let maxPeerIdLength = 128
  static let maxPayloadBytes = 256 * 1024
  static let maxSigningInputByteCount = 256 * 1024 + 512
  static let maxSafeInteger: Int64 = 9_007_199_254_740_991

  private static let domainBytes = Data(domain.utf8)
  private static let cborArray8: UInt8 = 0x88
  private static let cborNull: UInt8 = 0xf6

  struct Context: Equatable, Sendable {
    let operation: String
    let subjectId: String
    let peerId: String?
    let keyEpoch: Int64
    let keyGeneration: Int64
    let payloadBytes: Data
  }

  enum Error: Swift.Error, Equatable, Sendable {
    case unavailable
    case invalidContext
    case payloadTooLarge
    case invalidSeedLength
    case invalidPublicKeyLength
    case invalidSignatureLength
    case signingInputTooLarge
    case cryptoFailed
  }

  static var isCryptoKitAvailable: Bool {
    if #available(iOS 26.0, macOS 26.0, *) {
      return true
    }
    return false
  }

  static func isValidOperation(_ text: String) -> Bool {
    let bytes = Array(text.utf8)
    guard !bytes.isEmpty, bytes.count <= maxOperationLength else { return false }
    guard isAsciiAlphanumeric(bytes[0]) else { return false }
    return bytes.dropFirst().allSatisfy { b in
      isAsciiAlphanumeric(b)
        || b == 0x2e  // .
        || b == 0x5f  // _
        || b == 0x3a  // :
        || b == 0x2f  // /
        || b == 0x2d  // -
    }
  }

  static func isValidParticipantId(_ text: String) -> Bool {
    let bytes = Array(text.utf8)
    guard !bytes.isEmpty, bytes.count <= maxSubjectIdLength else { return false }
    return bytes.allSatisfy { b in
      isAsciiAlphanumeric(b)
        || b == 0x2e  // .
        || b == 0x5f  // _
        || b == 0x3a  // :
        || b == 0x40  // @
        || b == 0x2d  // -
    }
  }

  private static func isAsciiAlphanumeric(_ byte: UInt8) -> Bool {
    (byte >= 0x30 && byte <= 0x39)
      || (byte >= 0x41 && byte <= 0x5a)
      || (byte >= 0x61 && byte <= 0x7a)
  }

  private static func appendCborHead(_ out: inout Data, majorType: UInt8, value: UInt64) {
    let prefix = majorType << 5
    if value <= 23 {
      out.append(prefix | UInt8(value))
    } else if value <= 0xff {
      out.append(prefix | 24)
      out.append(UInt8(value))
    } else if value <= 0xffff {
      out.append(prefix | 25)
      out.append(UInt8((value >> 8) & 0xff))
      out.append(UInt8(value & 0xff))
    } else if value <= 0xffff_ffff {
      out.append(prefix | 26)
      out.append(UInt8((value >> 24) & 0xff))
      out.append(UInt8((value >> 16) & 0xff))
      out.append(UInt8((value >> 8) & 0xff))
      out.append(UInt8(value & 0xff))
    } else {
      out.append(prefix | 27)
      out.append(UInt8((value >> 56) & 0xff))
      out.append(UInt8((value >> 48) & 0xff))
      out.append(UInt8((value >> 40) & 0xff))
      out.append(UInt8((value >> 32) & 0xff))
      out.append(UInt8((value >> 24) & 0xff))
      out.append(UInt8((value >> 16) & 0xff))
      out.append(UInt8((value >> 8) & 0xff))
      out.append(UInt8(value & 0xff))
    }
  }

  /// Exact canonical CBOR encoding matching `encodeProofSigningInput` in `shared/pq/proofs.ts`:
  /// `[domain, 2, operation, subjectId, peerId ?? null, keyEpoch, keyGeneration, payloadBytes]`.
  static func encodeSigningInput(_ context: Context) throws -> Data {
    guard isValidOperation(context.operation), isValidParticipantId(context.subjectId) else {
      throw Error.invalidContext
    }
    if let peerId = context.peerId {
      guard peerId.utf8.count <= maxPeerIdLength, isValidParticipantId(peerId) else {
        throw Error.invalidContext
      }
    }
    guard
      context.keyEpoch >= 0, context.keyEpoch <= maxSafeInteger,
      context.keyGeneration >= 0, context.keyGeneration <= maxSafeInteger
    else {
      throw Error.invalidContext
    }
    guard context.payloadBytes.count <= maxPayloadBytes else {
      throw Error.payloadTooLarge
    }

    let operationBytes = Data(context.operation.utf8)
    let subjectIdBytes = Data(context.subjectId.utf8)
    let peerIdBytes = context.peerId.map { Data($0.utf8) }

    var out = Data()
    out.reserveCapacity(
      64 + operationBytes.count + subjectIdBytes.count + (peerIdBytes?.count ?? 0)
        + context.payloadBytes.count)

    out.append(cborArray8)

    appendCborHead(&out, majorType: 3, value: UInt64(domainBytes.count))
    out.append(domainBytes)

    appendCborHead(&out, majorType: 0, value: UInt64(protocolVersion))

    appendCborHead(&out, majorType: 3, value: UInt64(operationBytes.count))
    out.append(operationBytes)

    appendCborHead(&out, majorType: 3, value: UInt64(subjectIdBytes.count))
    out.append(subjectIdBytes)

    if let peerIdBytes {
      appendCborHead(&out, majorType: 3, value: UInt64(peerIdBytes.count))
      out.append(peerIdBytes)
    } else {
      out.append(cborNull)
    }

    appendCborHead(&out, majorType: 0, value: UInt64(context.keyEpoch))
    appendCborHead(&out, majorType: 0, value: UInt64(context.keyGeneration))

    appendCborHead(&out, majorType: 2, value: UInt64(context.payloadBytes.count))
    out.append(context.payloadBytes)

    guard out.count <= maxSigningInputByteCount else {
      throw Error.signingInputTooLarge
    }
    return out
  }

  static func cryptoKitPublicKey(seed: Data) throws -> Data {
    guard #available(iOS 26.0, macOS 26.0, *) else {
      throw Error.unavailable
    }
    guard seed.count == seedByteCount else {
      throw Error.invalidSeedLength
    }
    do {
      let privateKey = try MLDSA65.PrivateKey(seedRepresentation: seed, publicKey: nil)
      let rawPublicKey = privateKey.publicKey.rawRepresentation
      guard rawPublicKey.count == publicKeyByteCount else {
        throw Error.cryptoFailed
      }
      return rawPublicKey
    } catch let error as Error {
      throw error
    } catch {
      throw Error.cryptoFailed
    }
  }

  static func cryptoKitSign(seed: Data, signingInput: Data) throws -> Data {
    guard #available(iOS 26.0, macOS 26.0, *) else {
      throw Error.unavailable
    }
    guard seed.count == seedByteCount else {
      throw Error.invalidSeedLength
    }
    guard signingInput.count <= maxSigningInputByteCount else {
      throw Error.signingInputTooLarge
    }
    do {
      let privateKey = try MLDSA65.PrivateKey(seedRepresentation: seed, publicKey: nil)
      let signature = try privateKey.signature(for: signingInput, context: mlDsaContext)
      guard signature.count == signatureByteCount else {
        throw Error.cryptoFailed
      }
      return signature
    } catch let error as Error {
      throw error
    } catch {
      throw Error.cryptoFailed
    }
  }

  static func cryptoKitVerify(publicKey: Data, signingInput: Data, signature: Data) throws -> Bool {
    guard #available(iOS 26.0, macOS 26.0, *) else {
      throw Error.unavailable
    }
    guard publicKey.count == publicKeyByteCount else {
      throw Error.invalidPublicKeyLength
    }
    guard signingInput.count <= maxSigningInputByteCount else {
      throw Error.signingInputTooLarge
    }
    guard signature.count == signatureByteCount else {
      throw Error.invalidSignatureLength
    }
    guard let key = try? MLDSA65.PublicKey(rawRepresentation: publicKey) else {
      return false
    }
    return key.isValidSignature(signature, for: signingInput, context: mlDsaContext)
  }
}

struct PqProofProvider: Sendable {
  let isAvailable: @Sendable () -> Bool
  let publicKey: @Sendable (_ seed: Data) throws -> Data
  let sign: @Sendable (_ seed: Data, _ signingInput: Data) throws -> Data
  let verify: @Sendable (_ publicKey: Data, _ signingInput: Data, _ signature: Data) throws -> Bool

  static let cryptoKit = PqProofProvider(
    isAvailable: { PqProof.isCryptoKitAvailable },
    publicKey: { try PqProof.cryptoKitPublicKey(seed: $0) },
    sign: { try PqProof.cryptoKitSign(seed: $0, signingInput: $1) },
    verify: { try PqProof.cryptoKitVerify(publicKey: $0, signingInput: $1, signature: $2) }
  )

  static let unavailable = PqProofProvider(
    isAvailable: { false },
    publicKey: { _ in throw PqProof.Error.unavailable },
    sign: { _, _ in throw PqProof.Error.unavailable },
    verify: { _, _, _ in throw PqProof.Error.unavailable }
  )
}

// MARK: - Oversize push event fetch (`inbox/sync`)

/// Fetches the event a push is about when it was too big to ride along: an
/// owner-signed `inbox/sync` from just before its `seq` (docs/buddies-protocol.md,
/// "Request envelope"). Reads only; the app's own sync applies events.
///
/// The extension can't hold the session's rotating refresh token without
/// racing the app, so it signs with the dedicated owner key and names itself in
/// `clientHeader`: the relay keeps serving this request for an inbox linked to
/// an account. Supports legacy Ed25519 contexts and dormant v2 ML-DSA-65
/// owner-signed contexts without ever retrying v2 failures with legacy auth.
enum InboxFetch {
  enum Failure: Error, Equatable {
    case noRelay
    case badKey
    case invalidContext
    case unsupportedProvider
    case invalidProof
    case rejected
    case upgradeRequired
    /// The relay refused the inbox's owner key: the account's key changed since
    /// the old key linked it (401 `key_changed`).
    case keyChanged
  }

  struct V2Envelope: Encodable, Equatable {
    let protocolVersion: Int
    let accountId: String
    let keyEpoch: Int64
    let keyGeneration: Int64
    let payload: String
    let proof: String
  }

  static let clientHeader = (name: "x-buddies-client", value: "notification-service")
  static let v2Operation = "buddies/inbox/sync"
  static let maxRequestBytes = 256 * 1024
  static let maxResponseBytes = 8 * 1024 * 1024

  /// Inboxes whose owner key the relay refused, kept in the App Group: this
  /// extension never signs for one again, and the app drops it
  /// (`refusedInboxes` in `modules/buddies-keychain`). An inbox's owner key
  /// comes from the account key, so a refused one stays refused.
  static let refusedKey = "buddiesRefusedInboxes"
  static let refusedLimit = 4

  private static let v2WireKeys: Set<String> = [
    "protocolVersion", "accountId", "keyEpoch", "keyGeneration", "payload", "proof",
  ]

  static func refusedInboxes(in defaults: UserDefaults?) -> [String] {
    defaults?.stringArray(forKey: refusedKey) ?? []
  }

  static func refuse(_ inboxId: String, in defaults: UserDefaults?) {
    guard let defaults else { return }
    let others = refusedInboxes(in: defaults).filter { $0 != inboxId }
    defaults.set(Array((others + [inboxId]).suffix(refusedLimit)), forKey: refusedKey)
  }

  /// The relay's answer to an owner key the account no longer has.
  static func isKeyChanged(status: Int?, body: Data) -> Bool {
    guard status == 401,
      let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
    else { return false }
    return json["reason"] as? String == "key_changed"
  }

  /// The payload bytes, in the order the app writes them.
  static func payload(inboxId: String, since: Int, ts: Int64, nonce: Data) -> Data {
    Data(
      "{\"inboxId\":\"\(inboxId)\",\"since\":\(since),\"ts\":\(ts),\"nonce\":\"\(B64U.encode(nonce))\"}"
        .utf8)
  }

  /// Legacy `{ payload, signature }`: the payload, signed over `"ww-buddies/v1\n" + op +
  /// "\n"` and its bytes with the legacy Ed25519 owner key.
  static func envelope(op: String, payload: Data, ownerSeed: Data) throws -> [String: String] {
    guard ownerSeed.count == 32 else { throw Failure.badKey }
    let key = try Curve25519.Signing.PrivateKey(rawRepresentation: ownerSeed)
    let signature = try key.signature(for: Data("ww-buddies/v1\n\(op)\n".utf8) + payload)
    return ["payload": B64U.encode(payload), "signature": B64U.encode(signature)]
  }

  /// Dormant v2 `{ protocolVersion, accountId, keyEpoch, keyGeneration, payload, proof }`:
  /// signs canonical CBOR context (`buddies/inbox/sync`, `subjectId=inboxId`,
  /// `peerId=accountId`, `keyEpoch`, `keyGeneration`, exact `payload` bytes)
  /// with the dedicated v2 ML-DSA-65 owner seed via Apple CryptoKit (iOS 26+).
  static func v2Envelope(
    inboxId: String,
    accountId: String,
    keyEpoch: Int64,
    keyGeneration: Int64,
    payload: Data,
    ownerSeed: Data,
    provider: PqProofProvider = .cryptoKit
  ) throws -> V2Envelope {
    guard provider.isAvailable() else { throw Failure.unsupportedProvider }
    guard
      B64U.decodeStrict(inboxId, expectedBytes: 16) != nil,
      B64U.decodeStrict(accountId, expectedBytes: 16) != nil,
      keyEpoch >= 0, keyEpoch <= PqProof.maxSafeInteger,
      keyGeneration >= 1, keyGeneration <= PqProof.maxSafeInteger
    else { throw Failure.invalidContext }
    guard ownerSeed.count == PqProof.seedByteCount else { throw Failure.badKey }
    guard payload.count <= PqProof.maxPayloadBytes else { throw Failure.invalidContext }

    let proofContext = PqProof.Context(
      operation: v2Operation,
      subjectId: inboxId,
      peerId: accountId,
      keyEpoch: keyEpoch,
      keyGeneration: keyGeneration,
      payloadBytes: payload)
    let signingInput: Data
    do {
      signingInput = try PqProof.encodeSigningInput(proofContext)
    } catch {
      throw Failure.invalidContext
    }

    let signature: Data
    do {
      signature = try provider.sign(ownerSeed, signingInput)
    } catch PqProof.Error.unavailable {
      throw Failure.unsupportedProvider
    } catch PqProof.Error.invalidSeedLength {
      throw Failure.badKey
    } catch {
      throw Failure.invalidProof
    }

    guard signature.count == PqProof.signatureByteCount else {
      throw Failure.invalidProof
    }
    let encodedProof = B64U.encode(signature)
    guard encodedProof.count == PqProof.signatureB64uLength else {
      throw Failure.invalidProof
    }

    return V2Envelope(
      protocolVersion: PqProof.protocolVersion,
      accountId: accountId,
      keyEpoch: keyEpoch,
      keyGeneration: keyGeneration,
      payload: B64U.encode(payload),
      proof: encodedProof)
  }

  /// Legacy `inbox/sync` POST carrying `{ payload, signature }`.
  static func request(url: URL, envelope: [String: String]) throws -> URLRequest {
    let body = try JSONSerialization.data(withJSONObject: envelope)
    guard body.count <= maxRequestBytes else { throw Failure.invalidContext }
    return makeRequest(url: url, body: body)
  }

  /// v2 `inbox/sync` POST carrying `{ protocolVersion, accountId, keyEpoch, keyGeneration, payload, proof }`.
  static func v2Request(url: URL, envelope: V2Envelope) throws -> URLRequest {
    guard
      envelope.protocolVersion == PqProof.protocolVersion,
      B64U.decodeStrict(envelope.accountId, expectedBytes: 16) != nil,
      envelope.keyEpoch >= 0, envelope.keyEpoch <= PqProof.maxSafeInteger,
      envelope.keyGeneration >= 1, envelope.keyGeneration <= PqProof.maxSafeInteger,
      let payloadBytes = B64U.decodeStrict(envelope.payload),
      payloadBytes.count <= PqProof.maxPayloadBytes
    else { throw Failure.invalidContext }
    guard B64U.decodeStrict(envelope.proof, expectedBytes: PqProof.signatureByteCount) != nil else {
      throw Failure.invalidProof
    }
    let body = try JSONEncoder().encode(envelope)
    guard body.count <= maxRequestBytes else { throw Failure.invalidContext }
    return makeRequest(url: url, body: body)
  }

  /// Strictly parses and verifies a v2 `inbox/sync` wire JSON body against a
  /// committed dedicated owner public key (failing closed on any shape, field,
  /// context, or signature discrepancy).
  static func verifyV2RequestBody(
    _ body: Data,
    expectedInboxId: String,
    expectedAccountId: String,
    expectedKeyEpoch: Int64,
    expectedKeyGeneration: Int64,
    trustedOwnerPublicKey: Data,
    provider: PqProofProvider = .cryptoKit
  ) throws -> Bool {
    guard provider.isAvailable() else { throw Failure.unsupportedProvider }
    guard
      !body.isEmpty,
      body.count <= maxRequestBytes,
      hasUniqueTopLevelObjectKeys(body),
      trustedOwnerPublicKey.count == PqProof.publicKeyByteCount,
      B64U.decodeStrict(expectedInboxId, expectedBytes: 16) != nil,
      B64U.decodeStrict(expectedAccountId, expectedBytes: 16) != nil,
      expectedKeyEpoch >= 0, expectedKeyEpoch <= PqProof.maxSafeInteger,
      expectedKeyGeneration >= 1, expectedKeyGeneration <= PqProof.maxSafeInteger,
      let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
      Set(json.keys) == v2WireKeys,
      let protocolVersion = strictInt64(json["protocolVersion"]),
      protocolVersion == Int64(PqProof.protocolVersion),
      let accountId = json["accountId"] as? String,
      accountId == expectedAccountId,
      let keyEpoch = strictInt64(json["keyEpoch"]),
      keyEpoch == expectedKeyEpoch,
      let keyGeneration = strictInt64(json["keyGeneration"]),
      keyGeneration == expectedKeyGeneration,
      let payloadB64u = json["payload"] as? String,
      let payloadBytes = B64U.decodeStrict(payloadB64u),
      payloadBytes.count <= PqProof.maxPayloadBytes,
      let proofB64u = json["proof"] as? String,
      let signatureBytes = B64U.decodeStrict(
        proofB64u, expectedBytes: PqProof.signatureByteCount),
      let payloadJson = try? JSONSerialization.jsonObject(with: payloadBytes) as? [String: Any],
      let payloadInboxId = payloadJson["inboxId"] as? String,
      payloadInboxId == expectedInboxId,
      let since = strictInt64(payloadJson["since"]),
      since >= 0, since <= PqProof.maxSafeInteger,
      let ts = strictInt64(payloadJson["ts"]),
      ts >= 0, ts <= PqProof.maxSafeInteger,
      let nonce = payloadJson["nonce"] as? String,
      B64U.decodeStrict(nonce, expectedBytes: 16) != nil
    else { return false }

    let context = PqProof.Context(
      operation: v2Operation,
      subjectId: expectedInboxId,
      peerId: expectedAccountId,
      keyEpoch: expectedKeyEpoch,
      keyGeneration: expectedKeyGeneration,
      payloadBytes: payloadBytes)
    guard let signingInput = try? PqProof.encodeSigningInput(context) else {
      return false
    }
    return try provider.verify(trustedOwnerPublicKey, signingInput, signatureBytes)
  }

  private static func makeRequest(url: URL, body: Data) -> URLRequest {
    var request = URLRequest(url: url, timeoutInterval: 15)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.setValue(clientHeader.value, forHTTPHeaderField: clientHeader.name)
    request.httpBody = body
    return request
  }

  private static func strictInt64(_ value: Any?) -> Int64? {
    guard
      let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let doubleValue = number.doubleValue
    guard doubleValue.isFinite, doubleValue == doubleValue.rounded(),
      let intValue = Int64(exactly: doubleValue)
    else { return nil }
    return intValue
  }

  static func event(
    seq: Int,
    context: AlertContext,
    refused: UserDefaults?,
    session: URLSession = .shared,
    provider: PqProofProvider = .cryptoKit
  ) async throws -> SealedEvent? {
    guard !refusedInboxes(in: refused).contains(context.inboxId) else {
      throw Failure.keyChanged
    }
    guard
      seq > 0,
      Int64(seq) <= PqProof.maxSafeInteger,
      B64U.decodeStrict(context.inboxId, expectedBytes: 16) != nil
    else { throw Failure.invalidContext }
    guard
      let relay = context.relay,
      AlertContext.isValidRelayURL(relay),
      let url = URL(string: "\(relay)/buddies/v1/inbox/sync")
    else { throw Failure.noRelay }

    if case .v2 = context.auth, !provider.isAvailable() {
      throw Failure.unsupportedProvider
    }

    var nonce = Data(count: 16)
    let status = nonce.withUnsafeMutableBytes {
      SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!)
    }
    guard status == errSecSuccess else { throw Failure.badKey }

    let payloadBytes = payload(
      inboxId: context.inboxId,
      since: seq - 1,
      ts: Int64(Date().timeIntervalSince1970 * 1000),
      nonce: nonce)

    let request: URLRequest
    switch context.auth {
    case .legacy(let ownerSeed):
      guard ownerSeed.count == 32 else { throw Failure.badKey }
      let body = try envelope(
        op: "inbox/sync",
        payload: payloadBytes,
        ownerSeed: ownerSeed)
      request = try Self.request(url: url, envelope: body)
    case .v2(let v2):
      let body = try v2Envelope(
        inboxId: context.inboxId,
        accountId: v2.accountId,
        keyEpoch: v2.keyEpoch,
        keyGeneration: v2.keyGeneration,
        payload: payloadBytes,
        ownerSeed: v2.ownerSeed,
        provider: provider)
      request = try Self.v2Request(url: url, envelope: body)
    }

    let (data, response) = try await session.data(for: request)
    let statusCode = (response as? HTTPURLResponse)?.statusCode
    // Sent once: nothing signs for this inbox here again on true key retirement.
    if isKeyChanged(status: statusCode, body: data) {
      refuse(context.inboxId, in: refused)
      throw Failure.keyChanged
    }
    if statusCode == 426 {
      throw Failure.upgradeRequired
    }
    guard
      statusCode == 200,
      data.count <= maxResponseBytes,
      let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      json["ok"] as? Bool == true,
      let events = json["events"] as? [[String: Any]]
    else { throw Failure.rejected }
    return events.lazy
      .first { strictInt64($0["seq"]) == Int64(seq) }
      .flatMap { event in
        guard
          let eventId = event["eventId"] as? String,
          let kind = event["kind"] as? String,
          let blob = event["blob"] as? String
        else { return nil }
        return SealedEvent(
          eventId: eventId, kind: kind, blob: blob, slotId: event["slotId"] as? String)
      }
  }
}
