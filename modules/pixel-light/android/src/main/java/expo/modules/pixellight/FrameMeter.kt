package expo.modules.pixellight

import android.os.Build
import android.os.Debug
import android.os.PowerManager
import android.os.Process
import kotlin.math.ceil

internal class FrameMeter(private val power: PowerManager?, private val profile: String, private val target: Int) {
  companion object {
    @Volatile var sharedAutoTier = 2
  }

  private var slow = 0
  private var stable = 0
  private var last = 0L
  private var start = 0L
  private var lastCpu = 0L
  private var gpuTotal = 0.0
  private var gpuSamples = 0
  private val frames = ArrayList<Double>()
  private val warmupUntil = System.nanoTime() + 1_500_000_000L
  var tier = when (profile) {
    "high" -> 2
    "medium" -> 1
    "auto" -> if (constrained(thermal())) 0 else sharedAutoTier
    else -> 0
  }
    private set

  private fun thermal(): Int? {
    if (Build.VERSION.SDK_INT < 29 || power == null) return null
    return when (power.currentThermalStatus) {
      PowerManager.THERMAL_STATUS_NONE -> 0
      PowerManager.THERMAL_STATUS_LIGHT, PowerManager.THERMAL_STATUS_MODERATE -> 1
      PowerManager.THERMAL_STATUS_SEVERE -> 2
      PowerManager.THERMAL_STATUS_CRITICAL, PowerManager.THERMAL_STATUS_EMERGENCY, PowerManager.THERMAL_STATUS_SHUTDOWN -> 3
      else -> null
    }
  }

  private fun constrained(thermal: Int?) = (thermal ?: 0) >= 2 || power?.isPowerSaveMode == true

  private fun adapt(now: Long, fps: Double, gpuMs: Double?, thermal: Int?) {
    if (profile != "auto") return
    val limited = constrained(thermal)
    if (!limited && now < warmupUntil) return
    val ratio = fps / target
    val load = (gpuMs ?: 0.0) * target / 1000
    slow = if (ratio < 0.89 || load > 0.86) slow + 1 else 0
    stable = if (ratio > 0.97 && load < 0.55) stable + 1 else 0
    if (limited || slow >= 2 || stable >= 12) {
      tier = when {
        limited -> 0
        slow >= 2 -> maxOf(0, tier - 1)
        else -> minOf(2, tier + 1)
      }
      if (!limited) sharedAutoTier = tier
      slow = 0
      stable = 0
    }
  }

  fun record(gpuMs: Double, diagnostics: Boolean): Map<String, Any>? {
    val now = System.nanoTime()
    if (last == 0L) {
      start = now
      last = now
      lastCpu = Process.getElapsedCpuTime()
      return null
    }
    frames.add((now - last) / 1e6)
    last = now
    if (gpuMs > 0) {
      gpuTotal += gpuMs
      gpuSamples++
    }
    val elapsed = (now - start) / 1e9
    if (elapsed < 1) return null
    val fps = frames.size / elapsed
    val gpu = if (gpuSamples > 0) gpuTotal / gpuSamples else null
    val cpu = Process.getElapsedCpuTime()
    val thermal = thermal()
    val stats = if (!diagnostics) null else buildMap<String, Any> {
      put("backend", "vulkan")
      put("fps", fps)
      put("targetFps", target)
      put("frame", 1000 / fps)
      put("p99", frames.sorted()[ceil(frames.size * 0.99).toInt() - 1])
      put("history", frames.takeLast(48))
      if (gpu != null) put("gpu", gpu)
      put("cpu", (cpu - lastCpu) / (elapsed * 10))
      put("memory", Debug.MemoryInfo().also { Debug.getMemoryInfo(it) }.totalPss / 1024.0)
      if (thermal != null) put("thermal", thermal)
      put("tier", tier)
      put("traced", false)
    }
    adapt(now, fps, gpu, thermal)
    start = now
    lastCpu = cpu
    frames.clear()
    gpuTotal = 0.0
    gpuSamples = 0
    return stats
  }
}
