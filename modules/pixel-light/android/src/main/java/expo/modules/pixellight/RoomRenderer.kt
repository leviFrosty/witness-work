package expo.modules.pixellight

import android.graphics.SurfaceTexture
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.Surface

private object Vulkan {
  init { System.loadLibrary("pixellight") }

  external fun create(surface: Surface): Long
  external fun draw(handle: Long, width: Int, height: Int, uniforms: FloatArray,
                    pixels: ByteArray?, mask: ByteArray?, relief: ByteArray?, optics: ByteArray?): Double
  external fun destroy(handle: Long)
}

internal class RoomRenderer(
  private val texture: SurfaceTexture,
  private val power: PowerManager?,
  private val report: (RoomRenderer, Map<String, Any>?) -> Unit
) : Choreographer.FrameCallback {
  private val thread = HandlerThread("PixelLight").apply { start() }
  private val handler = Handler(thread.looper)
  private val surface = Surface(texture)
  private val clock by lazy { Choreographer.getInstance() }
  private var width = 0
  private var height = 0
  private var settings = RoomSettings()
  private var frame: RoomFrame? = null
  private var uploaded: RoomFrame? = null
  private var uniforms = RoomUniforms()
  private var meter: FrameMeter? = null
  private var target = 60
  private var deadline = 0L
  private var scheduled = false
  private var failed = false
  private var handle = 0L

  fun resize(nextWidth: Int, nextHeight: Int) {
    handler.post {
      width = nextWidth
      height = nextHeight
    }
  }

  fun update(next: RoomSettings, nextFrame: RoomFrame?, rate: Int) {
    handler.removeCallbacksAndMessages(this)
    handler.postAtTime({
      if (failed) return@postAtTime
      val nextTarget = if (next.limit > 0) minOf(next.limit, rate) else rate
      val active = nextFrame != null && next.active
      val frameChanged = nextFrame != null && nextFrame !== frame
      val appearanceChanged = settings.time != next.time || settings.season != next.season ||
        settings.weather != next.weather || settings.still != next.still ||
        settings.lampX != next.lampX || settings.lampY != next.lampY ||
        settings.lampHeight != next.lampHeight || settings.flame != next.flame ||
        settings.openFlame != next.openFlame || settings.effects != next.effects ||
        settings.debug != next.debug || settings.profile != next.profile
      if (!active || settings.profile != next.profile || nextTarget != target || settings.still != next.still) {
        deadline = 0L
        meter = null
      }
      frame = nextFrame
      settings = next
      target = nextTarget
      if (nextFrame == null || width <= 0 || height <= 0) {
        stop()
      } else if (active) {
        schedule()
      } else {
        stop()
        if (frameChanged || appearanceChanged || uploaded == null) schedule()
      }
    }, this, SystemClock.uptimeMillis())
  }

  private fun stop() {
    if (scheduled) clock.removeFrameCallback(this)
    scheduled = false
  }

  private fun schedule() {
    if (!scheduled) clock.postFrameCallback(this)
    scheduled = true
  }

  override fun doFrame(frameTimeNanos: Long) {
    scheduled = false
    val current = frame ?: return
    val continuous = settings.active && !settings.still
    if (continuous) {
      schedule()
      if (frameTimeNanos + 1_000_000 < deadline) return
      val interval = 1_000_000_000L / target
      deadline = if (frameTimeNanos - deadline >= interval) frameTimeNanos + interval else deadline + interval
    }
    try {
      if (handle == 0L) handle = Vulkan.create(surface)
      val timing = meter ?: FrameMeter(power, settings.profile, target).also { meter = it }
      val light = uniforms.sample(settings, timing.tier, System.nanoTime() / 1e9, current.mask, current.optics)
      val old = uploaded
      val gpu = Vulkan.draw(handle, width, height, light,
        current.pixels.takeUnless { it === old?.pixels }, current.mask.takeUnless { it === old?.mask },
        current.relief.takeUnless { it === old?.relief }, current.optics.takeUnless { it === old?.optics })
      if (gpu < 0) {
        uploaded = null
        schedule()
        return
      }
      uploaded = current
      if (continuous) timing.record(gpu, settings.diagnostics)?.let { report(this, it) }
    } catch (error: LinkageError) {
      fail(error)
    } catch (error: Exception) {
      fail(error)
    }
  }

  private fun fail(error: Throwable) {
    Log.w("PixelLight", "Vulkan renderer unavailable", error)
    failed = true
    stop()
    report(this, null)
    dispose()
  }

  private fun dispose() {
    if (handle != 0L) Vulkan.destroy(handle)
    handle = 0L
  }

  fun close() {
    handler.post {
      stop()
      dispose()
      surface.release()
      texture.release()
      thread.quitSafely()
    }
  }
}
