package expo.modules.pixellight

import java.util.TimeZone
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.round
import kotlin.math.sin

private fun smooth(lower: Double, upper: Double, value: Double): Double {
  val fraction = ((value - lower) / (upper - lower)).coerceIn(0.0, 1.0)
  return fraction * fraction * (3 - 2 * fraction)
}

private fun noise(index: Int, salt: Int): Double {
  var bits = index * 7919 + salt
  bits = (bits xor (bits ushr 16)) * 0x7feb352d
  bits = (bits xor (bits ushr 15)) * 0x846ca68b.toInt()
  return ((bits xor (bits ushr 16)) and 65535) / 65536.0
}

private fun lightning(seconds: Double): Double {
  val slot = floor(seconds / 18).toInt()
  if (noise(slot, 71) <= 0.24) return 0.0
  val age = seconds - slot * 18.0 - (2 + 10 * noise(slot, 73))
  return (0.24 + 0.19 * noise(slot, 79)) * smooth(0.0, 0.18, age) * (1 - smooth(0.18, 1.6, age))
}

internal class RoomClimate {
  private var wet = 0.0
  private var storm = 0.0
  private var snow = false
  private var flash = 0.0
  private var wind = 0.0
  private var fog = 0.0
  private var clouds = 0.0

  fun transition(from: RoomClimate, elapsed: Double) {
    val weight = smooth(0.0, 4.0, elapsed)
    fun mix(start: Double, end: Double) = start + (end - start) * weight
    if (from.snow != snow) {
      val phase = if (weight < 0.5) from else this
      wet = phase.wet * abs(2 * weight - 1)
      storm = phase.storm * abs(2 * weight - 1)
      snow = phase.snow
    } else {
      wet = mix(from.wet, wet)
      storm = mix(from.storm, storm)
    }
    flash *= weight
    wind = mix(from.wind, wind)
    fog = mix(from.fog, fog)
    clouds = mix(from.clouds, clouds)
  }

  fun write(light: FloatArray) {
    light[8] = wet.toFloat()
    light[9] = storm.toFloat()
    light[10] = if (snow) 1f else 0f
    light[11] = flash.toFloat()
    light[28] = wind.toFloat()
    light[29] = fog.toFloat()
    light[30] = clouds.toFloat()
  }

  fun sample(light: FloatArray, settings: RoomSettings, millis: Long) {
    val seconds = millis / 1000.0
    val season = settings.season
    val halfDay = when (season) { "summer" -> 7; "winter" -> 5; else -> 6 }
    val noon = 12.5
    val hour = when (settings.time) {
      "dawn" -> noon - halfDay + 0.1
      "day" -> noon
      "dusk" -> noon + halfDay - 0.1
      "night" -> 23.0
      else -> ((millis + TimeZone.getDefault().getOffset(millis)) % 86400000) / 3600000.0
    }
    val lunations = (seconds - 947182440) / (29.53059 * 86400)
    val phase = minOf(0.99999994, lunations - floor(lunations))
    val moonlight = 0.055 + 0.065 * (1 - cos(phase * 2 * PI))
    val offset = hour - noon
    val altitude = halfDay - abs(offset)
    val daylight = smooth(-1.15, 1.25, altitude)
    val golden = smooth(-0.95, 0.05, altitude) * (1 - smooth(0.15, 1.8, altitude))
    val sunlight = 0.78 + 0.22 * smooth(0.0, 4.0, altitude)
    val slope = 0.865 + 0.255 * sin(offset * PI / 12)
    light[4] = (moonlight + (sunlight - moonlight) * daylight).toFloat()
    light[5] = (round(slope * 256) / 256).toFloat()
    light[6] = daylight.toFloat()
    light[7] = 83f
    light[31] = when (season) { "summer" -> 1f; "autumn" -> 2f; "winter" -> 3f; else -> 0f }
    light[32] = hour.toFloat()
    light[33] = phase.toFloat()
    light[34] = golden.toFloat()
    light[35] = if (settings.weather == "off") {
      if (settings.still) 4f else 3f
    } else if (settings.still) 1f else 2f
    front(seconds, settings, 1 - smooth(0.0, 2.8, abs(offset + halfDay)))
  }

  private fun front(seconds: Double, settings: RoomSettings, morning: Double) {
    fun drift(duration: Double, salt: Int): Double {
      val position = seconds / duration
      val index = floor(position).toInt()
      val start = noise(index, salt)
      return start + smooth(0.0, 1.0, position - index) * (noise(index + 1, salt) - start)
    }
    val season = settings.season
    when (settings.weather) {
      "auto" -> {
        val bias = when (season) { "winter" -> 0.1; "summer" -> -0.1; else -> 0.025 }
        val moisture = 0.68 * drift(239.0, 17) + 0.32 * drift(83.0, 23) + bias
        clouds = smooth(0.19, 0.72, moisture)
        wet = smooth(0.51, 0.71, moisture) * (0.67 + 0.33 * drift(37.0, 13))
        snow = season == "winter" && wet > 0
        storm = wet * smooth(0.58, 0.9, drift(137.0, 29))
        val bank = drift(179.0, 31) + 0.22 * morning + (if (season == "autumn") 0.1 else 0.0)
        fog = 0.8 * smooth(0.62, 1.0, bank) * (1 - wet)
      }
      "fog" -> {
        clouds = 0.45 + 0.25 * drift(71.0, 37)
        fog = 0.72 + 0.28 * drift(53.0, 41)
      }
      "cloudy" -> clouds = 0.71 + 0.29 * drift(97.0, 43)
      "rain", "snow", "thunder", "blizzard" -> {
        val violent = settings.weather == "thunder" || settings.weather == "blizzard"
        val squall = drift(37.0, 13)
        snow = settings.weather == "snow" || settings.weather == "blizzard"
        wet = if (violent) 0.85 + 0.15 * squall else 0.58 + 0.42 * squall
        storm = if (violent) wet else 0.0
        clouds = if (violent) 1.0 else 0.7 + 0.3 * drift(73.0, 47)
      }
      "clear" -> Unit
      else -> return
    }
    fog += wet * (if (snow) 0.15 + 0.37 * storm else 0.09 + 0.15 * storm)
    if (settings.still) return
    val bearing = 2 * smooth(0.32, 0.68, drift(149.0, 53)) - 1
    val gust = 0.6 * drift(7.3, 59) + 0.4 * drift(2.7, 61)
    val force = (if (season == "autumn") 0.29 else 0.19) + 0.15 * clouds + 0.56 * storm
    wind = bearing * force * (0.45 + 0.55 * gust) * (1 - 0.45 * fog)
    if (storm > 0 && !snow) flash = storm * lightning(seconds)
  }
}
