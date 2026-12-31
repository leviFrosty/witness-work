import Metal
import UIKit

enum RoomSnapshot {
  static let queue = DispatchQueue(label: "PixelLight.snapshots", qos: .utility)

  // Render the whole logical scene so both widget crops share a single solve.
  // Only read back from this serial queue, never on the display or JS thread.
  static func render(settings: RoomSettings, date: Date, pixels: Data, mask: Data,
                     relief: Data, optics: Data) -> Data? {
    let renderer = RoomRenderer()
    guard renderer.submit(pixels, mask: mask, relief: relief, optics: optics) != nil,
          let pipeline = RoomPipelines.load(),
          let commands = pipeline.device.makeCommandQueue(),
          let command = commands.makeCommandBuffer() else { return nil }
    var quality = RoomQuality()
    quality.update(profile: settings.profile, constrained: false, fps: 60, target: 60, gpuMs: nil)
    let scale = quality.tier == 2 ? 2 : 1
    let width = 180 * scale, height = 100 * scale
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
    descriptor.storageMode = .shared
    descriptor.usage = .renderTarget
    guard let target = pipeline.device.makeTexture(descriptor: descriptor) else { return nil }

    let local = Calendar.current.dateComponents([.hour, .minute, .second], from: date)
    let hour = Float(local.hour ?? 12) + Float(local.minute ?? 0) / 60 + Float(local.second ?? 0) / 3600
    let climate = RoomClimate.sample(seconds: date.timeIntervalSince1970, hour: hour, time: settings.time,
                                     season: settings.season, mode: settings.weather, still: true)
    guard renderer.encode(pipeline: pipeline, command: command, target: target, settings: settings,
                          climate: climate, elapsed: 0, tier: quality.tier, origin: .zero) != nil else { return nil }
    // iOS rejects GPU submissions from a background refresh. Check on the
    // main queue immediately before committing and leave the wait off it.
    let submitted = DispatchQueue.main.sync {
      guard UIApplication.shared.applicationState != .background else { return false }
      command.commit()
      return true
    }
    guard submitted else { return nil }
    command.waitUntilCompleted()
    guard command.status == .completed else { return nil }
    var rgba = Data(count: width * height * 4)
    rgba.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
      target.getBytes(bytes.baseAddress!, bytesPerRow: width * 4,
                      from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
      let pixels = bytes.bindMemory(to: SIMD4<UInt8>.self)
      for index in pixels.indices {
        let bgra = pixels[index]
        pixels[index] = SIMD4(bgra.z, bgra.y, bgra.x, bgra.w)
      }
    }
    return rgba
  }
}
