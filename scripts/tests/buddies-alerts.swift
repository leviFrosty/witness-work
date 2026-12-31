import CryptoKit
import Foundation

/// The Notification Service Extension's Swift against the vectors the app's
/// TypeScript passes: `cryptoVectors.json` for every primitive it uses (CryptoKit
/// against `@noble/*`), `alertVectors.json` for what each event means and how
/// its English alert reads, `interopVectors.json` for canonical CBOR + ML-DSA-65
/// interop, and synthetic Node<->Swift v2 `buddies/inbox/sync` vectors.
@main struct BuddiesAlertTests {
  static var failures = 0
  static var checks = 0

  static func check(_ ok: Bool, _ message: @autoclosure () -> String) {
    checks += 1
    if !ok {
      failures += 1
      FileHandle.standardError.write(Data("✗ \(message())\n".utf8))
    }
  }

  static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
  static func fromHex(_ text: String) -> Data {
    Data(stride(from: 0, to: text.count, by: 2).map {
      let start = text.index(text.startIndex, offsetBy: $0)
      return UInt8(text[start..<text.index(start, offsetBy: 2)], radix: 16)!
    })
  }
  static func counting(_ length: Int, _ start: Int = 0) -> Data {
    Data((0..<length).map { UInt8((start + $0) & 0xff) })
  }

  static func json(_ path: String) -> [String: Any] {
    let data = FileManager.default.contents(atPath: path)!
    return try! JSONSerialization.jsonObject(with: data) as! [String: Any]
  }

  struct InteropSuite: Decodable {
    struct Context: Decodable {
      let operation: String
      let subjectId: String
      let peerId: String?
      let keyEpoch: Int64
      let keyGeneration: Int64
      let payloadHex: String
    }

    struct Proof: Decodable {
      let protocolVersion: Int
      let publicKey: String
      let signature: String
    }

    struct Vector: Decodable {
      let name: String
      let seedHex: String
      let context: Context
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

  struct NodeSyncSuite: Decodable {
    struct Vector: Decodable {
      let name: String
      let ownerSeedHex: String
      let ownerPublicKey: String
      let accountPublicKey: String
      let inboxId: String
      let accountId: String
      let keyEpoch: Int64
      let keyGeneration: Int64
      let since: Int
      let ts: Int64
      let nonceHex: String
      let payloadHex: String
      let signingInputHex: String
      let wireJson: String
    }

    let vectors: [Vector]
  }

  struct EmittedSyncVector: Encodable {
    let name: String
    let ownerPublicKey: String
    let accountPublicKey: String
    let inboxId: String
    let accountId: String
    let keyEpoch: Int64
    let keyGeneration: Int64
    let payloadHex: String
    let signingInputHex: String
    let wireJson: String
  }

  struct EmittedSyncReport: Encodable {
    let vectors: [EmittedSyncVector]
  }

  static func main() async throws {
    let arguments = CommandLine.arguments
    guard arguments.count == 4 || arguments.count == 6 else {
      fatalError(
        "usage: buddies-alerts <cryptoVectors.json> <alertVectors.json> <en-US.json> [<interopVectors.json> <nodeSyncVectors.json>]"
      )
    }
    let crypto = json(arguments[1]) as! [String: String]
    let alerts = json(arguments[2])
    let english = json(arguments[3])

    try primitives(crypto)
    vectors(alerts, english: english)
    wording(english)
    await refusedOwnerKey(crypto)
    strictAlertContextValidation(crypto)
    try pqBoundsAndSizes(crypto)
    await v2FetchAndDowngradeControls(crypto, alerts: alerts)

    var emitted: [EmittedSyncVector] = []
    if arguments.count == 6 {
      try pqSharedInteropVectors(path: arguments[4])
      emitted = try await pqNodeSyncInterop(path: arguments[5])
    }

    if failures > 0 {
      FileHandle.standardError.write(
        Data("\(checks - failures)/\(checks) checks passed (\(failures) failed)\n".utf8))
      exit(1)
    }

    if arguments.count == 6 {
      let reportData = try JSONEncoder().encode(EmittedSyncReport(vectors: emitted))
      FileHandle.standardOutput.write(reportData)
      FileHandle.standardOutput.write(Data([0x0a]))
    } else {
      print("\(checks - failures)/\(checks) checks passed")
    }
  }

  /// CryptoKit and this file's base64url produce the app's exact bytes.
  static func primitives(_ v: [String: String]) throws {
    for length in 0...5 {
      check(
        B64U.encode(counting(length, 0xf8)) == v["b64u.counting\(length)"],
        "base64url of \(length) bytes")
    }
    check(B64U.encode(fromHex("fbefbeffff")) == v["b64u.urlSafe"], "URL-safe alphabet")
    check(B64U.decode("-_-_AAECAw").map(hex) == v["b64u.roundTrip"], "base64url decode")
    check(B64U.decode("ab+c") == nil && B64U.decode("abcde") == nil, "rejects bad base64url")

    // Strict canonical base64url rejects non-zero trailing padding bits.
    let canonical16 = B64U.encode(Data(count: 16))
    check(canonical16 == String(repeating: "A", count: 22), "canonical 16-byte zero id")
    check(B64U.decodeStrict(canonical16, expectedBytes: 16) == Data(count: 16), "strict accepts canonical 16B")
    let nonCanonical16 = String(repeating: "A", count: 21) + "B"
    check(B64U.decode(nonCanonical16)?.count == 16, "loose decode accepts non-canonical trailing bits")
    check(B64U.decodeStrict(nonCanonical16, expectedBytes: 16) == nil, "strict rejects non-canonical 16B")
    let nonCanonical32 = String(repeating: "A", count: 42) + "B"
    check(B64U.decodeStrict(nonCanonical32, expectedBytes: 32) == nil, "strict rejects non-canonical 32B")

    // RFC 8439 2.8.2.
    let aead = try ChaChaPoly.seal(
      Data(
        "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
          .utf8),
      using: SymmetricKey(data: counting(32, 0x80)),
      nonce: ChaChaPoly.Nonce(data: fromHex("070000004041424344454647")),
      authenticating: fromHex("50515253c0c1c2c3c4c5c6c7"))
    check(hex(aead.ciphertext + aead.tag) == v["rfc.aead"], "ChaCha20-Poly1305 (RFC 8439)")

    // A sealed blob: opened, and sealed again to the same bytes.
    let key = fromHex(v["seal.key"]!)
    let opened = SealedBlob.open(key: key, blob: v["seal.blob"]!, aad: v["seal.aad"]!)
    check(opened.flatMap { String(data: $0, encoding: .utf8) } == v["seal.opened"], "opens a sealed blob")
    check(
      try SealedBlob.seal(
        key: key, plaintext: Data(v["seal.opened"]!.utf8), aad: v["seal.aad"]!,
        nonce: counting(12)) == v["seal.blob"],
      "seals the same blob")
    check(SealedBlob.open(key: key, blob: v["seal.blob"]!, aad: v["seal.aad"]! + "x") == nil, "AAD binds")

    // RFC 8032 7.1 TEST 1 and 2: CryptoKit's keys match; its signatures are
    // randomized, so it verifies the RFC's instead of reproducing them.
    let rfc = [
      ("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "", "Test1"),
      ("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb", "72", "Test2"),
    ]
    for (seed, message, name) in rfc {
      let publicKey = try Curve25519.Signing.PrivateKey(rawRepresentation: fromHex(seed)).publicKey
      check(hex(publicKey.rawRepresentation) == v["rfc.ed25519\(name)Pub"], "Ed25519 \(name) key")
      check(
        publicKey.isValidSignature(fromHex(v["rfc.ed25519\(name)Sig"]!), for: fromHex(message)),
        "Ed25519 \(name) signature")
    }

    // The owner key and a signed `inbox/sync` envelope, byte for byte.
    let ownerSeed = fromHex(v["identity.ownerSeed"]!)
    let ownerPub = try Curve25519.Signing.PrivateKey(rawRepresentation: ownerSeed).publicKey
    check(B64U.encode(ownerPub.rawRepresentation) == v["identity.ownerPub"], "owner key")
    let payload = InboxFetch.payload(
      inboxId: v["identity.inboxId"]!, since: 0, ts: 1_790_000_000_000, nonce: Data(count: 16))
    check(B64U.encode(payload) == v["envelope.payload"], "envelope payload bytes")
    let signed = Data("ww-buddies/v1\ninbox/sync\n".utf8) + payload
    check(ownerPub.isValidSignature(B64U.decode(v["envelope.signature"]!)!, for: signed), "verifies the app's envelope")
    let envelope = try InboxFetch.envelope(op: "inbox/sync", payload: payload, ownerSeed: ownerSeed)
    check(envelope["payload"] == v["envelope.payload"], "envelope payload")
    check(
      ownerPub.isValidSignature(B64U.decode(envelope["signature"]!)!, for: signed),
      "the extension's envelope verifies")

    // The fetch: the envelope as JSON, named as the extension's, with no token.
    let request = try InboxFetch.request(
      url: URL(string: "https://relay.example/buddies/v1/inbox/sync")!, envelope: envelope)
    check(request.httpMethod == "POST", "fetch method")
    check(request.value(forHTTPHeaderField: "content-type") == "application/json", "fetch content type")
    check(
      request.value(forHTTPHeaderField: "x-buddies-client") == "notification-service",
      "fetch names the extension")
    check(request.value(forHTTPHeaderField: "authorization") == nil, "fetch sends no token")
    check(
      request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] }
        == envelope,
      "fetch body is the envelope")
  }

  /// After an account key change elsewhere, the relay refuses the old key's
  /// owner-signed `inbox/sync` (401 `key_changed`): the extension sends it
  /// once, keeps the template, and never signs for that inbox again.
  static func refusedOwnerKey(_ v: [String: String]) async {
    let suite = "buddies-alerts-test-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [StubRelay.self]
    let session = URLSession(configuration: configuration)
    let context = AlertContext.decodeStrict(
      from: Data(
        """
        {"v":1,"inboxId":"\(v["identity.inboxId"]!)",
         "ownerSeed":"\(B64U.encode(fromHex(v["identity.ownerSeed"]!)))",
         "buddies":[],"invites":[],"myShares":{},"badgeAlerts":true,"joinAlerts":true,
         "catalog":{"order":[],"oneTime":[]},"relay":"https://relay.example"}
        """.utf8))!
    let fetch = { () async -> Error? in
      do {
        _ = try await InboxFetch.event(seq: 3, context: context, refused: defaults, session: session)
        return nil
      } catch {
        return error
      }
    }

    StubRelay.reset(status: 401, body: Data(#"{"ok":false,"error":"unauthorized","reason":"key_changed"}"#.utf8))
    let first = await fetch()
    check(first as? InboxFetch.Failure == .keyChanged, "a refused owner key is named")
    check(StubRelay.requests == 1, "a refused owner key isn't sent again")
    check(InboxFetch.refusedInboxes(in: defaults) == [context.inboxId], "the refused inbox is kept")
    let second = await fetch()
    check(second as? InboxFetch.Failure == .keyChanged, "the next push names it too")
    check(StubRelay.requests == 1, "the next push sends nothing")

    // Any other 401 is only this fetch's failure: the next push tries again.
    let other = UserDefaults(suiteName: suite + ".other")!
    defer { other.removePersistentDomain(forName: suite + ".other") }
    StubRelay.reset(status: 401, body: Data(#"{"ok":false,"error":"unauthorized"}"#.utf8))
    let plain = await {
      do {
        _ = try await InboxFetch.event(seq: 3, context: context, refused: other, session: session)
        return nil as Error?
      } catch {
        return error
      }
    }()
    check(plain as? InboxFetch.Failure == .rejected, "another 401 is a rejection")
    check(InboxFetch.refusedInboxes(in: other).isEmpty, "another 401 refuses nothing")

    // 426 upgrade_required fails closed without poisoning refusedInboxes.
    StubRelay.reset(status: 426, body: Data(#"{"ok":false,"error":"upgrade_required"}"#.utf8))
    let upgrade = await {
      do {
        _ = try await InboxFetch.event(seq: 3, context: context, refused: other, session: session)
        return nil as Error?
      } catch {
        return error
      }
    }()
    check(upgrade as? InboxFetch.Failure == .upgradeRequired, "legacy 426 fails closed as upgradeRequired")
    check(StubRelay.requests == 1, "legacy 426 does not retry")
    check(InboxFetch.refusedInboxes(in: other).isEmpty, "legacy 426 does not retire inbox key")

    // Refused list cap stays bounded at refusedLimit (4).
    for idx in 1...6 {
      InboxFetch.refuse(B64U.encode(counting(16, idx)), in: other)
    }
    check(InboxFetch.refusedInboxes(in: other).count == InboxFetch.refusedLimit, "refusedInboxes respects cap")
  }

  static func strictAlertContextValidation(_ v: [String: String]) {
    let inboxId = v["identity.inboxId"]!
    let ownerSeed = B64U.encode(fromHex(v["identity.ownerSeed"]!))
    let accountId = B64U.encode(counting(16, 0x42))
    let v2OwnerSeed = B64U.encode(counting(32, 0x77))

    func encodeDict(_ dict: [String: Any]) -> Data {
      try! JSONSerialization.data(withJSONObject: dict)
    }

    let baseLegacy: [String: Any] = [
      "v": 1,
      "inboxId": inboxId,
      "ownerSeed": ownerSeed,
      "buddies": [],
      "invites": [],
      "myShares": [:],
      "badgeAlerts": true,
      "joinAlerts": true,
      "catalog": ["order": [], "oneTime": []],
      "relay": "https://relay.example",
    ]
    let decodedLegacy = AlertContext.decodeStrict(from: encodeDict(baseLegacy))
    check(decodedLegacy != nil, "valid legacy AlertContext decodes")
    if case .legacy(let decodedSeed) = decodedLegacy?.auth {
      check(decodedSeed == fromHex(v["identity.ownerSeed"]!), "legacy auth carries legacy ownerSeed")
    } else {
      check(false, "legacy context must resolve to .legacy auth")
    }

    var baseV2 = baseLegacy
    baseV2["protocolVersion"] = 2
    baseV2["accountId"] = accountId
    baseV2["keyEpoch"] = 0
    baseV2["keyGeneration"] = 1
    baseV2["ownerSeed"] = v2OwnerSeed
    let decodedV2 = AlertContext.decodeStrict(from: encodeDict(baseV2))
    check(decodedV2 != nil, "valid v2 AlertContext decodes")
    if case .v2(let v2Auth) = decodedV2?.auth {
      check(v2Auth.accountId == accountId, "v2 auth accountId")
      check(v2Auth.keyEpoch == 0, "v2 auth keyEpoch 0")
      check(v2Auth.keyGeneration == 1, "v2 auth keyGeneration 1")
      check(v2Auth.ownerSeed == counting(32, 0x77), "v2 auth dedicated ownerSeed")
    } else {
      check(false, "v2 context must resolve to .v2 auth")
    }

    // Max safe integer boundaries for keyEpoch and keyGeneration.
    var maxV2 = baseV2
    maxV2["keyEpoch"] = PqProof.maxSafeInteger
    maxV2["keyGeneration"] = PqProof.maxSafeInteger
    let decodedMaxV2 = AlertContext.decodeStrict(from: encodeDict(maxV2))
    check(decodedMaxV2?.keyEpoch == PqProof.maxSafeInteger, "v2 accepts MAX_SAFE_INTEGER keyEpoch")
    check(decodedMaxV2?.keyGeneration == PqProof.maxSafeInteger, "v2 accepts MAX_SAFE_INTEGER keyGeneration")

    // Unknown or invalid context version `v`.
    for badV: Any in [0, 2, 99, "1", true, NSNull()] {
      var bad = baseLegacy
      bad["v"] = badV
      check(AlertContext.decodeStrict(from: encodeDict(bad)) == nil, "rejects bad v=\(badV)")
    }

    // Unknown or malformed protocolVersion.
    for badPv: Any in [0, 1, 3, "2", true, 2.5, NSNull()] {
      var bad = baseV2
      bad["protocolVersion"] = badPv
      check(AlertContext.decodeStrict(from: encodeDict(bad)) == nil, "rejects bad protocolVersion=\(badPv)")
    }

    // Ambiguous legacy context with stray v2 fields (including null).
    for field in ["accountId", "keyEpoch", "keyGeneration"] {
      var ambiguous = baseLegacy
      ambiguous[field] = NSNull()
      check(AlertContext.decodeStrict(from: encodeDict(ambiguous)) == nil, "rejects legacy with null \(field)")
      ambiguous[field] = field == "accountId" ? accountId : 1
      check(AlertContext.decodeStrict(from: encodeDict(ambiguous)) == nil, "rejects legacy with \(field)")
    }

    // Missing required v2 fields.
    for required in ["accountId", "keyEpoch", "keyGeneration", "ownerSeed"] {
      var missing = baseV2
      missing.removeValue(forKey: required)
      check(AlertContext.decodeStrict(from: encodeDict(missing)) == nil, "rejects v2 missing \(required)")
    }

    // Invalid keyEpoch and keyGeneration bounds/types.
    for badEpoch: Any in [-1, Int64(9_007_199_254_740_992), 1.5, "0", true, NSNull()] {
      var bad = baseV2
      bad["keyEpoch"] = badEpoch
      check(AlertContext.decodeStrict(from: encodeDict(bad)) == nil, "rejects bad keyEpoch=\(badEpoch)")
    }
    for badGen: Any in [0, -1, Int64(9_007_199_254_740_992), 1.5, "1", true, NSNull()] {
      var bad = baseV2
      bad["keyGeneration"] = badGen
      check(AlertContext.decodeStrict(from: encodeDict(bad)) == nil, "rejects bad keyGeneration=\(badGen)")
    }

    // Non-canonical base64url ids/seeds.
    var badAccount = baseV2
    badAccount["accountId"] = String(repeating: "A", count: 21) + "B"
    check(AlertContext.decodeStrict(from: encodeDict(badAccount)) == nil, "rejects non-canonical accountId")
    var badInbox = baseV2
    badInbox["inboxId"] = String(repeating: "A", count: 21) + "B"
    check(AlertContext.decodeStrict(from: encodeDict(badInbox)) == nil, "rejects non-canonical inboxId")
    var badSeed = baseV2
    badSeed["ownerSeed"] = String(repeating: "A", count: 42) + "B"
    check(AlertContext.decodeStrict(from: encodeDict(badSeed)) == nil, "rejects non-canonical ownerSeed")

    // Forbidden root/account/private key fields and unknown fields.
    for forbidden in [
      "rootSeed", "accountKey", "accountSeed", "accountPrivateKey",
      "privateKey", "signingKey", "publicKey", "proof", "signature", "unexpectedKey",
    ] {
      var leaked = baseV2
      leaked[forbidden] = B64U.encode(counting(32, 0x99))
      check(AlertContext.decodeStrict(from: encodeDict(leaked)) == nil, "rejects forbidden key \(forbidden)")
    }

    // Duplicate top-level JSON keys (literal and \uXXXX escaped).
    let duplicateLiteral = Data(
      """
      {"v":1,"protocolVersion":2,"protocolVersion":1,"accountId":"\(accountId)",
       "keyEpoch":0,"keyGeneration":1,"inboxId":"\(inboxId)","ownerSeed":"\(v2OwnerSeed)",
       "buddies":[],"invites":[],"myShares":{},"badgeAlerts":true,"joinAlerts":true,
       "catalog":{"order":[],"oneTime":[]}}
      """.utf8)
    check(AlertContext.decodeStrict(from: duplicateLiteral) == nil, "rejects duplicate literal top-level key")

    let duplicateEscaped = Data(
      """
      {"v":1,"protocolVersion":2,"\\u0070rotocolVersion":2,"accountId":"\(accountId)",
       "keyEpoch":0,"keyGeneration":1,"inboxId":"\(inboxId)","ownerSeed":"\(v2OwnerSeed)",
       "buddies":[],"invites":[],"myShares":{},"badgeAlerts":true,"joinAlerts":true,
       "catalog":{"order":[],"oneTime":[]}}
      """.utf8)
    check(AlertContext.decodeStrict(from: duplicateEscaped) == nil, "rejects duplicate escaped top-level key")

    // Invalid relay URLs and display language.
    for badRelay: Any in ["", "ftp://relay.example", "https://relay.example?a=1", "https://relay.example#x", NSNull()] {
      var bad = baseV2
      bad["relay"] = badRelay
      check(AlertContext.decodeStrict(from: encodeDict(bad)) == nil, "rejects bad relay=\(badRelay)")
    }
    var badDisplay = baseV2
    badDisplay["display"] = ["language": "", "dayFirst": false, "clock24": false]
    check(AlertContext.decodeStrict(from: encodeDict(badDisplay)) == nil, "rejects empty display.language")

    // Max context size boundary: exact maxEncodedBytes passes, +1 fails closed.
    let prefix =
      """
      {"v":1,"protocolVersion":2,"accountId":"\(accountId)","keyEpoch":0,"keyGeneration":1,\
      "inboxId":"\(inboxId)","ownerSeed":"\(v2OwnerSeed)","buddies":[],\
      "invites":[],"myShares":{},"badgeAlerts":true,"joinAlerts":true,\
      "catalog":{"order":["
      """
    let suffix = """
      "],"oneTime":[]}}
      """
    let fillerExact = AlertContext.maxEncodedBytes - prefix.utf8.count - suffix.utf8.count
    let exactMaxData = Data((prefix + String(repeating: "a", count: fillerExact) + suffix).utf8)
    check(exactMaxData.count == AlertContext.maxEncodedBytes, "constructed exact max AlertContext bytes")
    check(AlertContext.decodeStrict(from: exactMaxData) != nil, "accepts AlertContext at exact maxEncodedBytes")

    let oversizedData = Data((prefix + String(repeating: "a", count: fillerExact + 1) + suffix).utf8)
    check(oversizedData.count == AlertContext.maxEncodedBytes + 1, "constructed oversized AlertContext bytes")
    check(AlertContext.decodeStrict(from: oversizedData) == nil, "rejects AlertContext over maxEncodedBytes")
  }

  static func pqBoundsAndSizes(_ v: [String: String]) throws {
    check(PqProof.isCryptoKitAvailable, "CryptoKit ML-DSA-65 is available on macOS 26+")
    let seed = counting(32, 0x31)
    let pub = try PqProof.cryptoKitPublicKey(seed: seed)
    check(pub.count == PqProof.publicKeyByteCount, "ML-DSA-65 public key is 1952 bytes")

    // Exact maxPayloadBytes succeeds; +1 fails closed with payloadTooLarge.
    let maxPayload = Data(repeating: 0x42, count: PqProof.maxPayloadBytes)
    let maxContext = PqProof.Context(
      operation: InboxFetch.v2Operation,
      subjectId: v["identity.inboxId"]!,
      peerId: B64U.encode(counting(16, 0x44)),
      keyEpoch: PqProof.maxSafeInteger,
      keyGeneration: PqProof.maxSafeInteger,
      payloadBytes: maxPayload)
    let maxInput = try PqProof.encodeSigningInput(maxContext)
    check(maxInput.count <= PqProof.maxSigningInputByteCount, "max payload CBOR input fits in ceiling")
    let maxSig = try PqProof.cryptoKitSign(seed: seed, signingInput: maxInput)
    check(maxSig.count == PqProof.signatureByteCount, "max payload signature is 3309 bytes")
    check(
      try PqProof.cryptoKitVerify(publicKey: pub, signingInput: maxInput, signature: maxSig),
      "max payload signature verifies")

    let overPayload = Data(repeating: 0x42, count: PqProof.maxPayloadBytes + 1)
    let overContext = PqProof.Context(
      operation: InboxFetch.v2Operation,
      subjectId: v["identity.inboxId"]!,
      peerId: B64U.encode(counting(16, 0x44)),
      keyEpoch: 0,
      keyGeneration: 1,
      payloadBytes: overPayload)
    do {
      _ = try PqProof.encodeSigningInput(overContext)
      check(false, "oversized payload must throw payloadTooLarge")
    } catch PqProof.Error.payloadTooLarge {
      check(true, "oversized payload rejected")
    }

    // Wrong ML-DSA context fails verification.
    if #available(macOS 26.0, *) {
      let rawKey = try MLDSA65.PrivateKey(seedRepresentation: seed, publicKey: nil)
      let smallInput = try PqProof.encodeSigningInput(
        PqProof.Context(
          operation: InboxFetch.v2Operation,
          subjectId: v["identity.inboxId"]!,
          peerId: B64U.encode(counting(16, 0x44)),
          keyEpoch: 1,
          keyGeneration: 2,
          payloadBytes: Data("{\"test\":1}".utf8)))
      let wrongCtxSig = try rawKey.signature(
        for: smallInput, context: Data("witness-work/pq-proof/other".utf8))
      check(
        try !PqProof.cryptoKitVerify(publicKey: pub, signingInput: smallInput, signature: wrongCtxSig),
        "signature under wrong ML-DSA context fails")
    }
  }

  static func v2FetchAndDowngradeControls(_ v: [String: String], alerts: [String: Any]) async {
    let suite = "buddies-alerts-v2-\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [StubRelay.self]
    let session = URLSession(configuration: configuration)

    let v2OwnerSeed = counting(32, 0x55)
    let v2OwnerPub = try! PqProof.cryptoKitPublicKey(seed: v2OwnerSeed)
    let separateAccountSeed = counting(32, 0xaa)
    let separateAccountPub = try! PqProof.cryptoKitPublicKey(seed: separateAccountSeed)
    let accountId = B64U.encode(counting(16, 0x66))

    var rawContext = alerts["context"] as! [String: Any]
    rawContext["protocolVersion"] = 2
    rawContext["accountId"] = accountId
    rawContext["keyEpoch"] = 3
    rawContext["keyGeneration"] = 5
    rawContext["ownerSeed"] = B64U.encode(v2OwnerSeed)
    rawContext["relay"] = "https://relay.example"
    let context = AlertContext.decodeStrict(
      from: try! JSONSerialization.data(withJSONObject: rawContext))!

    // 1. Happy path: v2 fetch sends exact wire JSON, verifies with dedicated owner pubkey, opens event.
    let cases = alerts["cases"] as! [[String: Any]]
    let planCase = cases.first { ($0["name"] as? String) == "Plan invitation" }!
    let planEvent = planCase["event"] as! [String: Any]
    let syncResponse = try! JSONSerialization.data(withJSONObject: [
      "ok": true,
      "seq": 9,
      "events": [
        [
          "seq": 9,
          "eventId": planEvent["eventId"] as! String,
          "kind": planEvent["kind"] as! String,
          "blob": planEvent["blob"] as! String,
        ]
      ],
    ])
    StubRelay.reset(status: 200, body: syncResponse)
    do {
      let fetched = try await InboxFetch.event(
        seq: 9, context: context, refused: defaults, session: session)
      check(fetched?.eventId == planEvent["eventId"] as? String, "v2 fetch returns matching event")
      check(StubRelay.requests == 1, "v2 fetch sends exactly one request")
      check(
        StubRelay.lastRequest?.url?.absoluteString == "https://relay.example/buddies/v1/inbox/sync",
        "v2 fetch keeps existing inbox/sync path")
      check(
        StubRelay.lastRequest?.value(forHTTPHeaderField: "x-buddies-client") == "notification-service",
        "v2 fetch sets notification-service client header")
      check(
        StubRelay.lastRequest?.value(forHTTPHeaderField: "authorization") == nil,
        "v2 fetch sends no bearer token")
      let capturedBody = StubRelay.lastBody ?? Data()
      let bodyJson = (try? JSONSerialization.jsonObject(with: capturedBody) as? [String: Any]) ?? [:]
      check(
        Set(bodyJson.keys) == ["protocolVersion", "accountId", "keyEpoch", "keyGeneration", "payload", "proof"],
        "v2 fetch sends exact 6-key wire JSON")
      check(
        try InboxFetch.verifyV2RequestBody(
          capturedBody,
          expectedInboxId: context.inboxId,
          expectedAccountId: accountId,
          expectedKeyEpoch: 3,
          expectedKeyGeneration: 5,
          trustedOwnerPublicKey: v2OwnerPub),
        "v2 fetch wire body verifies against dedicated owner public key")
      check(
        try !InboxFetch.verifyV2RequestBody(
          capturedBody,
          expectedInboxId: context.inboxId,
          expectedAccountId: accountId,
          expectedKeyEpoch: 3,
          expectedKeyGeneration: 5,
          trustedOwnerPublicKey: separateAccountPub),
        "v2 fetch wire body never verifies under account signing key")
      if let fetched {
        let outcome = describe(context: context, event: fetched)
        if case .alert(.share("invite", "plan", "Zoë 王", _)) = outcome {
          check(true, "v2 fetched event opens and describes identically")
        } else {
          check(false, "unexpected outcome for v2 fetched event: \(outcome)")
        }
      }
    } catch {
      check(false, "v2 happy path failed: \(error)")
    }

    // 2. Unsupported iOS/provider fails closed with zero network requests and no legacy fallback.
    StubRelay.reset(status: 200, body: syncResponse)
    do {
      _ = try await InboxFetch.event(
        seq: 9, context: context, refused: defaults, session: session, provider: .unavailable)
      check(false, "unavailable provider must fail closed")
    } catch let failure as InboxFetch.Failure {
      check(failure == .unsupportedProvider, "unavailable provider throws .unsupportedProvider")
      check(StubRelay.requests == 0, "unavailable provider makes zero network requests")
      check(InboxFetch.refusedInboxes(in: defaults).isEmpty, "unavailable provider does not refuse inbox")
    } catch {
      check(false, "unexpected error for unavailable provider: \(error)")
    }

    // 3. Faulty provider returning empty or wrong-length proof fails closed with zero network requests.
    for badSigLen in [0, 64, 3308, 3310] {
      let faultyProvider = PqProofProvider(
        isAvailable: { true },
        publicKey: { _ in v2OwnerPub },
        sign: { _, _ in Data(repeating: 0x11, count: badSigLen) },
        verify: { _, _, _ in false })
      StubRelay.reset(status: 200, body: syncResponse)
      do {
        _ = try await InboxFetch.event(
          seq: 9, context: context, refused: defaults, session: session, provider: faultyProvider)
        check(false, "faulty provider sigLen=\(badSigLen) must fail closed")
      } catch let failure as InboxFetch.Failure {
        check(failure == .invalidProof, "faulty provider sigLen=\(badSigLen) throws .invalidProof")
        check(StubRelay.requests == 0, "faulty provider sigLen=\(badSigLen) sends no request")
      } catch {
        check(false, "unexpected error for faulty provider: \(error)")
      }
    }

    // 4. Server 426 upgrade_required on v2 fails closed, never retries legacy, never poisons refusedInboxes.
    StubRelay.reset(status: 426, body: Data(#"{"ok":false,"error":"upgrade_required"}"#.utf8))
    do {
      _ = try await InboxFetch.event(seq: 9, context: context, refused: defaults, session: session)
      check(false, "v2 426 must fail closed")
    } catch let failure as InboxFetch.Failure {
      check(failure == .upgradeRequired, "v2 426 throws .upgradeRequired")
      check(StubRelay.requests == 1, "v2 426 never retries with legacy")
      check(InboxFetch.refusedInboxes(in: defaults).isEmpty, "v2 426 does not mark key retired")
    } catch {
      check(false, "unexpected error for v2 426: \(error)")
    }

    // 5. Other server refusals on v2 fail closed without legacy retry or refusedInboxes poisoning.
    for status in [400, 401, 403, 404, 409, 500, 503] {
      StubRelay.reset(status: status, body: Data(#"{"ok":false,"error":"refused"}"#.utf8))
      do {
        _ = try await InboxFetch.event(seq: 9, context: context, refused: defaults, session: session)
        check(false, "v2 status \(status) must fail closed")
      } catch let failure as InboxFetch.Failure {
        check(failure == .rejected, "v2 status \(status) throws .rejected")
        check(StubRelay.requests == 1, "v2 status \(status) never retries legacy")
        check(InboxFetch.refusedInboxes(in: defaults).isEmpty, "v2 status \(status) does not poison refusedInboxes")
      } catch {
        check(false, "unexpected error for v2 status \(status): \(error)")
      }
    }

    // 6. True retired-key refusal (401 key_changed) persists refused inbox and blocks future fetches.
    StubRelay.reset(status: 401, body: Data(#"{"ok":false,"error":"unauthorized","reason":"key_changed"}"#.utf8))
    do {
      _ = try await InboxFetch.event(seq: 9, context: context, refused: defaults, session: session)
      check(false, "v2 401 key_changed must throw .keyChanged")
    } catch let failure as InboxFetch.Failure {
      check(failure == .keyChanged, "v2 401 key_changed throws .keyChanged")
      check(StubRelay.requests == 1, "v2 401 key_changed sends once")
      check(InboxFetch.refusedInboxes(in: defaults) == [context.inboxId], "v2 401 key_changed records refused inbox")
    } catch {
      check(false, "unexpected error for v2 key_changed: \(error)")
    }
    do {
      _ = try await InboxFetch.event(seq: 10, context: context, refused: defaults, session: session)
      check(false, "subsequent push after v2 key_changed must fail immediately")
    } catch let failure as InboxFetch.Failure {
      check(failure == .keyChanged, "subsequent push throws .keyChanged")
      check(StubRelay.requests == 1, "subsequent push makes no network request")
    } catch {
      check(false, "unexpected error after v2 key_changed: \(error)")
    }
  }

  /// Verifies exact canonical CBOR + ML-DSA-65 interop against `shared/pq/interopVectors.json`.
  static func pqSharedInteropVectors(path: String) throws {
    let raw = try Data(contentsOf: URL(fileURLWithPath: path))
    let suite = try JSONDecoder().decode(InteropSuite.self, from: raw)
    check(suite.protocolVersion == 2, "interop suite protocolVersion == 2")
    check(suite.algorithm == PqProof.algorithm, "interop suite algorithm")
    check(suite.mlDsaContext == PqProof.mlDsaContextString, "interop suite mlDsaContext")
    check(suite.vectors.count >= 3, "interop suite has >= 3 vectors")

    for vector in suite.vectors {
      let seed = fromHex(vector.seedHex)
      let payloadBytes = fromHex(vector.context.payloadHex)
      let ctx = PqProof.Context(
        operation: vector.context.operation,
        subjectId: vector.context.subjectId,
        peerId: vector.context.peerId,
        keyEpoch: vector.context.keyEpoch,
        keyGeneration: vector.context.keyGeneration,
        payloadBytes: payloadBytes)
      let encoded = try PqProof.encodeSigningInput(ctx)
      check(
        hex(encoded) == vector.signingInputHex,
        "\(vector.name): Swift CBOR signing input matches shared/pq/proofs.ts byte-for-byte")
      let derivedPub = try PqProof.cryptoKitPublicKey(seed: seed)
      check(
        B64U.encode(derivedPub) == vector.expectedPublicKey,
        "\(vector.name): CryptoKit derived public key matches fixture")
      let fixtureSig = B64U.decodeStrict(vector.proof.signature, expectedBytes: PqProof.signatureByteCount)!
      check(
        try PqProof.cryptoKitVerify(publicKey: derivedPub, signingInput: encoded, signature: fixtureSig),
        "\(vector.name): CryptoKit verifies Node fixture signature")
      var flippedSig = fixtureSig
      flippedSig[0] ^= 0x01
      check(
        try !PqProof.cryptoKitVerify(publicKey: derivedPub, signingInput: encoded, signature: flippedSig),
        "\(vector.name): flipped signature rejected")
    }
  }

  /// Bidirectional Node <-> Swift verification of synthetic v2 `buddies/inbox/sync` wire JSON.
  static func pqNodeSyncInterop(path: String) async throws -> [EmittedSyncVector] {
    let raw = try Data(contentsOf: URL(fileURLWithPath: path))
    let suite = try JSONDecoder().decode(NodeSyncSuite.self, from: raw)
    check(suite.vectors.count >= 3, "node sync suite has >= 3 vectors")

    var emitted: [EmittedSyncVector] = []
    for vector in suite.vectors {
      let ownerSeed = fromHex(vector.ownerSeedHex)
      let ownerPub = try PqProof.cryptoKitPublicKey(seed: ownerSeed)
      let accountPub = B64U.decodeStrict(vector.accountPublicKey, expectedBytes: PqProof.publicKeyByteCount)!
      check(
        B64U.encode(ownerPub) == vector.ownerPublicKey,
        "\(vector.name): Swift derived owner public key matches Node")

      let payloadBytes = InboxFetch.payload(
        inboxId: vector.inboxId,
        since: vector.since,
        ts: vector.ts,
        nonce: fromHex(vector.nonceHex))
      check(
        hex(payloadBytes) == vector.payloadHex,
        "\(vector.name): InboxFetch.payload matches Node bytes")

      let proofCtx = PqProof.Context(
        operation: InboxFetch.v2Operation,
        subjectId: vector.inboxId,
        peerId: vector.accountId,
        keyEpoch: vector.keyEpoch,
        keyGeneration: vector.keyGeneration,
        payloadBytes: payloadBytes)
      let signingInput = try PqProof.encodeSigningInput(proofCtx)
      check(
        hex(signingInput) == vector.signingInputHex,
        "\(vector.name): buddies/inbox/sync CBOR signing input matches Node byte-for-byte")

      // Node -> Swift verification: valid Node wire JSON verifies.
      let nodeWireData = Data(vector.wireJson.utf8)
      check(
        try InboxFetch.verifyV2RequestBody(
          nodeWireData,
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): Swift verifies Node-signed v2 wire JSON")

      // Separate account public key MUST NOT verify dedicated owner proof.
      check(
        try !InboxFetch.verifyV2RequestBody(
          nodeWireData,
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: accountPub),
        "\(vector.name): account public key fails verification")

      // Mutated/missing proof, context mismatch, and extra fields MUST fail closed.
      let baseObj = try JSONSerialization.jsonObject(with: nodeWireData) as! [String: Any]
      var missingProof = baseObj
      missingProof.removeValue(forKey: "proof")
      check(
        try !InboxFetch.verifyV2RequestBody(
          JSONSerialization.data(withJSONObject: missingProof),
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): missing proof fails closed")

      var emptyProof = baseObj
      emptyProof["proof"] = ""
      check(
        try !InboxFetch.verifyV2RequestBody(
          JSONSerialization.data(withJSONObject: emptyProof),
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): empty proof fails closed")

      var flippedSigBytes = B64U.decodeStrict(
        baseObj["proof"] as! String, expectedBytes: PqProof.signatureByteCount)!
      flippedSigBytes[17] ^= 0x04
      var changedProof = baseObj
      changedProof["proof"] = B64U.encode(flippedSigBytes)
      check(
        try !InboxFetch.verifyV2RequestBody(
          JSONSerialization.data(withJSONObject: changedProof),
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): changed proof fails closed")

      var extraKey = baseObj
      extraKey["publicKey"] = vector.ownerPublicKey
      check(
        try !InboxFetch.verifyV2RequestBody(
          JSONSerialization.data(withJSONObject: extraKey),
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): extra publicKey field fails closed")

      var legacyDowngrade = baseObj
      legacyDowngrade["protocolVersion"] = 1
      check(
        try !InboxFetch.verifyV2RequestBody(
          JSONSerialization.data(withJSONObject: legacyDowngrade),
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): protocolVersion=1 fails closed")

      check(
        try !InboxFetch.verifyV2RequestBody(
          nodeWireData,
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch == 0 ? 1 : vector.keyEpoch - 1,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): mismatched keyEpoch fails closed")

      check(
        try !InboxFetch.verifyV2RequestBody(
          nodeWireData,
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration == 1 ? 2 : vector.keyGeneration - 1,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): mismatched keyGeneration fails closed")

      // Swift -> Node: generate fresh CryptoKit v2 envelope + wire request JSON.
      let swiftEnv = try InboxFetch.v2Envelope(
        inboxId: vector.inboxId,
        accountId: vector.accountId,
        keyEpoch: vector.keyEpoch,
        keyGeneration: vector.keyGeneration,
        payload: payloadBytes,
        ownerSeed: ownerSeed)
      let swiftReq = try InboxFetch.v2Request(
        url: URL(string: "https://relay.example/buddies/v1/inbox/sync")!,
        envelope: swiftEnv)
      let swiftBody = swiftReq.httpBody!
      check(
        try InboxFetch.verifyV2RequestBody(
          swiftBody,
          expectedInboxId: vector.inboxId,
          expectedAccountId: vector.accountId,
          expectedKeyEpoch: vector.keyEpoch,
          expectedKeyGeneration: vector.keyGeneration,
          trustedOwnerPublicKey: ownerPub),
        "\(vector.name): Swift self-verifies emitted v2 wire JSON")

      emitted.append(
        EmittedSyncVector(
          name: vector.name,
          ownerPublicKey: B64U.encode(ownerPub),
          accountPublicKey: vector.accountPublicKey,
          inboxId: vector.inboxId,
          accountId: vector.accountId,
          keyEpoch: vector.keyEpoch,
          keyGeneration: vector.keyGeneration,
          payloadHex: hex(payloadBytes),
          signingInputHex: hex(signingInput),
          wireJson: String(data: swiftBody, encoding: .utf8)!))
    }
    return emitted
  }

  /// English strings, from the app's source of truth.
  static func lookup(_ english: [String: Any]) -> (String) -> String {
    { key in english[key] as? String ?? key }
  }

  /// `describeBuddyEvent` and `buddyAlertText` agree on every vector.
  static func vectors(_ vectors: [String: Any], english: [String: Any]) {
    let display = vectors["display"] as! [String: Any]
    let wording = AlertWording(
      string: lookup(english),
      language: display["language"] as! String,
      dayFirst: display["dayFirst"] as! Bool,
      clock24: display["clock24"] as! Bool)
    for item in vectors["cases"] as! [[String: Any]] {
      let name = item["name"] as! String
      var context = vectors["context"] as! [String: Any]
      for (key, value) in item["context"] as? [String: Any] ?? [:] { context[key] = value }
      let decoded = AlertContext.decodeStrict(
        from: try! JSONSerialization.data(withJSONObject: context))!
      let event = item["event"] as! [String: Any]
      let outcome = describe(
        context: decoded,
        event: SealedEvent(
          eventId: event["eventId"] as! String,
          kind: event["kind"] as! String,
          blob: event["blob"] as! String,
          slotId: event["slotId"] as? String))
      let expected = item["outcome"] as! [String: Any]
      check(
        NSDictionary(dictionary: json(outcome)).isEqual(to: expected),
        "\(name): \(json(outcome)) ≠ \(expected)")
      guard case .alert(let alert) = outcome, let text = item["text"] as? [String: String] else {
        check(item["text"] == nil, "\(name): expected text")
        continue
      }
      let actual = wording.text(for: alert)
      check(
        actual == AlertText(title: text["title"]!, body: text["body"]),
        "\(name): \(actual) ≠ \(text)")
    }
  }

  /// Days and times in other conventions, and placeholders filled once.
  static func wording(_ english: [String: Any]) {
    let when = AlertWhen(d: "2026-10-10", s: 870)
    let german = AlertWording(string: lookup(english), language: "de-de", dayFirst: true, clock24: true)
    check(german.when(when) == "Sa., 10 Okt. · 14:30", "German day-first, 24-hour: \(german.when(when))")
    let british = AlertWording(string: lookup(english), language: "en-gb", dayFirst: true, clock24: true)
    check(british.when(when) == "Sat, 10 Oct · 14:30", "British: \(british.when(when))")
    let us = AlertWording(string: lookup(english), language: "en-us", dayFirst: false, clock24: false)
    check(us.when(AlertWhen(d: "2026-10-10", s: nil)) == "Sat, Oct 10", "no start time")
    check(us.when(AlertWhen(d: "2026-10-10", s: 0)) == "Sat, Oct 10 · 12:00 AM", "midnight")
    check(
      us.text(for: .paired(name: "{{name}} {{when}}")).title
        == "You and {{name}} {{when}} are buddies now",
      "a name is never filled in again")
  }

  /// An outcome in the shape `describeBuddyEvent` returns it.
  static func json(_ outcome: AlertOutcome) -> [String: Any] {
    func when(_ value: AlertWhen?) -> [String: Any] {
      guard let value else { return [:] }
      var out: [String: Any] = ["d": value.d]
      if let s = value.s { out["s"] = s }
      return ["when": out]
    }
    func badge(_ value: SharedBadge) -> [String: Any] {
      value.l.map { ["c": value.c, "l": $0] } ?? ["c": value.c]
    }
    switch outcome {
    case .quiet: return ["quiet": true]
    case .failed(let reason): return ["failed": reason]
    case .alert(let alert):
      var body: [String: Any]
      switch alert {
      case .claimed(let name): body = ["type": "claimed", "name": name]
      case .paired(let name): body = ["type": "paired", "name": name]
      case .reconnect(let name): body = ["type": "reconnect", "name": name]
      case .share(let action, let shareType, let name, let w):
        body = ["type": "share", "action": action, "shareType": shareType, "name": name]
          .merging(when(w)) { a, _ in a }
      case .reply(let reply, let name, let shareType, let w):
        body = ["type": "reply", "reply": reply, "name": name].merging(when(w)) { a, _ in a }
        if let shareType { body["shareType"] = shareType }
      case .joinRequest(let name, let w):
        body = ["type": "joinRequest", "name": name].merging(when(w)) { a, _ in a }
      case .badge(let name, let badges):
        body = ["type": "badge", "name": name, "badges": badges.map(badge)]
      case .badgeReaction(let name, let reaction, let b):
        body = ["type": "badgeReaction", "name": name, "reaction": reaction, "badge": badge(b)]
      case .carInvite(let name): body = ["type": "carInvite", "name": name]
      case .carJoined(let name): body = ["type": "carJoined", "name": name]
      }
      return ["alert": body]
    }
  }
}

/// Answers every request with `answer`, counting and capturing the last request/body.
final class StubRelay: URLProtocol {
  nonisolated(unsafe) static var answer: (Int, Data) = (200, Data())
  nonisolated(unsafe) static var requests = 0
  nonisolated(unsafe) static var lastRequest: URLRequest?
  nonisolated(unsafe) static var lastBody: Data?

  static func reset(status: Int, body: Data) {
    answer = (status, body)
    requests = 0
    lastRequest = nil
    lastBody = nil
  }

  private static func readBody(of request: URLRequest) -> Data? {
    if let body = request.httpBody { return body }
    guard let stream = request.httpBodyStream else { return nil }
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while stream.hasBytesAvailable {
      let read = stream.read(&buffer, maxLength: buffer.count)
      if read <= 0 { break }
      data.append(buffer, count: read)
    }
    return data
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    Self.requests += 1
    Self.lastRequest = request
    Self.lastBody = Self.readBody(of: request)
    let response = HTTPURLResponse(
      url: request.url!, statusCode: Self.answer.0, httpVersion: nil,
      headerFields: ["content-type": "application/json"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Self.answer.1)
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}
