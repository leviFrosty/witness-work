import Foundation
import Metal

struct Shot: Decodable {
  let fps: Int
  let viewport: SIMD4<Int>
  let season: String
  let hour: Float
  let mode: String
  let lamp: SIMD4<Float>
  let openFlame: Bool
  let start: Double

  func climate(_ seconds: Double) -> RoomClimate {
    RoomClimate.sample(seconds: seconds, hour: hour, time: "live", season: season, mode: mode, still: false)
  }

  func epoch() -> Double {
    let anchor = 1_767_225_600.0 + Double(hour) * 3600
    guard mode == "thunder" else { return anchor }
    var peak: Float = 0
    var strike = anchor
    for frame in 0..<(60 * fps) {
      let seconds = anchor + Double(frame) / Double(fps)
      let flash = climate(seconds).weather.w
      if flash > peak { peak = flash; strike = seconds }
    }
    precondition(peak > 0, "No lightning found in the sampled minute")
    return strike - 1
  }
}

let shot = try JSONDecoder().decode(Shot.self, from: Data(CommandLine.arguments[1].utf8))
let epoch = shot.epoch()
let width = shot.viewport.z, height = shot.viewport.w
let layers = FileHandle.standardInput.readDataToEndOfFile()
let pixels = 180 * 100
let frameCount = layers.count / (pixels * 10)
precondition(frameCount > shot.fps && layers.count == frameCount * pixels * 10)

guard let pipeline = RoomPipelines.shared, pipeline.shadows != nil else {
  fatalError("Capture requires the production Metal pipelines and hardware ray tracing")
}
let device = pipeline.device
let queue = device.makeCommandQueue()!
let shadows = RoomShadows(device: device)!
let ambient = RoomOcclusion(device: device)!
let transport = RoomTransport(device: device)!
let descriptor = MTLTextureDescriptor.texture2DDescriptor(
  pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
descriptor.storageMode = .shared
descriptor.usage = .renderTarget
let target = device.makeTexture(descriptor: descriptor)!
let pass = MTLRenderPassDescriptor()
pass.colorAttachments[0].texture = target
pass.colorAttachments[0].loadAction = .dontCare
pass.colorAttachments[0].storeAction = .store

func render(_ frame: Int, atmosphere: Bool) {
  let base = frame * 10
  func layer(_ channels: Range<Int>) -> Data {
    layers.subdata(in: ((base + channels.lowerBound) * pixels)..<((base + channels.upperBound) * pixels))
  }
  let mask = layer(4..<5), relief = layer(5..<6), bytes = layer(6..<10)
  let art = pipeline.texture(.rgba8Unorm, bytes: layer(0..<4))!
  let surface = pipeline.texture(.r8Uint, bytes: mask)!
  let optics = pipeline.texture(.rgba8Unorm, bytes: bytes)!
  let material = RoomOptics(bytes)
  let elapsed = Double(frame) / Double(shot.fps)
  let climate = shot.climate(epoch + elapsed)
  let effects = material.effects(atmosphere ? 8191 : 511, tier: 2)
  var light = RoomUniforms(
    lamp: SIMD4(shot.lamp.x, shot.lamp.y, shot.lamp.z, Float(shot.start + elapsed)),
    sky: climate.sky, weather: climate.weather,
    tuning: SIMD4(0.64, shot.lamp.w, Float(shot.viewport.x), Float(shot.viewport.y)),
    flags: SIMD4(2, effects, 0, 0), lampTint: material.lampTint)
  light.lampTint.w = shot.openFlame ? 1 : 0
  light.air = atmosphere ? climate.air : .zero
  light.celestial = atmosphere ? climate.celestial : .zero

  let command = queue.makeCommandBuffer()!
  shadows.invalidate()
  transport.invalidate()
  precondition(ambient.update(relief, tier: light.flags.x, pipeline: pipeline,
                              command: command, optics: optics, opticsBytes: bytes, surface: surface, mask: mask))
  precondition(shadows.update(&light, tracing: true, pipeline: pipeline,
                              command: command, mask: mask, surface: surface))
  precondition(light.flags.z == 1, "Ray tracing fell back to projected shadows")
  precondition(transport.update(light, pipeline: pipeline, command: command, art: art,
                                surface: surface, visibility: shadows.visibility, optics: optics))
  let encoder = command.makeRenderCommandEncoder(descriptor: pass)!
  encoder.setRenderPipelineState(pipeline.color)
  let textures = [art, surface, shadows.visibility, transport.window, transport.candle,
                  ambient.field, optics, transport.emission]
  for (index, texture) in textures.enumerated() {
    encoder.setFragmentTexture(texture, index: index)
  }
  encoder.setFragmentBytes(&light, length: MemoryLayout<RoomUniforms>.stride, index: 0)
  encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
  encoder.endEncoding()
  command.commit()
  command.waitUntilCompleted()
  precondition(command.status == .completed, String(describing: command.error))
  var output = Data(count: width * height * 4)
  output.withUnsafeMutableBytes {
    target.getBytes($0.baseAddress!, bytesPerRow: width * 4,
                    from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
  }
  FileHandle.standardOutput.write(output)
}

for frame in 0..<frameCount {
  autoreleasepool { render(frame, atmosphere: true) }
}
render(shot.fps, atmosphere: false)
