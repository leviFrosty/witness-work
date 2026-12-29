package expo.modules.pixellight

import kotlin.random.Random

internal class RoomUniforms {
  private val light = FloatArray(36)
  private var mask: ByteArray? = null
  private var optics: ByteArray? = null
  private var decor = false
  private var clock = Random.nextDouble(500.0)
  private var lastTick = 0.0
  private var nextSample = 0.0
  private var previous: RoomSettings? = null
  private var current: RoomClimate? = null
  private var fading: RoomClimate? = null
  private var start = 0.0

  private fun lampTint(bytes: ByteArray) {
    val sums = IntArray(3)
    decor = false
    for (offset in bytes.indices step 4) {
      if (bytes[offset + 3].toInt() and 7 == 4) {
        for (channel in 0..2) sums[channel] += bytes[offset + channel].toInt() and 255
      } else if (bytes[offset].toInt() != 0 || bytes[offset + 1].toInt() != 0 || bytes[offset + 2].toInt() != 0) {
        decor = true
      }
    }
    val peak = sums.max().toFloat()
    if (peak > 0) {
      for (channel in 0..2) {
        val tint = sums[channel] / peak
        light[20 + channel] = 0.1f + 0.9f * tint * tint
      }
    } else {
      light[20] = 1f
      light[21] = 0.53f
      light[22] = 0.19f
    }
  }

  private fun climate(settings: RoomSettings, now: Double) {
    val last = previous
    if (last == null || last.time != settings.time || last.season != settings.season || last.still != settings.still) {
      current = null
      fading = null
    } else if (last.weather != settings.weather) {
      fading = if (settings.still || last.weather == "off" || settings.weather == "off") null else current
      start = now
      current = null
    }
    previous = settings
    if (current != null && now < nextSample) return
    val next = RoomClimate()
    next.sample(light, settings, System.currentTimeMillis())
    if (now - start >= 4) fading = null
    fading?.let { next.transition(it, now - start) }
    next.write(light)
    current = next
    nextSample = now + when { light[11] > 0 -> 0.0; settings.weather == "off" -> 1.0; else -> 0.05 }
  }

  fun sample(settings: RoomSettings, tier: Int, nowSeconds: Double, mask: ByteArray, optics: ByteArray): FloatArray {
    if (this.mask !== mask) {
      var back = 62
      for (byte in mask) {
        val layer = byte.toInt() and 255
        if (layer >= 4 && layer < back + 4) back = layer - 4
      }
      light[24] = if (back < 62) maxOf(0, back - 2).toFloat() else 0f
      this.mask = mask
    }
    if (this.optics !== optics) {
      lampTint(optics)
      this.optics = optics
    }
    climate(settings, nowSeconds)
    if (!settings.still && lastTick > 0) clock += minOf(0.1, nowSeconds - lastTick)
    lastTick = nowSeconds
    light[0] = settings.lampX.toFloat()
    light[1] = settings.lampY.toFloat()
    light[2] = settings.flame.toFloat()
    light[3] = if (settings.still) 0f else clock.toFloat()
    light[12] = when { settings.still -> 0f; tier == 2 -> 0.64f; else -> 0.35f }
    light[13] = settings.lampHeight.toFloat()
    light[14] = 22f
    light[15] = 8f
    light[16] = Float.fromBits(tier)
    light[17] = Float.fromBits(when {
      tier == 0 -> settings.effects and 563
      decor -> settings.effects
      else -> settings.effects and 256.inv()
    })
    light[19] = Float.fromBits(settings.debug)
    light[23] = if (settings.openFlame) 1f else 0f
    light[25] = settings.sourceRadius.toFloat()
    light[26] = settings.beam.toFloat()
    light[27] = settings.pulse.toFloat()
    return light
  }
}
