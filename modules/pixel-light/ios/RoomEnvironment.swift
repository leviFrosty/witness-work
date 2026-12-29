import Foundation

struct RoomQuality {
  private(set) var tier: Int
  private var slow = 0
  private var stable = 0

  init(tier: Int = 2) {
    self.tier = min(2, max(0, tier))
  }

  mutating func update(profile: String, constrained: Bool, fps: Double, target: Int, gpuMs: Double?) {
    if profile != "auto" || constrained {
      tier = profile == "low" ? 0 : profile == "medium" ? 1 : profile == "high" ? 2 : 0
      slow = 0
      stable = 0
      return
    }
    let ratio = fps / Double(target)
    let load = (gpuMs ?? 0) * Double(target) / 1000
    slow = ratio < 0.89 || load > 0.86 ? slow + 1 : 0
    stable = ratio > 0.97 && load < 0.55 ? stable + 1 : 0
    if slow >= 2 || stable >= 12 {
      tier = min(2, max(0, tier + (slow >= 2 ? -1 : 1)))
      slow = 0
      stable = 0
    }
  }
}

struct RoomOptics {
  let bytes: Data
  let hasEmission: Bool
  let lampTint: SIMD4<Float>

  init(_ bytes: Data) {
    self.bytes = bytes
    var decor = false
    var lamp = SIMD3<Float>.zero
    bytes.withUnsafeBytes { raw in
      let primaryLamp: UInt8 = 4
      for pixel in raw.bindMemory(to: SIMD4<UInt8>.self) {
        if pixel.w & 7 == primaryLamp {
          lamp += SIMD3(Float(pixel.x), Float(pixel.y), Float(pixel.z))
        } else if (pixel.x | pixel.y | pixel.z) != 0 {
          decor = true
        }
      }
    }
    hasEmission = decor
    let peak = lamp.max()
    let tint = lamp / max(1, peak)
    lampTint = peak > 0 ? SIMD4(0.1 + 0.9 * tint * tint, 0) : RoomUniforms.candleTint
  }

  func effects(_ requested: Int, tier: Int) -> UInt32 {
    let enabled = UInt32(clamping: requested)
    if tier == 0 { return enabled & 563 }
    return hasEmission ? enabled : enabled & ~256
  }
}

struct RoomUniforms {
  static let petBaseline = 83
  static let shadowRows = 40
  static let floorTop = 62
  static let candleTint = SIMD4<Float>(1, 0.53, 0.19, 0)

  var lamp: SIMD4<Float>
  var sky: SIMD4<Float>
  var weather: SIMD4<Float>
  var tuning: SIMD4<Float>
  var flags: SIMD4<UInt32>
  var lampTint = candleTint
  var rearWall: Float = 0
  var sourceRadius: Float = 2
  var beam: Float = 0
  var pulse: Float = 1
  var air = SIMD4<Float>.zero
  var celestial = SIMD4<Float>.zero
  var renderScale: UInt32 = 1
  var historyWeight: Float = 0
}
