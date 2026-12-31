import CryptoKit
import Foundation

// Named Buddies alerts: opens the sealed event a push carries and says what it
// means. Mirrors `describeBuddyEvent` in `src/features/buddies/lib/pushAlerts.ts`
// and passes the same vectors (`testing/alertVectors.json`, checked by
// `scripts/tests/buddies-alerts.swift`). Foundation and CryptoKit only, so the
// tests compile it on macOS.

// MARK: - Wire encoding and sealed blobs

/// Unpadded base64url, the only binary encoding on the Buddies wire.
enum B64U {
  static func decode(_ text: String) -> Data? {
    guard
      text.count % 4 != 1,
      text.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
    else { return nil }
    var base64 = text.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
    return Data(base64Encoded: base64)
  }

  /// Strict canonical unpadded base64url: rejects non-zero trailing bits and
  /// checks exact byte length when provided.
  static func decodeStrict(_ text: String, expectedBytes: Int? = nil) -> Data? {
    if let expectedBytes {
      guard expectedBytes >= 0, text.count == expectedLength(forByteCount: expectedBytes) else {
        return nil
      }
    }
    guard let data = decode(text), encode(data) == text else { return nil }
    if let expectedBytes, data.count != expectedBytes { return nil }
    return data
  }

  static func expectedLength(forByteCount byteCount: Int) -> Int {
    let fullGroups = (byteCount / 3) * 4
    let remainder = byteCount % 3
    return remainder == 0 ? fullGroups : fullGroups + remainder + 1
  }

  static func encode(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

/// `b64u(0x01 ‖ nonce[12] ‖ ciphertext ‖ tag[16])`, ChaCha20-Poly1305 with a
/// UTF-8 AAD string (docs/buddies-protocol.md, "Sealed blobs").
enum SealedBlob {
  static func open(key: Data, blob: String, aad: String) -> Data? {
    guard
      key.count == 32,
      let bytes = B64U.decode(blob),
      bytes.count >= 1 + 12 + 16,
      bytes.first == 1,
      let box = try? ChaChaPoly.SealedBox(combined: Data(bytes.dropFirst()))
    else { return nil }
    return try? ChaChaPoly.open(box, using: SymmetricKey(data: key), authenticating: Data(aad.utf8))
  }

  static func seal(key: Data, plaintext: Data, aad: String, nonce: Data) throws -> String {
    let box = try ChaChaPoly.seal(
      plaintext,
      using: SymmetricKey(data: key),
      nonce: ChaChaPoly.Nonce(data: nonce),
      authenticating: Data(aad.utf8)
    )
    return B64U.encode(Data([1]) + box.combined)
  }
}

enum Aad {
  static func claim(_ inviteId: String) -> String { "ww-buddies/v1/invite-claim|\(inviteId)" }
  static func event(_ inboxId: String, _ slotId: String, _ eventId: String) -> String {
    "ww-buddies/v1/event|\(inboxId)|\(slotId)|\(eventId)"
  }
}

// MARK: - What the app hands over

/// A shared Plan or Follow-up's type, day, and start, as its sender wrote them.
struct ShareWhen: Decodable, Equatable {
  let t: String
  let d: String
  let s: Int?
}

/// `BuddyAlertContext` from the app, plus what only the extension needs: where
/// to fetch an event too big for the push, and how to write dates.
struct AlertContext: Decodable {
  static let maxEncodedBytes = 256 * 1024
  static let maxSafeInteger: Int64 = 9_007_199_254_740_991

  struct V2Auth: Equatable {
    let accountId: String
    let keyEpoch: Int64
    let keyGeneration: Int64
    let ownerSeed: Data
  }

  enum Auth: Equatable {
    case legacy(ownerSeed: Data)
    case v2(V2Auth)
  }

  struct Buddy: Decodable {
    let slot: String
    let key: String
    let name: String
    let joinMuted: Bool?
    let badgeMuted: Bool?
    let shares: [String: ShareWhen]?
  }

  struct Invite: Decodable {
    let id: String
    let key: String
  }

  struct Catalog: Decodable {
    let order: [String]
    let oneTime: [String]
  }

  struct Display: Decodable {
    /// The app's language (`en-us`), which may differ from the system's.
    let language: String
    let dayFirst: Bool
    let clock24: Bool
  }

  let v: Int
  let inboxId: String
  /// Signs `inbox/sync` to fetch an event too big for the push (legacy Ed25519
  /// seed when `protocolVersion` is absent; dedicated v2 ML-DSA-65 owner seed
  /// when `protocolVersion == 2`).
  let ownerSeed: String
  let protocolVersion: Int?
  let accountId: String?
  let keyEpoch: Int64?
  let keyGeneration: Int64?
  let auth: Auth
  let buddies: [Buddy]
  let invites: [Invite]
  let myShares: [String: ShareWhen]
  let badgeAlerts: Bool
  let joinAlerts: Bool
  let catalog: Catalog
  let relay: String?
  let display: Display?

  private enum CodingKeys: String, CodingKey {
    case v, inboxId, ownerSeed
    case protocolVersion, accountId, keyEpoch, keyGeneration
    case buddies, invites, myShares, badgeAlerts, joinAlerts, catalog
    case relay, display
  }

  private struct DynamicCodingKey: CodingKey {
    var stringValue: String
    var intValue: Int?

    init?(stringValue: String) {
      self.stringValue = stringValue
      self.intValue = nil
    }

    init?(intValue: Int) {
      self.stringValue = String(intValue)
      self.intValue = intValue
    }
  }

  private static let allowedBaseKeys: Set<String> = [
    "v", "inboxId", "ownerSeed", "buddies", "invites", "myShares",
    "badgeAlerts", "joinAlerts", "catalog", "relay", "display",
  ]

  private static let v2AuthKeys: Set<String> = [
    "protocolVersion", "accountId", "keyEpoch", "keyGeneration",
  ]

  private static let allowedAllKeys: Set<String> = allowedBaseKeys.union(v2AuthKeys)

  static func decodeStrict(from data: Data) -> AlertContext? {
    guard !data.isEmpty, data.count <= maxEncodedBytes else { return nil }
    guard hasUniqueTopLevelObjectKeys(data) else { return nil }
    return try? JSONDecoder().decode(AlertContext.self, from: data)
  }

  static func isValidRelayURL(_ text: String) -> Bool {
    guard
      !text.isEmpty,
      text.allSatisfy({ !$0.isWhitespace && !$0.isNewline }),
      let components = URLComponents(string: text),
      let scheme = components.scheme?.lowercased(),
      scheme == "https" || scheme == "http",
      let host = components.host, !host.isEmpty,
      components.query == nil,
      components.fragment == nil,
      URL(string: "\(text)/buddies/v1/inbox/sync") != nil
    else { return false }
    return true
  }

  private static func isValidShareWhen(_ share: ShareWhen) -> Bool {
    guard share.t == "plan" || share.t == "followUp" else { return false }
    guard day(share.d) != nil else { return false }
    if let s = share.s, !(0...1439).contains(s) { return false }
    return true
  }

  init(from decoder: Decoder) throws {
    let rawContainer = try decoder.container(keyedBy: DynamicCodingKey.self)
    let rawKeys = Set(rawContainer.allKeys.map(\.stringValue))
    guard rawKeys.isSubset(of: Self.allowedAllKeys) else {
      throw DecodingError.dataCorrupted(
        DecodingError.Context(
          codingPath: decoder.codingPath,
          debugDescription: "Unknown AlertContext key"))
    }

    let container = try decoder.container(keyedBy: CodingKeys.self)
    let v = try container.decode(Int.self, forKey: .v)
    guard v == 1 else {
      throw DecodingError.dataCorruptedError(
        forKey: .v, in: container, debugDescription: "Unsupported AlertContext version")
    }

    let inboxId = try container.decode(String.self, forKey: .inboxId)
    guard B64U.decodeStrict(inboxId, expectedBytes: 16) != nil else {
      throw DecodingError.dataCorruptedError(
        forKey: .inboxId, in: container, debugDescription: "Invalid inboxId")
    }

    let ownerSeed = try container.decode(String.self, forKey: .ownerSeed)
    guard let ownerSeedBytes = B64U.decodeStrict(ownerSeed, expectedBytes: 32) else {
      throw DecodingError.dataCorruptedError(
        forKey: .ownerSeed, in: container, debugDescription: "Invalid ownerSeed")
    }

    let auth: Auth
    let protocolVersion: Int?
    let accountId: String?
    let keyEpoch: Int64?
    let keyGeneration: Int64?

    if rawKeys.contains("protocolVersion") {
      let decodedVersion = try container.decode(Int.self, forKey: .protocolVersion)
      guard decodedVersion == 2 else {
        throw DecodingError.dataCorruptedError(
          forKey: .protocolVersion, in: container, debugDescription: "Unsupported protocolVersion")
      }
      let decodedAccountId = try container.decode(String.self, forKey: .accountId)
      guard B64U.decodeStrict(decodedAccountId, expectedBytes: 16) != nil else {
        throw DecodingError.dataCorruptedError(
          forKey: .accountId, in: container, debugDescription: "Invalid accountId")
      }
      let decodedEpoch = try container.decode(Int64.self, forKey: .keyEpoch)
      guard decodedEpoch >= 0 && decodedEpoch <= Self.maxSafeInteger else {
        throw DecodingError.dataCorruptedError(
          forKey: .keyEpoch, in: container, debugDescription: "Invalid keyEpoch")
      }
      let decodedGeneration = try container.decode(Int64.self, forKey: .keyGeneration)
      guard decodedGeneration >= 1 && decodedGeneration <= Self.maxSafeInteger else {
        throw DecodingError.dataCorruptedError(
          forKey: .keyGeneration, in: container, debugDescription: "Invalid keyGeneration")
      }
      protocolVersion = decodedVersion
      accountId = decodedAccountId
      keyEpoch = decodedEpoch
      keyGeneration = decodedGeneration
      auth = .v2(
        V2Auth(
          accountId: decodedAccountId,
          keyEpoch: decodedEpoch,
          keyGeneration: decodedGeneration,
          ownerSeed: ownerSeedBytes))
    } else {
      guard
        !rawKeys.contains("accountId"),
        !rawKeys.contains("keyEpoch"),
        !rawKeys.contains("keyGeneration")
      else {
        throw DecodingError.dataCorrupted(
          DecodingError.Context(
            codingPath: decoder.codingPath,
            debugDescription: "Ambiguous AlertContext auth fields"))
      }
      protocolVersion = nil
      accountId = nil
      keyEpoch = nil
      keyGeneration = nil
      auth = .legacy(ownerSeed: ownerSeedBytes)
    }

    let buddies = try container.decode([Buddy].self, forKey: .buddies)
    for buddy in buddies {
      guard
        B64U.decodeStrict(buddy.slot, expectedBytes: 16) != nil,
        B64U.decodeStrict(buddy.key, expectedBytes: 32) != nil
      else {
        throw DecodingError.dataCorruptedError(
          forKey: .buddies, in: container, debugDescription: "Invalid buddy entry")
      }
      if let shares = buddy.shares {
        for share in shares.values where !Self.isValidShareWhen(share) {
          throw DecodingError.dataCorruptedError(
            forKey: .buddies, in: container, debugDescription: "Invalid buddy share")
        }
      }
    }

    let invites = try container.decode([Invite].self, forKey: .invites)
    for invite in invites {
      guard
        B64U.decodeStrict(invite.id, expectedBytes: 16) != nil,
        B64U.decodeStrict(invite.key, expectedBytes: 32) != nil
      else {
        throw DecodingError.dataCorruptedError(
          forKey: .invites, in: container, debugDescription: "Invalid invite entry")
      }
    }

    let myShares = try container.decode([String: ShareWhen].self, forKey: .myShares)
    for share in myShares.values where !Self.isValidShareWhen(share) {
      throw DecodingError.dataCorruptedError(
        forKey: .myShares, in: container, debugDescription: "Invalid share entry")
    }

    let badgeAlerts = try container.decode(Bool.self, forKey: .badgeAlerts)
    let joinAlerts = try container.decode(Bool.self, forKey: .joinAlerts)
    let catalog = try container.decode(Catalog.self, forKey: .catalog)

    let relay: String?
    if rawKeys.contains("relay") {
      let decodedRelay = try container.decode(String.self, forKey: .relay)
      guard Self.isValidRelayURL(decodedRelay) else {
        throw DecodingError.dataCorruptedError(
          forKey: .relay, in: container, debugDescription: "Invalid relay URL")
      }
      relay = decodedRelay
    } else {
      relay = nil
    }

    let display: Display?
    if rawKeys.contains("display") {
      let decodedDisplay = try container.decode(Display.self, forKey: .display)
      guard !decodedDisplay.language.isEmpty else {
        throw DecodingError.dataCorruptedError(
          forKey: .display, in: container, debugDescription: "Invalid display language")
      }
      display = decodedDisplay
    } else {
      display = nil
    }

    self.v = v
    self.inboxId = inboxId
    self.ownerSeed = ownerSeed
    self.protocolVersion = protocolVersion
    self.accountId = accountId
    self.keyEpoch = keyEpoch
    self.keyGeneration = keyGeneration
    self.auth = auth
    self.buddies = buddies
    self.invites = invites
    self.myShares = myShares
    self.badgeAlerts = badgeAlerts
    self.joinAlerts = joinAlerts
    self.catalog = catalog
    self.relay = relay
    self.display = display
  }
}

/// Verifies that a UTF-8 JSON object has no duplicate top-level keys (even
/// under `\uXXXX` escapes), rejecting ambiguous inputs before `JSONDecoder`
/// collapses them.
func hasUniqueTopLevelObjectKeys(_ data: Data) -> Bool {
  let bytes = Array(data)
  let count = bytes.count
  var index = 0

  func skipWhitespace() {
    while index < count {
      let b = bytes[index]
      if b == 0x20 || b == 0x09 || b == 0x0a || b == 0x0d {
        index += 1
      } else {
        break
      }
    }
  }

  func scanStringRange() -> Range<Int>? {
    guard index < count, bytes[index] == 0x22 else { return nil }
    let start = index
    index += 1
    while index < count {
      let b = bytes[index]
      if b == 0x5c {
        index += 2
        if index > count { return nil }
      } else if b == 0x22 {
        index += 1
        return start..<index
      } else {
        index += 1
      }
    }
    return nil
  }

  func skipValue() -> Bool {
    skipWhitespace()
    guard index < count else { return false }
    let first = bytes[index]
    if first == 0x22 {
      return scanStringRange() != nil
    }
    if first == 0x7b || first == 0x5b {
      var depth = 0
      while index < count {
        let b = bytes[index]
        if b == 0x22 {
          if scanStringRange() == nil { return false }
          continue
        }
        if b == 0x7b || b == 0x5b {
          depth += 1
        } else if b == 0x7d || b == 0x5d {
          depth -= 1
          if depth == 0 {
            index += 1
            return true
          }
          if depth < 0 { return false }
        }
        index += 1
      }
      return false
    }
    let start = index
    while index < count {
      let b = bytes[index]
      if b == 0x2c || b == 0x7d || b == 0x20 || b == 0x09 || b == 0x0a || b == 0x0d {
        break
      }
      index += 1
    }
    return index > start
  }

  skipWhitespace()
  guard index < count, bytes[index] == 0x7b else { return false }
  index += 1
  skipWhitespace()
  if index < count, bytes[index] == 0x7d {
    index += 1
    skipWhitespace()
    return index == count
  }

  let decoder = JSONDecoder()
  var seen = Set<String>()
  while index < count {
    skipWhitespace()
    guard let keyRange = scanStringRange(),
      let key = try? decoder.decode(String.self, from: Data(bytes[keyRange])),
      seen.insert(key).inserted
    else { return false }
    skipWhitespace()
    guard index < count, bytes[index] == 0x3a else { return false }
    index += 1
    guard skipValue() else { return false }
    skipWhitespace()
    guard index < count else { return false }
    if bytes[index] == 0x2c {
      index += 1
      continue
    }
    if bytes[index] == 0x7d {
      index += 1
      skipWhitespace()
      return index == count
    }
    return false
  }
  return false
}

struct SealedEvent {
  let eventId: String
  let kind: String
  let blob: String
  /// Known when fetched; a push leaves it out, so every buddy's key is tried.
  let slotId: String?
}

// MARK: - What it means

struct AlertWhen: Equatable {
  let d: String
  let s: Int?
}

struct SharedBadge: Equatable {
  let c: String
  let l: Int?
}

/// What happened, by whom. `BuddiesAlertText.swift` words it.
enum Alert: Equatable {
  case claimed(name: String)
  case paired(name: String)
  case reconnect(name: String)
  case share(action: String, shareType: String, name: String, when: AlertWhen?)
  case reply(reply: String, name: String, shareType: String?, when: AlertWhen?)
  case joinRequest(name: String, when: AlertWhen)
  case badge(name: String, badges: [SharedBadge])
  case badgeReaction(name: String, reaction: String, badge: SharedBadge)
  /// Never the car's name: it's the User's own words.
  case carInvite(name: String)
  case carJoined(name: String)
}

/// `alert`: word it. `quiet`: muted on this device (an alert can't be dropped
/// here, so it keeps the template). `failed`: keep the template.
enum AlertOutcome: Equatable {
  case alert(Alert)
  case quiet
  case failed(String)
}

// MARK: - Reading plaintext like the app's schemas

private let relayIdPattern = "^[A-Za-z0-9_-]{22}$"
private let keyPattern = "^[A-Za-z0-9_-]{43}$"
private let dayPattern = "^\\d{4}-\\d{2}-\\d{2}$"

private func matches(_ value: String, _ pattern: String) -> Bool {
  value.range(of: pattern, options: .regularExpression) != nil
}

/// A JSON number that isn't a boolean (JSONSerialization makes both NSNumber).
private func number(_ value: Any?) -> Double? {
  guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else {
    return nil
  }
  return value.doubleValue
}

private func integer(_ value: Any?, _ range: ClosedRange<Int>) -> Int? {
  guard let n = number(value), n == n.rounded(), let i = Int(exactly: n), range.contains(i)
  else { return nil }
  return i
}

/// An absent field is fine; a present one (null included) must be valid.
private func optional(_ value: Any?, _ valid: (Any) -> Bool) -> Bool {
  guard let value else { return true }
  return !(value is NSNull) && valid(value)
}

private func string(_ value: Any?, max: Int) -> String? {
  guard let value = value as? String, value.count <= max else { return nil }
  return value
}

/// The app's `displayName`: trimmed, 1–60 characters.
private func displayName(_ value: Any?) -> String? {
  guard let raw = value as? String else { return nil }
  let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  return (1...60).contains(name.count) ? name : nil
}

private func isVersion1(_ body: [String: Any]) -> Bool {
  integer(body["v"], 1...1) == 1
}

private func relayId(_ value: Any?) -> String? {
  guard let value = value as? String, matches(value, relayIdPattern) else { return nil }
  return value
}

private func day(_ value: Any?) -> String? {
  guard let value = value as? String, matches(value, dayPattern) else { return nil }
  return value
}

private func startValid(_ value: Any?) -> Bool { optional(value) { integer($0, 0...1439) != nil } }
private func minutesValid(_ value: Any?) -> Bool { optional(value) { integer($0, 1...1440) != nil } }

private func pairingCardName(_ body: [String: Any]) -> String? {
  guard
    isVersion1(body),
    let name = displayName(body["name"]),
    let dhPub = body["dhPub"] as? String, matches(dhPub, keyPattern),
    relayId(body["inboxId"]) != nil,
    (body["offer"] as? [String: Any])?["plans"] as? String == "daysTimes"
  else { return nil }
  return name
}

/// `shareInviteSchema`'s `details`: the day and time it says, if valid.
private func shareDetails(_ value: Any?) -> AlertWhen? {
  guard
    let details = value as? [String: Any],
    let d = day(details["d"]),
    startValid(details["s"]),
    minutesValid(details["m"]),
    optional(details["title"], { string($0, max: 100) != nil }),
    optional(details["note"], { string($0, max: 2000) != nil }),
    optional(details["firstName"], { string($0, max: 40) != nil }),
    optional(details["topic"], { string($0, max: 80) != nil }),
    optional(details["location"], { $0 is [String: Any] })
  else { return nil }
  return AlertWhen(d: d, s: integer(details["s"], 0...1439))
}

/// `sharedBadgeSchema`: an art id and an optional level 1–4.
private func wireBadge(_ value: Any?) -> SharedBadge? {
  guard
    let badge = value as? [String: Any],
    let c = badge["c"] as? String, (1...40).contains(c.count),
    optional(badge["l"], { integer($0, 1...4) != nil })
  else { return nil }
  return SharedBadge(c: c, l: integer(badge["l"], 1...4))
}

/// The badges this build knows, each once, named in announcement order: higher
/// levels first, then the catalog's order (`sortedForAnnouncement(knownBadges())`).
func knownBadges(_ badges: [SharedBadge], catalog: AlertContext.Catalog) -> [SharedBadge] {
  var seen = Set<String>()
  var known: [SharedBadge] = []
  for badge in badges {
    let valid =
      badge.l == nil
      ? catalog.oneTime.contains(badge.c)
      : catalog.order.contains(badge.c) && !catalog.oneTime.contains(badge.c)
    let key = badge.l.map { "\(badge.c).\($0)" } ?? badge.c
    guard valid, !badge.c.contains("."), seen.insert(key).inserted else { continue }
    known.append(badge)
  }
  let index = { (c: String) in catalog.order.firstIndex(of: c) ?? Int.max }
  return known.sorted {
    ($0.l ?? 0) != ($1.l ?? 0) ? ($0.l ?? 0) > ($1.l ?? 0) : index($0.c) < index($1.c)
  }
}

private let reactionIds: Set<String> = ["party", "confetti", "fire", "clap", "thumbsUp", "raisedHands"]

/// JavaScript's largest safe integer, the bound of the app's `.safe()` numbers.
private let maxSafeInteger = 9_007_199_254_740_991

/// `carInviteEventSchema`: everything joining a Shared Car takes.
private func isCarInvite(_ body: [String: Any]) -> Bool {
  relayId(body["id"]) != nil
    && number(body["rev"]) != nil
    && relayId(body["inviteId"]) != nil
    && (body["joinSecret"] as? String).map { matches($0, keyPattern) } == true
    && integer(body["epoch"], 1...maxSafeInteger) != nil
    && (body["key"] as? String).map { matches($0, keyPattern) } == true
    && body["name"] is String
    && integer(body["people"], 0...maxSafeInteger) != nil
    && number(body["expiresAt"]) != nil
}

// MARK: - Describing an event

private enum Handler {
  case paired, reconnect, share, reply, joinRequest, quiet, badge, badgeReaction, carInvite, carReply
}

private func handler(of kind: String) -> Handler? {
  if kind == "pair.confirmed" { return .paired }
  if kind == "pair.reconnect" { return .reconnect }
  if kind == "share.reply" { return .reply }
  if matches(kind, "^(plan|followup)\\.(invite|update|cancel)$") { return .share }
  if matches(kind, "^join\\.request\\.[0-9a-f]{12}$") { return .joinRequest }
  // Withdrawals never alert.
  if kind == "join.cancel" { return .quiet }
  if kind == "badge.new" { return .badge }
  if kind == "badge.reaction" { return .badgeReaction }
  if kind == "car.invite" { return .carInvite }
  if kind == "car.reply" { return .carReply }
  // A canceled car invitation just goes away.
  if kind == "car.cancel" { return .quiet }
  return nil
}

private func json(_ plaintext: Data) -> [String: Any]? {
  (try? JSONSerialization.jsonObject(with: plaintext)) as? [String: Any]
}

/// Opens `event` with the keys in `context` and says what it means for an alert.
func describe(context: AlertContext, event: SealedEvent) -> AlertOutcome {
  if event.kind == "invite.claimed" {
    // The claim's event id is the invite's id.
    guard
      let invite = context.invites.first(where: { $0.id == event.eventId }),
      let key = B64U.decode(invite.key),
      let plaintext = SealedBlob.open(key: key, blob: event.blob, aad: Aad.claim(invite.id))
    else { return .failed("unknownSender") }
    guard let card = json(plaintext), let name = pairingCardName(card) else {
      return .failed("unreadable")
    }
    return .alert(.claimed(name: name))
  }

  guard let handler = handler(of: event.kind) else { return .failed("unknownKind") }
  if handler == .quiet { return .quiet }

  // The sender is the buddy whose key opens it.
  var sender: (buddy: AlertContext.Buddy, plaintext: Data)?
  for buddy in context.buddies {
    if let slotId = event.slotId, buddy.slot != slotId { continue }
    guard let key = B64U.decode(buddy.key) else { continue }
    let aad = Aad.event(context.inboxId, buddy.slot, event.eventId)
    if let plaintext = SealedBlob.open(key: key, blob: event.blob, aad: aad) {
      sender = (buddy, plaintext)
      break
    }
  }
  guard let (buddy, plaintext) = sender else { return .failed("unknownSender") }
  guard let body = json(plaintext), isVersion1(body) else { return .failed("unreadable") }
  let name = buddy.name

  switch handler {
  case .paired:
    return displayName(body["name"]) != nil ? .alert(.paired(name: name)) : .failed("unreadable")

  case .reconnect:
    guard relayId(body["inboxId"]) != nil,
      relayId(body["secret"]) != nil, number(body["expiresAt"]) != nil
    else { return .failed("unreadable") }
    return .alert(.reconnect(name: name))

  case .share:
    let parts = event.kind.split(separator: ".").map(String.init)
    let shareType = parts[0] == "plan" ? "plan" : "followUp"
    let action = parts[1]
    guard let id = relayId(body["id"]), number(body["rev"]) != nil else {
      return .failed("unreadable")
    }
    if action == "cancel" {
      let when = buddy.shares?[id].map { AlertWhen(d: $0.d, s: $0.s) }
      return .alert(.share(action: action, shareType: shareType, name: name, when: when))
    }
    guard
      body["type"] as? String == shareType,
      number(body["expiresAt"]) != nil,
      let when = shareDetails(body["details"])
    else { return .failed("unreadable") }
    return .alert(.share(action: action, shareType: shareType, name: name, when: when))

  case .reply:
    guard
      let id = relayId(body["id"]),
      number(body["rev"]) != nil,
      let status = body["status"] as? String, status == "going" || status == "declined"
    else { return .failed("unreadable") }
    let mine = context.myShares[id]
    return .alert(
      .reply(
        reply: status,
        name: name,
        shareType: mine?.t,
        when: mine.map { AlertWhen(d: $0.d, s: $0.s) }
      ))

  case .joinRequest:
    guard
      relayId(body["id"]) != nil,
      number(body["rev"]) != nil,
      number(body["expiresAt"]) != nil,
      let d = day(body["d"]),
      startValid(body["s"]),
      minutesValid(body["m"])
    else { return .failed("unreadable") }
    if !context.joinAlerts || buddy.joinMuted == true { return .quiet }
    return .alert(.joinRequest(name: name, when: AlertWhen(d: d, s: integer(body["s"], 0...1439))))

  case .badge:
    guard let items = body["badges"] as? [Any], items.count <= 40 else {
      return .failed("unreadable")
    }
    if !context.badgeAlerts || buddy.badgeMuted == true { return .quiet }
    // An item this build can't read is dropped on its own.
    let badges = knownBadges(items.compactMap(wireBadge), catalog: context.catalog)
    return .alert(.badge(name: name, badges: badges))

  case .badgeReaction:
    guard
      let badge = wireBadge(body["badge"]),
      let reaction = body["e"] as? String, reactionIds.contains(reaction),
      number(body["rev"]) != nil
    else { return .failed("unreadable") }
    if !context.badgeAlerts || buddy.badgeMuted == true { return .quiet }
    guard let known = knownBadges([badge], catalog: context.catalog).first else {
      return .failed("unreadable")
    }
    return .alert(.badgeReaction(name: name, reaction: reaction, badge: known))

  case .carInvite:
    return isCarInvite(body) ? .alert(.carInvite(name: name)) : .failed("unreadable")

  case .carReply:
    guard
      relayId(body["id"]) != nil,
      number(body["rev"]) != nil,
      relayId(body["inviteId"]) != nil,
      let status = body["status"] as? String, status == "joined" || status == "declined"
    else { return .failed("unreadable") }
    // Declining never alerts.
    return status == "joined" ? .alert(.carJoined(name: name)) : .quiet

  case .quiet:
    return .quiet
  }
}
