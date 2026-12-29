import Foundation

let epoch = 1_780_000_000.0

func sample(_ mode: String, seconds: Double = epoch, hour: Float = 12, time: String = "live",
            season: String = "spring", still: Bool = false) -> RoomClimate {
  RoomClimate.sample(seconds: seconds, hour: hour, time: time, season: season, mode: mode, still: still)
}

precondition(MemoryLayout<RoomUniforms>.offset(of: \.air) == 112)
precondition(MemoryLayout<RoomUniforms>.offset(of: \.celestial) == 128)
precondition(MemoryLayout<RoomUniforms>.offset(of: \.sourceRadius) == 100)
precondition(MemoryLayout<RoomUniforms>.offset(of: \.renderScale) == 144)
precondition(MemoryLayout<RoomUniforms>.stride == 160)
let newMoon = 947_182_440.0
let rain = sample("rain")
let snow = sample("blizzard")
precondition(snow.transitioning(from: rain, elapsed: 0).weather == rain.weather)
precondition(snow.transitioning(from: rain, elapsed: 2).weather.x == 0)
precondition(snow.transitioning(from: rain, elapsed: 4).weather == snow.weather)
precondition(rain.transitioning(from: snow, elapsed: 2).weather.y == 0)
let dark = sample("off", seconds: newMoon, hour: 0)
let full = sample("off", seconds: newMoon + 29.53059 * 43_200, hour: 0)
precondition(dark.celestial.y == 0 && full.celestial.y == 0.5 && full.sky.x > dark.sky.x)
precondition(sample("off", hour: 24).sky == sample("off", hour: 0).sky)
precondition(sample("off", hour: 6, season: "summer").sky.x > sample("off", hour: 6, season: "winter").sky.x)

for time in ["dawn", "day", "dusk", "night"] {
  let fixed = sample("clear", hour: 0, time: time)
  precondition(fixed.celestial == sample("clear", hour: 15, time: time).celestial)
  precondition(fixed.sky.w == Float(RoomUniforms.petBaseline))
  if time == "day" { precondition(fixed.sky.x == 1) }
  if time == "night" { precondition(fixed.sky.z == 0) }
  if time == "dawn" || time == "dusk" { precondition(fixed.celestial.z > 0.95) }
}

for mode in ["clear", "off", "fog", "cloudy", "rain", "snow", "blizzard", "thunder", "auto"] {
  let live = sample(mode)
  let still = sample(mode, still: true)
  precondition(live.celestial.w == (mode == "off" ? 3 : 2))
  precondition(still.celestial.w == (mode == "off" ? 4 : 1))
  precondition(still.air.x == 0 && still.weather.w == 0)
  precondition(still.weather.x == live.weather.x && still.sky == live.sky)
  if mode == "auto" { continue }
  precondition((live.weather.x > 0) == ["rain", "snow", "blizzard", "thunder"].contains(mode))
  precondition((live.weather.y > 0) == ["thunder", "blizzard"].contains(mode))
  precondition((live.weather.z > 0) == ["snow", "blizzard"].contains(mode))
  if mode == "off" { precondition(live.air == .zero && live.weather == .zero) }
  if mode == "clear" { precondition(live.air.y == 0 && live.air.z == 0) }
  if mode == "fog" { precondition(live.air.y > 0.7) }
  if mode == "cloudy" { precondition(live.air.z > 0.7) }
}

for (index, season) in ["spring", "summer", "autumn", "winter"].enumerated() {
  var prior = sample("auto", hour: 0, season: season)
  var directionChanges = 0
  var wetSeconds = 0
  var maxStorm: Float = 0
  for tick in 1...86_400 {
    let current = sample("auto", seconds: epoch + Double(tick), hour: Float(tick) / 3600, season: season)
    precondition(current.air.w == Float(index) && abs(current.air.x) <= 1)
    precondition((0...1).contains(current.air.y) && (0...1).contains(current.air.z))
    precondition((0...1).contains(current.weather.x) && (0...current.weather.x).contains(current.weather.y))
    precondition(abs(current.air.z - prior.air.z) < 0.04 && abs(current.air.y - prior.air.y) < 0.1)
    precondition(abs(current.weather.x - prior.weather.x) < 0.1)
    precondition(abs(current.sky.x - prior.sky.x) < 0.001 && abs(current.sky.z - prior.sky.z) < 0.001)
    precondition(abs(current.sky.y - prior.sky.y) <= 1.0 / 256)
    if current.sky.y != prior.sky.y { directionChanges += 1 }
    if current.weather.x > 0 {
      wetSeconds += 1
      precondition((current.weather.z == 1) == (season == "winter"))
    }
    maxStorm = max(maxStorm, current.weather.y)
    prior = current
  }
  precondition(directionChanges > 100 && directionChanges < 300)
  precondition(wetSeconds > 0 && wetSeconds < 86_400 && maxStorm > 0.5)
  print(season, wetSeconds, "wet seconds;", directionChanges, "direction changes per day")
}

var lastFlash: Int?
var intervals = Set<Int>()
var previous: Float = 0
for tick in 0..<60 * 600 {
  let seconds = epoch + Double(tick) / 60
  let flash = sample("thunder", seconds: seconds).weather.w
  precondition((0...0.43).contains(flash) && abs(flash - previous) < 0.07)
  precondition(sample("thunder", seconds: seconds, still: true).weather.w == 0)
  precondition(sample("blizzard", seconds: seconds).weather.w == 0)
  if flash > 0 && previous == 0 {
    if let lastFlash {
      precondition(tick - lastFlash >= 8 * 60)
      intervals.insert((tick - lastFlash) / 60)
    }
    lastFlash = tick
  }
  previous = flash
}
precondition(intervals.count > 5)

var quality = RoomQuality()
for _ in 0..<4 { quality.update(profile: "auto", constrained: false, fps: 120, target: 120, gpuMs: 8) }
precondition(quality.tier == 0 && RoomOptics(Data()).effects(8191, tier: quality.tier) == 563)
for _ in 0..<24 { quality.update(profile: "auto", constrained: false, fps: 120, target: 120, gpuMs: 2) }
precondition(quality.tier == 2 && RoomOptics(Data()).effects(8191, tier: quality.tier) == (8191 & ~256))
print("Climate, lighting and quality checks passed")
