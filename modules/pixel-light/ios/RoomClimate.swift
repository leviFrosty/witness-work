import Foundation

private func smooth(_ lower: Float, _ upper: Float, _ value: Float) -> Float {
  let fraction = min(1, max(0, (value - lower) / (upper - lower)))
  return fraction * fraction * (3 - 2 * fraction)
}

struct RoomClimate {
  let air: SIMD4<Float>
  let celestial: SIMD4<Float>
  let weather: SIMD4<Float>
  let sky: SIMD4<Float>

  func transitioning(from previous: RoomClimate, elapsed: Double) -> RoomClimate {
    let weight = smooth(0, 4, Float(elapsed))
    var precipitation = previous.weather + (weather - previous.weather) * weight
    if previous.weather.z != weather.z {
      precipitation = weight < 0.5 ? previous.weather : weather
      precipitation.x *= abs(2 * weight - 1)
      precipitation.y *= abs(2 * weight - 1)
    }
    precipitation.w = weather.w * weight
    return RoomClimate(air: previous.air + (air - previous.air) * weight,
                       celestial: celestial, weather: precipitation, sky: sky)
  }

  static func sample(seconds: Double, hour: Float, time: String, season: String,
                     mode: String, still: Bool) -> RoomClimate {
    let seasonIndex: Float
    switch season {
    case "summer": seasonIndex = 1
    case "autumn": seasonIndex = 2
    case "winter": seasonIndex = 3
    default: seasonIndex = 0
    }

    let halfDay: Float = season == "summer" ? 7 : season == "winter" ? 5 : 6
    let noon: Float = 12.5
    let solarHour: Float
    switch time {
    case "dawn": solarHour = noon - halfDay + 0.1
    case "day": solarHour = noon
    case "dusk": solarHour = noon + halfDay - 0.1
    case "night": solarHour = 23
    default: solarHour = hour - 24 * floor(hour / 24)
    }

    let newMoonJanuary2000 = 947_182_440.0
    let lunations = (seconds - newMoonJanuary2000) / (29.53059 * 86_400)
    let phase = min(Float(1).nextDown, Float(lunations - floor(lunations)))
    let moonlight = 0.055 + 0.065 * (1 - cos(phase * 2 * .pi))
    let offset = solarHour - noon
    let altitude = halfDay - abs(offset)
    let daylight = smooth(-1.15, 1.25, altitude)
    let golden = smooth(-0.95, 0.05, altitude) * (1 - smooth(0.15, 1.8, altitude))
    let sunlight = 0.78 + 0.22 * smooth(0, 4, altitude)
    let intensity = moonlight + (sunlight - moonlight) * daylight
    let slope = 0.865 + 0.255 * sin(offset * .pi / 12)
    let direction = (slope * 256).rounded() / 256
    let morning = 1 - smooth(0, 2.8, abs(offset + halfDay))
    let front = RoomWeather.sample(seconds: seconds, season: season, mode: mode, still: still, morning: morning)
    let animation: Float = mode == "off" ? (still ? 4 : 3) : (still ? 1 : 2)
    return RoomClimate(
      air: SIMD4(front.wind, front.fog, front.clouds, seasonIndex),
      celestial: SIMD4(solarHour, phase, golden, animation),
      weather: SIMD4(front.wet, front.storm, front.snow ? 1 : 0, front.flash),
      sky: SIMD4(intensity, direction, daylight, Float(RoomUniforms.petBaseline)))
  }
}

struct RoomWeather {
  var wet: Float = 0
  var storm: Float = 0
  var snow = false
  var flash: Float = 0
  var wind: Float = 0
  var fog: Float = 0
  var clouds: Float = 0

  private static func noise(_ index: Int, _ salt: Int) -> Float {
    var bits = UInt32(truncatingIfNeeded: index &* 7919 &+ salt)
    bits ^= bits >> 16
    bits &*= 0x7feb352d
    bits ^= bits >> 15
    bits &*= 0x846ca68b
    bits ^= bits >> 16
    return Float(bits & 65535) / 65536
  }

  private static func lightning(_ seconds: Double) -> Float {
    let slot = Int(floor(seconds / 18))
    guard noise(slot, 71) > 0.24 else { return 0 }
    let age = Float(seconds - Double(slot) * 18) - (2 + 10 * noise(slot, 73))
    guard age > 0, age < 1.6 else { return 0 }
    let peak = 0.24 + 0.19 * noise(slot, 79)
    return peak * smooth(0, 0.18, age) * (1 - smooth(0.18, 1.6, age))
  }

  static func sample(seconds: Double, season: String, mode: String, still: Bool,
                     morning: Float = 0) -> RoomWeather {
    guard mode != "off" else { return RoomWeather() }

    func drift(_ duration: Double, _ salt: Int) -> Float {
      let position = seconds / duration
      let index = Int(floor(position))
      let weight = smooth(0, 1, Float(position - Double(index)))
      let start = noise(index, salt)
      return start + weight * (noise(index + 1, salt) - start)
    }

    var front = RoomWeather()
    switch mode {
    case "auto":
      let bias: Float = season == "winter" ? 0.1 : season == "summer" ? -0.1 : 0.025
      let moisture = 0.68 * drift(239, 17) + 0.32 * drift(83, 23) + bias
      front.clouds = smooth(0.19, 0.72, moisture)
      front.wet = smooth(0.51, 0.71, moisture) * (0.67 + 0.33 * drift(37, 13))
      front.snow = season == "winter" && front.wet > 0
      front.storm = front.wet * smooth(0.58, 0.9, drift(137, 29))
      let bank = drift(179, 31) + 0.22 * morning + (season == "autumn" ? 0.1 : 0)
      front.fog = 0.8 * smooth(0.62, 1, bank) * (1 - front.wet)
    case "fog":
      front.clouds = 0.45 + 0.25 * drift(71, 37)
      front.fog = 0.72 + 0.28 * drift(53, 41)
    case "cloudy":
      front.clouds = 0.71 + 0.29 * drift(97, 43)
    case "rain", "snow", "thunder", "blizzard":
      let violent = mode == "thunder" || mode == "blizzard"
      let squall = drift(37, 13)
      front.snow = mode == "snow" || mode == "blizzard"
      front.wet = violent ? 0.85 + 0.15 * squall : 0.58 + 0.42 * squall
      front.storm = violent ? front.wet : 0
      front.clouds = violent ? 1 : 0.7 + 0.3 * drift(73, 47)
    case "clear":
      break
    default:
      return front
    }

    front.fog += front.wet * (front.snow ? 0.15 + 0.37 * front.storm : 0.09 + 0.15 * front.storm)
    guard !still else { return front }
    let bearing = 2 * smooth(0.32, 0.68, drift(149, 53)) - 1
    let gust = 0.6 * drift(7.3, 59) + 0.4 * drift(2.7, 61)
    let breeze: Float = season == "autumn" ? 0.29 : 0.19
    let force = breeze + 0.15 * front.clouds + 0.56 * front.storm
    front.wind = bearing * force * (0.45 + 0.55 * gust) * (1 - 0.45 * front.fog)
    if front.storm > 0 && !front.snow { front.flash = front.storm * lightning(seconds) }
    return front
  }
}
