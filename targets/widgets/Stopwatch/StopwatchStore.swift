import Foundation

/// Source-of-truth persistence + mutation helpers for the stopwatch state.
///
/// Shared between the main app (expo module), the widget extension (Live
/// Activity buttons) and the Siri extension (`targets/intents`). State is
/// stored in App Group `UserDefaults` (see `AppGroup`) so all processes read
/// the same value.
@available(iOS 16.1, *)
public enum StopwatchStore {
  private static let stateKey = "stopwatch.state.v1"
  private static let commandCounterKey = "stopwatch.commandCounter.v1"
  /// Serializes read-modify-write sequences and state/counter reads within this
  /// process; notifications always fire after the lock is released.
  private static let lock = NSLock()

  /// Posted in the saving process after every state change, so observers in
  /// that process (the JS event emitter, the watch connection) react at once.
  /// Other processes notice through `commandCounter`, and while running through
  /// `changedElsewhereNotificationName` (see `StopwatchExternalChanges`).
  public static let didChangeNotification = Notification.Name("StopwatchStore.didChange")

  /// Darwin notification posted after every state change, across processes.
  /// Includes the App Group so app variants don't hear each other.
  public static var changedElsewhereNotificationName: String? {
    AppGroup.identifier.map { "\($0).stopwatch.didChange" }
  }

  // MARK: App Group

  public static func defaults() -> UserDefaults? {
    guard let group = AppGroup.identifier else { return nil }
    return UserDefaults(suiteName: group)
  }

  // MARK: State I/O

  public static func load() -> StopwatchAttributes.ContentState {
    lock.withLock { loadLocked() }
  }

  @discardableResult
  public static func save(_ state: StopwatchAttributes.ContentState) -> Bool {
    let saved = lock.withLock { saveLocked(state) }
    if saved { notifyDidChange() }
    return saved
  }

  public static var commandCounter: Int {
    lock.withLock { defaults()?.integer(forKey: commandCounterKey) ?? 0 }
  }

  private static func loadLocked() -> StopwatchAttributes.ContentState {
    guard
      let defaults = defaults(),
      let data = defaults.data(forKey: stateKey),
      let state = try? JSONDecoder().decode(
        StopwatchAttributes.ContentState.self, from: data)
    else {
      return .zero
    }
    return state
  }

  private static func saveLocked(_ state: StopwatchAttributes.ContentState) -> Bool {
    guard let defaults = defaults(),
          let data = try? JSONEncoder().encode(state)
    else { return false }
    defaults.set(data, forKey: stateKey)
    let next = defaults.integer(forKey: commandCounterKey) &+ 1
    defaults.set(next, forKey: commandCounterKey)
    return true
  }

  private static func notifyDidChange() {
    NotificationCenter.default.post(name: didChangeNotification, object: nil)
    if let name = changedElsewhereNotificationName {
      CFNotificationCenterPostNotification(
        CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(name as CFString),
        nil, nil, true)
    }
  }

  private static func mutate(
    _ change: (StopwatchAttributes.ContentState) -> StopwatchAttributes.ContentState?
  ) -> StopwatchAttributes.ContentState {
    let (result, changed) = lock.withLock { () -> (StopwatchAttributes.ContentState, Bool) in
      let current = loadLocked()
      guard let next = change(current) else { return (current, false) }
      return (next, saveLocked(next))
    }
    if changed { notifyDidChange() }
    return result
  }

  // MARK: Mutations (pure; no ActivityKit side effects)

  public static func start(now: Date = Date()) -> StopwatchAttributes.ContentState {
    mutate { current in
      // Idempotent: starting while running is a no-op.
      guard !current.isRunning else { return nil }
      return StopwatchAttributes.ContentState(
        startedAt: now.timeIntervalSince1970,
        accumulatedMs: current.accumulatedMs,
        isRunning: true,
        updatedAt: now.timeIntervalSince1970
      )
    }
  }

  public static func pause(now: Date = Date()) -> StopwatchAttributes.ContentState {
    mutate { current in
      guard current.isRunning, let startedAt = current.startedAt else { return nil }
      let segmentMs = max(0, (now.timeIntervalSince1970 - startedAt) * 1000)
      return StopwatchAttributes.ContentState(
        startedAt: nil,
        accumulatedMs: current.accumulatedMs + segmentMs,
        isRunning: false,
        updatedAt: now.timeIntervalSince1970
      )
    }
  }

  /// Stop = pause + end-of-activity. State mutation is identical to pause.
  public static func stop(now: Date = Date()) -> StopwatchAttributes.ContentState {
    return pause(now: now)
  }

  public static func reset(now: Date = Date()) -> StopwatchAttributes.ContentState {
    let next = StopwatchAttributes.ContentState.zero.withUpdatedAt(now.timeIntervalSince1970)
    save(next)
    return next
  }

  /// Sets the elapsed time directly (for backdating a forgotten start or
  /// trimming an over-run timer). Preserves running state unless `startRunning`
  /// is true, which also starts an idle timer atomically.
  public static func setElapsed(
    _ elapsedMs: Double,
    startRunning: Bool = false,
    now: Date = Date()
  ) -> StopwatchAttributes.ContentState {
    mutate { current in
      let clamped = elapsedMs.isFinite ? max(0, elapsedMs) : 0
      let running = current.isRunning || startRunning
      let ts = now.timeIntervalSince1970
      return StopwatchAttributes.ContentState(
        startedAt: running ? ts : nil,
        accumulatedMs: clamped,
        isRunning: running,
        updatedAt: ts
      )
    }
  }
}

@available(iOS 16.1, *)
extension StopwatchAttributes.ContentState {
  static var zero: Self {
    .init(startedAt: nil, accumulatedMs: 0, isRunning: false, updatedAt: 0)
  }

  func withUpdatedAt(_ ts: Double) -> Self {
    .init(
      startedAt: startedAt,
      accumulatedMs: accumulatedMs,
      isRunning: isRunning,
      updatedAt: ts
    )
  }
}
