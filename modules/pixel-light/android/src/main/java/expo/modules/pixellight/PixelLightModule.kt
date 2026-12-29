package expo.modules.pixellight

import android.content.Context
import android.graphics.SurfaceTexture
import android.os.PowerManager
import android.view.TextureView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.roundToInt

class PixelLightModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PixelLight")
    View(PixelRoom::class) {
      Events("onStats", "onUnavailable")
      Prop("settings") { view: PixelRoom, settings: RoomSettings -> view.configure(settings) }
      AsyncFunction("submit") { view: PixelRoom, pixels: ByteArray, mask: ByteArray, relief: ByteArray, optics: ByteArray ->
        view.submit(pixels, mask, relief, optics)
      }
    }
  }
}

class RoomSettings : Record {
  @Field var active = false
  @Field var still = false
  @Field var diagnostics = false
  @Field var profile = "auto"
  @Field var limit = 0
  @Field var weather = "auto"
  @Field var season = "summer"
  @Field var time = "day"
  @Field var lampX = 0.0
  @Field var lampY = 0.0
  @Field var lampHeight = 0.0
  @Field var sourceRadius = 2.0
  @Field var beam = 0.0
  @Field var pulse = 1.0
  @Field var flame = 0.0
  @Field var openFlame = false
  @Field var effects = 8191
  @Field var tracing = true
  @Field var debug = 0
}

internal class RoomFrame(val pixels: ByteArray, val mask: ByteArray, val relief: ByteArray, val optics: ByteArray)

class PixelRoom(context: Context, appContext: AppContext) : ExpoView(context, appContext), TextureView.SurfaceTextureListener {
  override val shouldUseAndroidLayout = true
  private val onStats by EventDispatcher()
  private val onUnavailable by EventDispatcher()
  private var settings = RoomSettings()
  private var frame: RoomFrame? = null
  private var renderer: RoomRenderer? = null
  private var visible = false
  private var failed = false

  init {
    addView(TextureView(context).apply { surfaceTextureListener = this@PixelRoom }, LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
  }

  fun configure(next: RoomSettings) {
    settings = next
    refresh()
  }

  fun submit(pixels: ByteArray, mask: ByteArray, relief: ByteArray, optics: ByteArray) {
    if (failed) return
    if (pixels.size != 72000 || (mask.size != 18000 && mask.size != 36000) || relief.size != 18000 || optics.size != 72000) {
      fail()
      return
    }
    fun ByteArray.reuse(previous: ByteArray?) = if (previous != null && contentEquals(previous)) previous else this
    val old = frame
    frame = RoomFrame(pixels.reuse(old?.pixels), mask.reuse(old?.mask), relief.reuse(old?.relief), optics.reuse(old?.optics))
    refresh()
  }

  override fun onVisibilityAggregated(isVisible: Boolean) {
    super.onVisibilityAggregated(isVisible)
    visible = isVisible
    if (visible && !isHardwareAccelerated) fail() else refresh()
  }

  override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
    if (failed) return
    renderer = RoomRenderer(texture, context.getSystemService(PowerManager::class.java)) { source, stats ->
      post {
        if (source === renderer && !failed) {
          if (stats == null) fail() else onStats(stats)
        }
      }
    }
    onSurfaceTextureSizeChanged(texture, width, height)
  }

  override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {
    renderer?.resize(width, height)
    refresh()
  }

  override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit

  override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
    val current = renderer ?: return true
    renderer = null
    current.close()
    return false
  }

  private fun refresh() {
    val current = renderer ?: return
    val rate = display?.refreshRate?.roundToInt()?.takeIf { it > 0 } ?: 60
    current.update(settings, if (visible && !failed && settings.active) frame else null, rate)
  }

  private fun fail() {
    if (failed) return
    failed = true
    refresh()
    onUnavailable(emptyMap())
  }
}
