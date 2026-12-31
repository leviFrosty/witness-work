package expo.modules.watchbridge

import android.content.Context
import android.net.Uri
import android.util.Log
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import com.leviwilkerson.witnesswork.watchprotocol.TimerSnapshot
import com.leviwilkerson.witnesswork.watchprotocol.WatchEntryDraft
import com.leviwilkerson.witnesswork.watchprotocol.WatchProtocol
import com.leviwilkerson.witnesswork.watchprotocol.WatchReply
import com.leviwilkerson.witnesswork.watchprotocol.WatchSnapshot
import com.leviwilkerson.witnesswork.watchprotocol.WatchTripDraft
import expo.modules.stopwatchbridge.StopwatchState
import expo.modules.stopwatchbridge.StopwatchStore
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors

/**
 * Owns the phone side of the Wearable Data Layer for the life of the process, like
 * `WatchSessionCoordinator.swift` does for WatchConnectivity. Requests from the watch arrive in
 * `WatchBridgeListenerService`, even while the app isn't running: timer commands run against
 * `StopwatchStore`, and new entries and trips are stored in the inbox until JS saves them
 * (`src/app/watch/watchSync.ts`). Everything the watch shows is published as one data item,
 * the `PhoneContext`.
 */
class WatchSessionCoordinator private constructor(context: Context) {
  companion object {
    private const val TAG = "WatchBridge"
    private const val INBOX_FILE = "WatchBridge/inbox.json"
    private const val MAX_ERRORS = 20
    /** Kind the Wear OS app reports for its tile, alongside complication kinds. */
    const val TILE_KIND = "WitnessWorkTile"

    @Volatile private var instance: WatchSessionCoordinator? = null

    fun get(context: Context): WatchSessionCoordinator =
      instance
        ?: synchronized(this) {
          instance ?: WatchSessionCoordinator(context.applicationContext).also { instance = it }
        }
  }

  data class Status(
    val isSupported: Boolean = false,
    val isPaired: Boolean = false,
    val isWatchAppInstalled: Boolean = false,
  )

  private val context = context.applicationContext
  private val lock = Any()
  // Guarded by `lock`.
  private var inbox = WatchInbox()
  private var loaded = false
  @Volatile private var status = Status()
  /** The last context published, without `sentAt`. Only touched on `worker`. */
  private var lastPublished: String? = null
  /** Failures JS hasn't reported yet; release builds log nothing. Guarded by `lock`. */
  private val errors = mutableListOf<String>()

  /** Background work: Data Layer calls block, and never on the main thread. */
  private val worker = Executors.newSingleThreadExecutor { Thread(it, "WatchBridge") }
  private val inboxListeners = CopyOnWriteArraySet<() -> Unit>()
  private val statusListeners = CopyOnWriteArraySet<() -> Unit>()

  private val timer =
    object : WatchTimer {
      override fun snapshot() = StopwatchStore.load(context).toTimer()

      override fun start() = StopwatchStore.start(context).toTimer()

      override fun pause() = StopwatchStore.pause(context).toTimer()

      override fun reset() = StopwatchStore.reset(context).toTimer()
    }

  private val handler =
    WatchRequestHandler(
      inbox = ::loadIfNeeded,
      timer = timer,
      persist = ::persist,
      notifyJS = ::notifyJS,
    )

  init {
    // A change made in the app, by the watch or anywhere else reaches the watch.
    StopwatchStore.addListener { publishSoon(urgent = true) }
    refreshStatus()
  }

  private fun StopwatchState.toTimer() =
    TimerSnapshot(
      isRunning = isRunning,
      startedAt = startedAt,
      accumulatedMs = accumulatedMs,
      revision = StopwatchStore.commandCounter(context),
    )

  // MARK: Listeners (the JS module)

  fun addInboxListener(listener: () -> Unit) = inboxListeners.add(listener)

  fun removeInboxListener(listener: () -> Unit) = inboxListeners.remove(listener)

  fun addStatusListener(listener: () -> Unit) = statusListeners.add(listener)

  fun removeStatusListener(listener: () -> Unit) = statusListeners.remove(listener)

  private fun notifyJS() = inboxListeners.forEach { it() }

  private fun recordError(message: String, error: Exception) {
    Log.w(TAG, message, error)
    synchronized(lock) {
      errors.add("$message: ${error.javaClass.simpleName}: ${error.message}")
      while (errors.size > MAX_ERRORS) errors.removeAt(0)
    }
  }

  // MARK: JS API

  fun status(): Status = status

  fun activeComplications(): List<String>? = synchronized(lock) { loadIfNeeded().complications }

  /**
   * Decodes and stores `json` off the calling thread, recording any parse error for JS to report.
   * `urgent` for what the user is waiting to see; anything else the Data Layer may batch to save
   * battery.
   */
  fun setSnapshot(json: String, urgent: Boolean) {
    worker.execute {
      val snapshot =
        try {
          WatchSnapshot.fromJson(JSONObject(json))
        } catch (error: Exception) {
          recordError("setSnapshot", error)
          return@execute
        }
      val changed =
        synchronized(lock) {
          loadIfNeeded()
          // Already stored and sent: launch and status pushes often repeat it.
          if (inbox.snapshot?.let { sameContent(it, snapshot) } == true) return@synchronized false
          inbox.snapshot = snapshot
          persist()
          true
        }
      if (changed) publish(urgent)
    }
  }

  /** Equal apart from when they were built, on the same day (`reportedToday` reads that day). */
  private fun sameContent(a: WatchSnapshot, b: WatchSnapshot): Boolean {
    fun day(snapshot: WatchSnapshot) =
      Instant.ofEpochMilli(snapshot.generatedAt.toLong()).atZone(ZoneId.systemDefault()).toLocalDate()
    return day(a) == day(b) &&
      a.copy(generatedAt = 0.0).toJson().toString() == b.copy(generatedAt = 0.0).toJson().toString()
  }

  fun takeErrors(): List<String> =
    synchronized(lock) {
      val taken = errors.toList()
      errors.clear()
      taken
    }

  fun pendingEntries(): List<WatchEntryDraft> = synchronized(lock) { loadIfNeeded().pending.map { it.draft } }

  fun pendingTrips(): List<WatchTripDraft> = synchronized(lock) { loadIfNeeded().pendingTrips.map { it.draft } }

  /** JS saved or refused these; the watch stops showing them as syncing once it hears so. */
  fun resolveEntries(ids: List<String>) {
    synchronized(lock) {
      loadIfNeeded()
      val resolved = ids.toSet()
      inbox.pending.removeAll { it.draft.id in resolved }
      inbox.pendingTrips.removeAll { it.draft.id in resolved }
      for (id in ids) if (id !in inbox.resolvedEntryIds) inbox.resolvedEntryIds.add(id)
      inbox.resolvedEntryIds =
        inbox.resolvedEntryIds.takeLast(WatchRequestHandler.MAX_RESOLVED_IDS).toMutableList()
      persist()
    }
    // The watch shows these as syncing until it hears.
    publishSoon(urgent = true)
  }

  fun takeEvents(): List<WatchInbox.Event> =
    synchronized(lock) {
      loadIfNeeded()
      if (inbox.events.isEmpty()) return emptyList()
      val events = inbox.events.toList()
      inbox.events = mutableListOf()
      persist()
      events
    }

  // MARK: Requests (WatchBridgeListenerService)

  fun process(message: ByteArray): WatchReply = synchronized(lock) { handler.process(message) }

  fun processQueued(message: ByteArray): Boolean = synchronized(lock) { handler.processQueued(message) }

  /**
   * Handles requests the watch queued that are still waiting: ones the phone couldn't store when
   * they arrived. Call on `worker`, with a watch connected.
   */
  private fun retryQueued() {
    val client = Wearable.getDataClient(context)
    var handled = false
    try {
      val items =
        Tasks.await(client.getDataItems(Uri.parse("wear://*" + WatchProtocol.QUEUED_PATH_PREFIX), DataClient.FILTER_PREFIX))
      try {
        for (item in items) {
          if (!processQueued(item.data ?: continue)) continue
          client.deleteDataItems(item.uri)
          handled = true
        }
      } finally {
        items.release()
      }
    } catch (error: Exception) {
      recordError("Couldn't read the watch's queued requests", error)
    }
    if (handled) publish(urgent = true)
  }

  // MARK: Publishing

  /** Publishes the context off the calling thread. */
  fun publishSoon(urgent: Boolean) {
    worker.execute { publish(urgent) }
  }

  /**
   * Replaces the context data item. The Data Layer keeps it and syncs it to the watch whenever
   * they connect, like WatchConnectivity's application context. Only once a watch has the app,
   * and only when something besides `sentAt` changed. Non-urgent items may be delayed to save
   * battery.
   */
  private fun publish(urgent: Boolean) {
    if (!status.isWatchAppInstalled) return
    val (payload, content) =
      synchronized(lock) {
        loadIfNeeded()
        val phoneContext = handler.makeContext(inbox)
        WatchProtocol.encode(phoneContext) to phoneContext.copy(sentAt = 0.0).toJson().toString()
      }
    if (content == lastPublished) return
    try {
      val request = PutDataRequest.create(WatchProtocol.CONTEXT_PATH).setData(payload)
      if (urgent) request.setUrgent()
      Tasks.await(Wearable.getDataClient(context).putDataItem(request))
      lastPublished = content
    } catch (error: Exception) {
      recordError("Couldn't publish the watch context", error)
    }
  }

  // MARK: Status

  /**
   * Looks for paired watches and ones with the app, then publishes to them. Tells the status
   * listeners when it changed, or always with `announce` (JS that just started listening).
   */
  fun refreshStatus(announce: Boolean = false) {
    worker.execute {
      val supported =
        GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
      val next =
        if (!supported) {
          Status()
        } else {
          try {
            val connected = Tasks.await(Wearable.getNodeClient(context).connectedNodes)
            val withApp =
              Tasks.await(
                Wearable.getCapabilityClient(context)
                  .getCapability(WatchProtocol.WATCH_CAPABILITY, CapabilityClient.FILTER_ALL)
              ).nodes
            Status(isSupported = true, isPaired = connected.isNotEmpty() || withApp.isNotEmpty(), isWatchAppInstalled = withApp.isNotEmpty())
          } catch (error: Exception) {
            // No Wear OS companion app (the Wearable API is missing) or no watch.
            Log.i(TAG, "No Wear OS watch: ${error.message}")
            Status(isSupported = true)
          }
        }
      val changed = next != status
      status = next
      if (changed) {
        // A watch that just got the app needs the context, even an unchanged one.
        lastPublished = null
        publish(urgent = true)
      }
      // At launch and when the watch reconnects: what couldn't be stored before may be now.
      if (next.isWatchAppInstalled) retryQueued()
      if (changed || announce) statusListeners.forEach { it() }
    }
  }

  // MARK: Storage

  private val inboxFile: File
    get() = File(context.filesDir, INBOX_FILE)

  /** Call with `lock` held. */
  private fun loadIfNeeded(): WatchInbox {
    if (loaded) return inbox
    val file = inboxFile
    if (!file.exists()) {
      loaded = true
      return inbox
    }
    inbox =
      try {
        WatchInbox.fromJson(JSONObject(file.readText()))
      } catch (error: Exception) {
        recordError("Unreadable watch inbox; starting over", error)
        WatchInbox()
      }
    loaded = true
    return inbox
  }

  /** Call with `lock` held. Writes atomically. */
  private fun persist(): Boolean {
    if (!loaded) return false
    return try {
      val file = inboxFile
      file.parentFile?.mkdirs()
      val temporary = File(file.parentFile, "${file.name}.tmp")
      temporary.writeText(inbox.toJson().toString())
      temporary.renameTo(file)
    } catch (error: Exception) {
      recordError("Couldn't store the watch inbox", error)
      false
    }
  }
}
